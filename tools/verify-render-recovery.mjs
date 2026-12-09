// Exercise the generated player on native WebGPU and WebGL2. The temporary render module
// exposes its own renderer and part state so the test can destroy the actual active device.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const fixture = `export async function createScene({THREE, renderer, surface}) {
  const gate = globalThis.recoveryGate ??= {};
  if (gate.block) {
    gate.block = false;
    await new Promise(resolve => { gate.release = resolve; });
  }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  scene.background = new THREE.Color(0x164568);
  return {scene, camera, update() { gate.renderer = renderer; }};
}
function createTrail({state, surface}) {
  const gate = globalThis.recoveryGate;
  gate.inherited = [...(state.samples ?? [])];
  state.samples ??= [];
  return {update(frame) {
    if (state.samples.at(-1) !== frame.steps) state.samples.push(frame.steps);
    gate.samples = state.samples;
  }};
}
export const renderParts = {trail:createTrail};
`;
const inspect = page => page.evaluate(() => window.gameLab.inspect());
function sameLane(before, after) {
  for (const key of ['frame','bundle','edition','revision','input','mounts','sameBody','sameCallbacks'])
    assert.deepEqual(after[key],before[key],key);
  assert.equal(after.mounts,1); assert.ok(after.sameBody && after.sameCallbacks);
  assert.equal(after.latestReports.render.session,before.latestReports.render.session);
}
async function waitReport(page, hash, kind) {
  await page.waitForFunction(expected => window.gameLab.inspect().latestReports.render?.renderHash === expected,hash);
  const state = await inspect(page);
  assert.equal(state.latestReports.render.kind,kind,JSON.stringify(state.latestReports.render));
  return state;
}

export async function verifyRenderRecovery({project, open, publish, hash}) {
  const original = await readFile(path.join(project.dir,'render-scene.mjs'),'utf8');
  const game = await readFile(path.join(project.dir,'game.mjs'),'utf8');
  const pairedGame = game.replace('state.steps++;','state.steps++; state.score++;');
  assert.notEqual(pairedGame,game);
  const pages = [];
  const release = (source, gameSource) => publish(project,'render-scene.mjs',source,gameSource);
  try {
    await release(fixture);
    for (const backend of ['webgpu','webgl2']) {
      const p = await open(project,backend,'3d'); pages.push(p);
      await p.waitForFunction(() => window.gameLab.inspect().latestReports.render?.stage === 'render.synced');
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => window.gameLab.inspect().frame.steps >= 2);
      await p.evaluate(() => { window.recoveryGate.block = true; });
    }
    const pair = fixture + '// paired release\n';
    await release(pair,pairedGame);
    await Promise.all(pages.map(async p => {
      await p.waitForFunction(() => typeof window.recoveryGate.release === 'function');
      const initial = await inspect(p);
      await p.waitForFunction(step => window.gameLab.inspect().frame.steps >= step + 4,initial.frame.steps);
      await p.evaluate(() => window.recoveryGate.release());
      const ready = await waitReport(p,hash(pair),'paint');
      assert.ok(ready.latestReports.game.before.steps >= initial.frame.steps + 4,'capture the running lane after preparation');
      await p.waitForFunction(() => window.gameLab.inspect().frame.score > 0);
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => window.gameLab.inspect().frame.phase === 'paused' && document.querySelector('#phase').textContent === '已暂停');
    }));

    const histories = await Promise.all(pages.map(p => p.evaluate(() => [...window.recoveryGate.samples])));
    await Promise.all(pages.map(async p => {
      await p.evaluate(async () => {
        const renderer = window.recoveryGate.renderer;
        if (renderer.backend.isWebGPUBackend) {
          const {device} = renderer.backend;
          device.destroy(); const loss = await device.lost;
          if (loss.reason !== 'destroyed') throw Error('unexpected native WebGPU loss reason ' + loss.reason);
        } else {
          const gl = renderer.getContext();
          gl.getExtension('WEBGL_lose_context').loseContext();
          if (!gl.isContextLost()) throw Error('WebGL context still healthy');
        }
      });
      // Request a draw of the paused VM frame without starting its clock.
      await p.keyboard.press('ArrowRight');
      await p.waitForFunction(() => window.gameLab.inspect().fault === 'render');
    }));
    const failures = await Promise.all(pages.map(inspect));
    const repaired = pair + '// restore the device\n';
    await release(repaired);
    for (const [i,p] of pages.entries()) {
      const state = await waitReport(p,hash(repaired),'paint');
      sameLane(failures[i],state);
      assert.equal(state.fault,null); assert.notEqual(state.render.contextId,failures[i].render.contextId);
      assert.ok(histories[i].length > 1);
      assert.deepEqual(await p.evaluate(() => window.recoveryGate.inherited),histories[i]);
      assert.deepEqual(await p.evaluate(() => window.recoveryGate.samples),histories[i]);
    }
    const shaderFailure = repaired.replace('if (state.samples.at(-1)', `
    const renderer = gate.renderer;
    if (renderer.backend.isWebGPUBackend) {
      renderer.backend.device.createShaderModule({code:'invalid test shader'});
    } else {
      const gl = renderer.getContext(), shader = gl.createShader(gl.FRAGMENT_SHADER);
      try {
        gl.shaderSource(shader, 'invalid test shader'); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      } finally { gl.deleteShader(shader); }
    }
    if (state.samples.at(-1)`);
    await release(shaderFailure);
    const healthyContexts = [];
    for (const p of pages) {
      const state = await waitReport(p,hash(shaderFailure),'retained');
      assert.equal(state.render.hash,hash(repaired)); assert.equal(state.fault,null);
      assert.equal(state.latestReports.render.stage,'render.preflight');
      assert.match(state.latestReports.render.detail,/shader|syntax|error/i);
      healthyContexts.push(state.render.contextId);
      // syncFrame updates the HUD after graphics.commit() has installed the new hash.
      await p.evaluate(() => {
        Object.defineProperty(document.querySelector('#phase'),'textContent',{configurable:true,set() {
          delete this.textContent; throw Error('recovery gate HUD presentation failed');
        }});
      });
    }
    const postinstall = repaired + '// another installed version\n';
    await release(postinstall);
    for (const p of pages) {
      const state = await waitReport(p,hash(postinstall),'installed-error');
      assert.equal(state.fault,'render'); assert.equal(state.render.hash,hash(postinstall));
      assert.equal(state.latestReports.render.stage,'render.present');
      const {session,after} = state.latestReports.render;
      await p.waitForFunction(async ({session,after,renderHash}) => {
        const {active} = await fetch('/faults?session='+session).then(r=>r.json());
        return active.some(f => f.stage === 'publish.render.present' && f.renderHash === renderHash &&
          f.round === after.round && f.steps === after.steps && f.message.includes('HUD presentation failed'));
      },{session,after,renderHash:hash(postinstall)});
    }
    const fixed = postinstall + '// retry presentation\n';
    await release(fixed);
    for (const [i,p] of pages.entries()) {
      const state = await waitReport(p,hash(fixed),'paint');
      sameLane(failures[i],state); assert.equal(state.fault,null);
      assert.equal(state.render.contextId,healthyContexts[i],'recover a healthy device in place');
      const session = state.latestReports.render.session;
      await p.waitForFunction(async session => !(await fetch('/faults?session='+session).then(r=>r.json())).active.some(e=>e.issue==='runtime'),session);
      console.log(`PASS ${state.surface.backend}: slow paired preparation, native device loss and restored part history, postinstall draw fault and recovery; round=${state.frame.round} steps=${state.frame.steps} score=${state.frame.score} mounts=${state.mounts}`);
    }
  } finally {
    await Promise.all(pages.map(p => p.close()));
    await release(original,game);
  }
}
