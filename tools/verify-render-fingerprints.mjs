// Pass an installed starter directory to reuse its pinned Acorn. No browser or VM runs here.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, mkdir, realpath, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {startDevServer} from '../framework/runtime/dev-server.mjs';
import {sourceHash} from '../framework/runtime/publication.mjs';
import {renderPartFingerprints} from '../framework/runtime/render-fingerprints.mjs';

const project = process.argv[2] ?? fileURLToPath(new URL('../templates/browser-game/', import.meta.url));
const {parse} = createRequire(path.resolve(project, 'package.json'))('acorn');
const analyze = source => renderPartFingerprints(source, parse(source, {ecmaVersion:2022, sourceType:'module'}));
const source = `
  const gain = 3, step = gain * 2;
  function wave(x) { return step + x; }
  const tint = x => wave(x) + 1;
  function buildTrail() { return tint(2); }
  function buildFoam() { return wave(4); }
  function buildHull() { const wave = () => 7; return {tint:wave()}; }
  export function createScene(ctx) { return ctx.wave; }
  export const renderParts = {wake:buildTrail, foam:buildFoam, 'hull-body':buildHull};`;

test('only factories with a transitive dependency get a different fingerprint', () => {
  const previous = analyze(source);
  const check = (before, after, changed) => {
    const next = analyze(source.replace(before, after));
    assert.deepEqual(Object.keys(previous.entries).filter(id => previous.entries[id] !== next.entries[id]), changed);
    assert.equal(next.root, previous.root);
  };
  check('gain = 3', 'gain = 8', ['wake', 'foam']);
  check('wave(x) + 1', 'wave(x) - 1', ['wake']);
  check('tint(2)', 'tint(3)', ['wake']);
  check('wake:buildTrail, ', '', ['wake']);
  check('wake:buildTrail, foam:buildFoam', 'foam:buildFoam, wake:buildTrail', []);
  const changedRoot = analyze(source.replace('return ctx.wave;', 'return wave(ctx.x);'));
  assert.notEqual(changedRoot.root, previous.root);
  assert.deepEqual(changedRoot.entries, previous.entries);
  const sharedWithRoot = source.replace('return ctx.wave;', 'return wave(ctx.x);');
  assert.notEqual(analyze(sharedWithRoot).root, analyze(sharedWithRoot.replace('gain = 3', 'gain = 4')).root);
});

test('cycles, computed keys, default parameters and nested scopes preserve real references', () => {
  const base = `const level = 1; function a(x) { return x ? b(x - 1) : level; }
    function b(x) { return a(x); } export function createScene() {}
    function first(x = level) { var level = 0; return x; }
    function second({[level]:x}) { return x; }
    function third() { return {get level(){return 0}, [a(1)]:1}; }
    function fourth() { for (let level of []) {} try{} catch(level){} return {level:1}; }
    export const renderParts = {first, second, third, fourth};`;
  const old = analyze(base), next = analyze(base.replace('level = 1;', 'level = 2;'));
  assert.equal(old.root, next.root);
  assert.deepEqual(Object.keys(old.entries).filter(k => old.entries[k] !== next.entries[k]), ['first','second','third']);
  const cycle = base.replace('{first, second, third, fourth}', '{part:a}');
  assert.notEqual(analyze(cycle).entries.part, analyze(cycle.replace('{part:a}', '{part:b}')).entries.part);
});

test('legacy modules and the optional full-scene compatibility factory', () => {
  assert.equal(analyze(`let n = 0; export async function createScene(){ return ++n; }`), undefined);
  const bridge = source.replace('export function createScene(ctx)', 'export function createRenderRoot(ctx)') +
    '\nexport function createScene(ctx) { return [createRenderRoot(ctx), Object.values(renderParts)]; }';
  assert.deepEqual(analyze(bridge), analyze(bridge.replace('Object.values', 'Object.entries')));
  assert.notEqual(analyze(bridge).root, analyze(bridge.replace('ctx.wave', 'ctx.wake')).root);
  assert.throws(() => analyze(bridge.replace('ctx.wave;', 'createScene(ctx);')), /不能引用整个/);
});

