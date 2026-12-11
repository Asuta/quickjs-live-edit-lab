import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source = await readFile(new URL('../framework/runtime/browser-render-host.mjs', import.meta.url), 'utf8');
const {shareWebGlDisjoint, webGlTimer, createGpuTiming} = runInNewContext(
  source.replace(/^import .*;$/m, '').replace(/^export async function/m, 'async function') +
  '\n({shareWebGlDisjoint, webGlTimer, createGpuTiming});',
  {performance:{now:() => time}},
);
let time = 0;

function webGlFixture() {
  const ext = {GPU_DISJOINT_EXT:1, TIME_ELAPSED_EXT:2};
  let flag = false, active = null, nativeReads = 0;
  const gl = {
    CURRENT_QUERY:3, QUERY_RESULT_AVAILABLE:4, QUERY_RESULT:5,
    getParameter(p) { if (p !== ext.GPU_DISJOINT_EXT) return 17; nativeReads++; const value = flag; flag = false; return value; },
    isContextLost:() => false,
    getQuery:() => active,
    createQuery:() => ({}), deleteQuery() {},
    beginQuery(target, query) { active = query; }, endQuery() { active = null; },
    getQueryParameter(query, p) { return p === gl.QUERY_RESULT_AVAILABLE ? true : 2_000_000; },
    drawArrays() {},
  };
  const original = gl.getParameter;
  const shared = shareWebGlDisjoint(gl, ext.GPU_DISJOINT_EXT);
  return {gl, ext, original, shared, invalidate() { flag = true; }, reads:() => nativeReads};
}

test('a host-observed disjoint invalidates the sample but is still returned once to the scene', () => {
  const {gl, ext, original, shared, invalidate} = webGlFixture();
  const sceneGetParameter = gl.getParameter.bind(gl);
  const sample = webGlTimer(gl,ext,false,null,shared);
  gl.drawArrays(); sample.end();
  invalidate();
  assert.equal(sample.read(), null);
  assert.equal(sceneGetParameter(123), 17, 'unrelated parameters retain their value');
  assert.equal(sceneGetParameter(ext.GPU_DISJOINT_EXT), true);
  assert.equal(sceneGetParameter(ext.GPU_DISJOINT_EXT), false);
  sample.dispose(); shared.dispose();
  assert.equal(gl.getParameter, original);
});

test('the host skips a disjoint the scene saw and does not read behind a replaced getter', () => {
  const {gl, ext, shared, invalidate, reads} = webGlFixture();
  const invalid = webGlTimer(gl,ext,false,null,shared);
  gl.drawArrays(); invalid.end();
  invalidate();
  assert.equal(gl.getParameter(ext.GPU_DISJOINT_EXT), true);
  assert.equal(invalid.read(), null);
  invalid.dispose();

  const valid = webGlTimer(gl,ext,false,null,shared);
  gl.drawArrays(); valid.end();
  assert.equal(valid.read(), 2, 'the next completed sample uses the new generation');
  valid.dispose();

  const replacement = () => 42, previousReads = reads();
  gl.getParameter = replacement;
  assert.equal(webGlTimer(gl,ext,false,null,shared), null);
  assert.equal(reads(), previousReads);
  shared.dispose();
  assert.equal(gl.getParameter, replacement);
});

test('failed or timed-out samples leave other recent timings intact until they expire', () => {
  time = 0;
  const timing = createGpuTiming({startTimer() {}, isDeviceLost:() => false});
  const snapshot = () => ({...timing.snapshot()});
  const present = query => {
    const frame = timing.begin();
    if (query) { assert.ok(frame); frame.queries.push(query); }
    timing.present(frame,true);
  };
  const ready = ms => ({gpuStatus:'ready', gpuMs:ms});
  const unavailable = {gpuStatus:'unavailable', gpuMs:null};
  let disposed = 0;
  present({read:() => 2});
  assert.deepEqual(snapshot(), ready(2));
  time = 125;
  present({read:() => 4});
  assert.deepEqual(snapshot(), ready(3));
  time = 250;
  present({read:() => null, dispose:() => disposed++});
  assert.deepEqual(snapshot(), ready(3));
  assert.equal(disposed, 1);
  time = 501;
  present({read:() => undefined, dispose:() => disposed++});
  assert.deepEqual(snapshot(), ready(4), 'only the first valid sample has aged out');
  time = 1002;
  assert.deepEqual(snapshot(), ready(4), 'an overdue query does not erase the last paused-frame average');
  assert.equal(disposed, 2);
  present();
  assert.deepEqual(snapshot(), unavailable, 'no recent valid samples remain once live frames resume');
});
