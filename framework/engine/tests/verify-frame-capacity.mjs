// Run with the rebuilt standard WASM. --legacy checks the same bridge against a pre-upgrade artifact.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {planMigration} from '../../runtime/migration-host.mjs';

const wasm = readFileSync(process.argv[3] ?? new URL('../../dist/engine.wasm', import.meta.url));
const createEngine = Function(readFileSync(new URL('../client.js', import.meta.url), 'utf8') + '\nreturn createEngine;')();
const legacy = process.argv[2] === '--legacy';
const exports = WebAssembly.Module.exports(new WebAssembly.Module(wasm)).map(item => item.name);
assert.equal(exports.includes('arcade_paint_draw_parts'), !legacy);
assert.equal(exports.includes('held_frame_peak_bytes'), !legacy);
const limit = 1024 * 1024, surfaceLimit = 64 * 1024;
const jsonSize = value => Buffer.byteLength(JSON.stringify(value));
const marker = '雪🍀\n"';
const small = jsonSize({calls:1,text:marker});
const game = `export function startGame(id){
  let calls=0, padding=0;
  function tick(){}
  function input(s){padding=Number(s);}
  function encode(){return {calls:++calls,text:${JSON.stringify(marker)}+'x'.repeat(padding)};}
  function view(){return {toJSON:encode};}
  return {tick,input,view};
}`;
function paddedFrame(fields, size) {
  const frame = {...fields, text:marker};
  frame.text += 'x'.repeat(size - jsonSize(frame));
  return frame;
}
function paddedSource(source, size) {
  const prefix = '/*雪';
  const suffix = '*/' + source;
  return prefix + ' '.repeat(size - Buffer.byteLength(prefix + suffix)) + suffix;
}
const vm = await createEngine(wasm, [{file:'capacity.mjs',source:game,plainGame:true}]);
try {
  const lane = vm.open('A'), other = vm.open('B');
  assert.equal(vm.framePeakBytes(lane), 0);
  assert.deepEqual(vm.frame(lane), {calls:1,text:marker});
  assert.equal(vm.framePeakBytes(lane), small);
  assert.equal(vm.framePeakBytes(other), 0);
  assert.equal(vm.frame(other).calls, 1);
  const source = 'export function draw(f,s){return [[f.text.length,s.text.length]];}';
  if (legacy) {
    const painter = vm.newPainter(source);
    try { assert.deepEqual(painter.draw(vm.frame(lane),{text:'a'}), [[marker.length,1]]); }
    finally { painter.close(); }
    assert.equal(vm.frame(lane).calls, 3);
    assert.equal(vm.framePeakBytes(lane), small);
    console.log('legacy WASM: UTF-8 peak and combined painter inputs passed');
  } else {
    vm.key(lane,String(limit + 1 - small));
    assert.throws(() => vm.frame(lane), /view frame uses 1048577 bytes \(limit 1048576 bytes\)/);
    assert.equal(vm.framePeakBytes(lane), small);
    vm.key(lane,String(limit - small));
    const full = vm.frame(lane);
    assert.equal(jsonSize(full), limit);
    assert.equal(full.calls, 3);
    assert.equal(vm.framePeakBytes(lane), limit);
    assert.equal(vm.framePeakBytes(other), small);
    vm.key(lane,'0');
    assert.equal(vm.frame(lane).calls, 4);
    assert.equal(vm.framePeakBytes(lane), limit);

    const surface = paddedFrame({},surfaceLimit);
    assert.throws(() => vm.newPainter(paddedSource(source,limit + 1)), /painter source uses 1048577 bytes \(limit 1048576 bytes\)/);
    const painter = vm.newPainter(paddedSource(source,limit));
    try {
      assert.deepEqual(painter.draw(full,surface), [[full.text.length,surface.text.length]]);
      assert.throws(() => painter.draw({...full,text:full.text+'x'},{}), /painter frame uses 1048577 bytes \(limit 1048576 bytes\)/);
      assert.throws(() => painter.draw({},{text:surface.text+'x'}), /painter surface uses 65537 bytes \(limit 65536 bytes\)/);
    } finally { painter.close(); }
    const verbose = vm.newPainter('export function draw(){return [["x".repeat(384*1024)]];}');
    try { assert.throws(() => verbose.draw({},{}), /renderer output too large/); }
    finally { verbose.close(); }

    const before = paddedFrame({score:7},limit);
    const target = paddedFrame({dataVersion:2,migrationFields:['score']},limit);
    const active = {hash:'a'.repeat(16)};
    const migrationSource = `function migrate(scene,target){
      if(scene.text.length!==${before.text.length}||target.text.length!==${target.text.length}||
         scene.hash!=='${active.hash}'||scene.dataVersion!==1||target.hash!=='${'b'.repeat(16)}'||target.dataVersion!==2)
        throw Error('incomplete planner arguments');
      return {score:scene.score+1};
    }`;
    const module = paddedSource('export '+migrationSource,limit);
    const offer = {hash:'b'.repeat(16),migrationSource,migrationPrefix:module.slice(0,-migrationSource.length)};
    assert.equal(planMigration(vm,offer,active,before,target).rows[0].statePatch.score, 8);
    assert.throws(() => planMigration(vm,{...offer,migrationPrefix:' '+offer.migrationPrefix},active,before,target),
      /migration source uses 1048577 bytes \(limit 1048576 bytes\)/);
    const planner = vm.newMigrationPlanner('export function migrate(){}','migration.mjs',
      'export function draw(){return [[1]];}');
    const oversized = paddedFrame({},limit + 129);
    try {
      assert.throws(() => planner.draw(oversized,{}), /migration before uses 1048705 bytes \(limit 1048704 bytes\)/);
      assert.throws(() => planner.draw({},oversized), /migration target uses 1048705 bytes \(limit 1048704 bytes\)/);
    } finally { planner.close(); }
    console.log('1 MiB UTF-8 frame, independent lane peaks, painter source/frame/surface/output, and two full migration frames passed');
  }
} finally { vm.close(); }