test('tracks read-only scalar tables, imported bindings and standard literal-array callbacks', () => {
  const module = `import * as T from '/three.mjs'; import {n as count} from '/sizing.mjs';
    const step = 3, palette = [step, 2], sizes = {width: step};
    function plus(x) { return x + palette[0]; }
    function paint() { return [3, 4].map(plus); }
    function size() { return sizes.width * count; }
    export function createScene() { return new T.Scene(); }
    export const renderParts = {paint,size};`;
  const base = analyze(module), scalar = analyze(module.replace('step = 3', 'step = 8'));
  assert.equal(base.root, scalar.root); assert.notEqual(base.entries.paint, scalar.entries.paint); assert.notEqual(base.entries.size, scalar.entries.size);
  const dep = analyze(module.replace('/three.mjs', '/next.mjs'));
  assert.notEqual(base.root, dep.root); assert.deepEqual(base.entries, dep.entries);
  const named = analyze(module.replace('n as count', 'n2 as count'));
  assert.equal(base.entries.paint, named.entries.paint); assert.notEqual(base.entries.size, named.entries.size);
  for (const body of ['palette.push(3)', 'palette[0]++', 'Object.assign(palette,{})', 'palette', 'sizes.width = 2',
    '({x:sizes.width}={x:3})', 'palette[0].x = 3', 'delete sizes.width', 'Object.keys(sizes)', 'T.value = 1'])
    assert.throws(() => analyze(module.replace('[3, 4].map(plus)', body)), /renderParts/);
});

test('rejects ambiguous top-level effects, shared state, dynamic dependencies and tables', () => {
  for (const extra of ['let mutable = 2;', 'const values = [[]];', 'const obj = {get n(){return 0}};', 'const re = /x/g;',
    'const t = Date.now();', 'globalThis.register();', 'import "/shared.mjs";',
    'export * from "/shared.mjs";']) assert.throws(() => analyze(extra + source), /renderParts/);
  for (const body of ['eval("step")', 'import("/helper.mjs")', 'import.meta.url', 'renderParts.wake',
    'buildFoam.count++', 'Object.assign(buildFoam,{count:1})', 'buildFoam = () => 3'])
    assert.throws(() => analyze(source.replace('tint(2)', body)), /renderParts/);
  for (const entry of ['...{}', '["x"]:buildTrail', 'get x(){return buildTrail}', 'x:() => 1',
    'x:step', 'x:buildTrail,x:buildHull', '__proto__:buildTrail', '"":buildTrail'])
    assert.throws(() => analyze(source.replace('wake:buildTrail', entry)), /renderParts/);
  for (const bad of ['const parts={}; export {parts as renderParts};',
    'export const {renderParts}={};','export {renderParts} from "/elsewhere.mjs";'])
    assert.throws(() => analyze(bad), /renderParts/);
});

test('HTTP offers, immutable bytes, rejection, A→B→A, reconnect and 1 MiB module limits', async () => {
  const parent = await realpath(tmpdir()), dir = await mkdtemp(path.join(parent, 'qjs-parts-'));
  const file = name => path.join(dir, name);
  let server;
  try {
    await mkdir(file('runtime/dist'), {recursive:true});
    const fixture = {'runtime/dist/engine.wasm':'', 'runtime/render-parts.mjs':'export const ok = true;',
      'game.mjs':'export function startGame(){function tick(){} function input(){} function view(){}}',
      'renderer.mjs':'export const frameSchema="sample";export function draw(){}', 'listeners.json':'[]',
      'input.mjs':'export function installInput(api){}', 'render-scene.mjs':source, 'style.css':''};
    await Promise.all(Object.entries(fixture).map(([name, text]) => writeFile(file(name), text)));
    server = await startDevServer({gameDir:pathToFileURL(dir + path.sep), parse, validateListeners:v=>v,
      renderModule:'render-scene.mjs', port:0});
    if (!server.listening) await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const get = async route => (await fetch(url + route)).json();
    async function publishModule(name, text, channel, rejectsSize = false) {
      const hash = sourceHash(text), deadline = Date.now() + 20000;
      await writeFile(file(name), text);
      do {
        const offer = channel === 'render' ? await get('/render') : (await get('/status')).input;
        // A failed read can identify the rejected offer by its diagnostic hash.
        if (rejectsSize ? offer.error?.includes(name) : offer.hash === hash) return offer;
        await delay(60);
      } while (Date.now() < deadline);
      assert.fail(`missing ${channel} ${rejectsSize ? 'size rejection' : 'offer ' + hash}`);
    }
    const publish = text => publishModule('render-scene.mjs', text, 'render');
    const first = await get('/render');
    assert.deepEqual(first, {hash:sourceHash(source), parts:analyze(source)});
    assert.deepEqual((await get('/scene')).render, first);
    assert.deepEqual((await get('/status')).render, first);
    const asset = await fetch(url + '/render-parts.mjs');
    assert.equal(asset.status, 200); assert.match(asset.headers.get('content-type'), /javascript/);
    assert.equal(await asset.text(), fixture['runtime/render-parts.mjs']);
    const limit = 1024 * 1024;
    function atLimit(module) {
      const prefix = module + '\n// 边界🌊';
      return prefix + 'x'.repeat(limit - Buffer.byteLength(prefix));
    }
    async function checkLimit(name, channel, candidate) {
      assert.equal(Buffer.byteLength(candidate), limit);
      assert.ok(candidate.length < limit);
      const accepted = await publishModule(name, candidate, channel);
      assert.equal(accepted.error, undefined);
      const route = `${url}/${channel}/${accepted.hash}.mjs`;
      assert.equal(await (await fetch(route)).text(), candidate);
      const rejected = await publishModule(name, candidate + 'x', channel, true);
      assert.match(rejected.error, /1048577\s*\/\s*1048576/);
      assert.match(rejected.error, new RegExp(name.replaceAll('.', '\\.')));
      assert.equal((await fetch(`${url}/${channel}/${sourceHash(candidate + 'x')}.mjs`)).status, 404);
      assert.equal((await fetch(`${url}/${channel}/${rejected.hash}.mjs`)).status, 404);
      assert.equal(await (await fetch(route)).text(), candidate);
      return accepted;
    }
    await checkLimit('input.mjs', 'input', atLimit(fixture['input.mjs']));
    const longSource = atLimit(source.replace('gain = 3', 'gain = 5'));
    const updated = await checkLimit('render-scene.mjs', 'render', longSource);
    assert.deepEqual(updated.parts, analyze(longSource));
    assert.deepEqual((await get('/scene')).render, updated);
    const invalid = await publish('let mutation = 1;\n' + source);
    assert.match(invalid.error, /renderParts/);
    assert.equal((await fetch(`${url}/render/${invalid.hash}.mjs`)).status, 404);
    assert.deepEqual((await get('/scene')).render, updated);
    const bytes = await fetch(`${url}/render/${first.hash}.mjs`);
    assert.match(bytes.headers.get('cache-control'), /immutable/);
    assert.equal(await bytes.text(), source);
    assert.deepEqual(await publish(source), first);
    const reader = (await fetch(url + '/host-events', {signal:AbortSignal.timeout(5000)})).body.getReader();
    try {
      const decoder = new TextDecoder(); let replay = '';
      while (!/event: publication\ndata: .*\n\n/.test(replay)) {
        const {value, done} = await reader.read(); assert.ok(!done); replay += decoder.decode(value, {stream:true});
      }
      const event = kind => JSON.parse(replay.match(new RegExp(`event: ${kind}\\ndata: ([^\\n]+)`))[1]);
      assert.deepEqual(event('render'), first); assert.deepEqual(event('publication').render, first);
    } finally { await reader.cancel(); }
    const legacy = 'export function createScene(){}';
    assert.deepEqual(await publish(legacy), {hash:sourceHash(legacy)});
  } finally {
    if (server) { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed; }
    assert.equal(await realpath(dir), dir); assert.equal(path.dirname(dir), parent); assert.ok(path.basename(dir).startsWith('qjs-parts-'));
    await rm(dir, {recursive:true,force:true});
  }
});
