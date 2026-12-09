// Run on the generated starter's real, paused WebGPU and WebGL2 pages. The temporary
// module records factory calls and Three object references without any runtime test hooks.
import assert from 'node:assert/strict';

function replace(source, before, after) {
  assert.ok(source.includes(before), `missing starter fragment: ${before}`);
  return source.replace(before, after);
}

function instrument(starter) {
  let source = starter;
  for (const name of ['Track', 'Player', 'Lamp']) {
    const signature = new RegExp(`(function create${name}\\([^\\n]+\\) \\{)`);
    assert.match(source, signature);
    source = source.replace(signature, `$1\n  recordPart('${name.toLowerCase()}', group);`);
  }
  source = replace(source, "return {parent: 'actor', update() {}};", `return {parent:'actor', update(frame) {
    player.visible = !frame.partsProbe;
  }};`);
  return replace(source, 'lamp: createLamp}', 'lamp: createLamp, trail: createTrail}') + `
function recordPart(name, group) {
  group.name = 'gate-' + name;
  globalThis.partGate.push({name, group});
}
function createTrail({THREE, group, resources, state, surface}) {
  recordPart('trail', group);
  state.firstContext ??= surface.contextId;
  group.userData.firstContext = state.firstContext;
  state.samples ??= [];
  group.userData.samples = state.samples;
  group.userData.historyAtBuild = [...state.samples];
  const geometry = resources.own(new THREE.BoxGeometry(.12, .12, .12));
  geometry.addEventListener('dispose', () => { group.userData.frees = (group.userData.frees ?? 0) + 1; });
  const material = resources.own(new THREE.MeshBasicMaterial({color: 0xff3377}));
  group.add(new THREE.Mesh(geometry, material));
  return {parent: 'actor', update(frame) {
    if (state.samples.at(-1) !== frame.steps) state.samples.push(frame.steps);
    group.position.y = .7;
  }};
}
function createMarker({group}) {
  recordPart('marker', group);
  return {parent:'trail'};
}
`;
}

async function snapshot(page) {
  return page.evaluate(() => {
    const calls = {}, disposed = {}, live = {}, root = window.partGateRoot;
    for (const {name, group} of window.partGate) {
      calls[name] = (calls[name] ?? 0) + 1;
      if (group.userData.frees) disposed[group.uuid] = group.userData.frees;
    }
    root.traverse(group => {
      if (!group.name.startsWith('gate-')) return;
      const child = group.children[0];
      live[group.name.slice(5)] = {group:group.uuid, child:child?.uuid, geometry:child?.geometry?.uuid,
        material:child?.material?.uuid, parent:group.parent.uuid, ...group.userData};
    });
    const contexts = new Set(window.gateContexts.filter(row => ['webgl2','webgpu'].includes(row.kind)).map(row => row.ctx));
    return {calls, disposed, live, root:root.uuid, contexts:contexts.size};
  });
}

export async function verifyRenderParts({project, pages, dimension, starter, inspect, publish, hash, pixels, gameSource}) {
  const base = instrument(starter);
  const states = () => Promise.all(pages.map(inspect));
  const trace = () => Promise.all(pages.map(snapshot));
  const pictures = () => Promise.all(pages.map(async p => (await pixels(p)).digest));
  async function release(source, kind = 'paint', {game, newContext = false} = {}) {
    const before = await states();
    await publish(project, 'render-scene.mjs', source, game);
    await Promise.all(pages.map(async (page, i) => {
      const old = before[i], seq = old.reports.at(-1).receiptSequence;
      await page.waitForFunction(({offer, seq, paired}) => {
        const {latestReports:r} = window.gameLab.inspect();
        return r.render.renderHash === offer && r.render.receiptSequence > seq && (!paired || r.game.receiptSequence > seq);
      }, {offer:hash(source), seq, paired:game !== undefined});
      const now = await inspect(page), r = now.latestReports.render;
      assert.equal(r.kind, kind, JSON.stringify(r));
      assert.equal(r.session, old.latestReports.render.session);
      if (newContext) assert.notEqual(now.render.contextId, old.render.contextId, 'new root needs its own GPU context');
      else assert.equal(now.render.contextId, old.render.contextId, 'persistent GPU context');
      if (kind === 'retained') assert.deepEqual(now.render, old.render);
      assert.equal(r.activeRenderHash, kind === 'retained' ? old.render.hash : hash(source));
      assert.equal(now.render.hash, r.activeRenderHash);
      assert.equal(now.mounts, 1); assert.ok(now.sameBody && now.sameCallbacks);
      assert.equal(now.frame.round, old.frame.round); assert.equal(now.frame.score, old.frame.score);
      if (game === undefined || kind === 'retained') {
        for (const key of ['frame','input','revision','edition','bundle','fault']) assert.deepEqual(now[key],old[key],key);
      }
      if (game === undefined) assert.deepEqual(now.latestReports.game,old.latestReports.game);
      else if (kind === 'retained') assert.equal(now.latestReports.game.kind,'retained');
      else {
        assert.ok(['direct','migrated'].includes(now.latestReports.game.kind),JSON.stringify(now.latestReports.game));
        assert.equal(now.frame.partsProbe, 1); assert.equal(now.edition,old.edition+1);
      }
    }));
  }

  await Promise.all(pages.map(p => p.evaluate(() => { window.partGate = []; })));
  await release(base);
  for (const p of pages) {
    await p.evaluate(() => {
      const actor = window.partGate.find(row => row.name === 'player').group.parent;
      window.partGateRoot = actor.parent;
      if (!window.partGateRoot.isScene) throw Error('player must be attached to the actor anchor');
    });
    const old = await inspect(p);
    await p.keyboard.press('Escape');
    await p.waitForFunction(n => window.gameLab.inspect().frame.steps >= n + 8, old.frame.steps);
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => window.gameLab.inspect().frame.phase === 'paused');
  }
  const initial = await trace(), beforeLight = await pictures();
  const lamp = replace(base, '0xffeedc, 2', '0xff1000, 5');
  await release(lamp);
  const afterLight = await trace(), lightPixels = await pictures();
  for (const [i, value] of afterLight.entries()) {
    const old = initial[i]; assert.ok(old.live.trail.samples.length >= 2);
    assert.equal(value.contexts, old.contexts); assert.equal(value.root, old.root);
    assert.deepEqual(value.calls, {...old.calls, lamp:old.calls.lamp+1});
    assert.notEqual(value.live.lamp.child, old.live.lamp.child);
    assert.notEqual(lightPixels[i],beforeLight[i],'changed light must affect presented pixels');
    for (const key of ['track','player','trail']) assert.deepEqual(value.live[key],old.live[key],key);
    assert.equal(value.live.player.parent,value.live.trail.parent);
  }
  let comment = lamp + '\n// Publication with unchanged factories. 测试🌊';
  if (dimension === '3d') comment += 'x'.repeat(1024 * 1024 - Buffer.byteLength(comment));
  await release(comment);
  assert.deepEqual(await trace(), afterLight, 'module-only save must preserve all objects and resources');
  if (dimension === '3d') {
    const before = await states(), shown = await pictures();
    await publish(project, 'render-scene.mjs', comment + 'x');
    for (const [i, page] of pages.entries()) {
      const old = before[i], previous = old.latestReports.render;
      await page.waitForFunction(seq => window.gameLab.inspect().latestReports.render.receiptSequence > seq,
        previous.receiptSequence, {timeout:30000});
      const now = await inspect(page), report = now.latestReports.render;
      const offer = await fetch(project.url + 'render').then(r => r.json());
      assert.match(offer.error, /render-scene\.mjs.*1048577\s*\/\s*1048576/);
      assert.equal(report.session, previous.session); assert.equal(report.renderHash, offer.hash);
      assert.equal(report.kind, 'retained'); assert.equal(report.stage, 'render.prepare');
      assert.ok(report.detail.includes(offer.error)); assert.equal(report.activeRenderHash, hash(comment));
      for (const key of ['frame','render','bundle','edition','revision','mounts','input','fault']) assert.deepEqual(now[key], old[key], key);
      assert.ok(now.sameBody && now.sameCallbacks); assert.deepEqual(now.latestReports.game, old.latestReports.game);
    }
    assert.deepEqual(await trace(), afterLight); assert.deepEqual(await pictures(), shown);
  }

  const trail = replace(lamp, '0xff3377','0x77ff33');
  await release(trail);
  const renewed = await trace();
  for (const [i, value] of renewed.entries()) {
    const old = afterLight[i]; assert.deepEqual(value.calls,{...old.calls,trail:old.calls.trail+1});
    assert.notEqual(value.live.trail.group,old.live.trail.group);
    assert.deepEqual(value.live.trail.historyAtBuild,old.live.trail.samples);
    assert.deepEqual(value.live.trail.samples,old.live.trail.samples);
    assert.equal(value.disposed[old.live.trail.group],1);
  }
  const marker = replace(trail,'trail: createTrail}', 'trail: createTrail, marker: createMarker}');
  await release(marker); const withMarker = await trace();
  for (const [i, value] of withMarker.entries()) {
    assert.deepEqual(value.calls,{...renewed[i].calls, marker:1});
    assert.equal(value.live.marker.parent,value.live.trail.group);
  }
  // The light on the ocean boat uses this same part-to-part attachment. Replacing its
  // parent must keep the child object and move it, including on a rejected orphan edit.
  const newParent = replace(replace(marker,'0x77ff33','0x33ff77'), 'group.position.y = .7;', `
    if (!group.userData.dynamicMesh) {
      group.userData.firstParent = group.parent.uuid;
      group.userData.firstMarker = group.children.find(child => child.name === 'gate-marker')?.uuid;
      const dynamic = new THREE.Mesh(geometry, material);
      group.add(dynamic); group.userData.dynamicMesh = dynamic.uuid;
    }
    group.position.y = .7;`);
  await release(newParent); const reattached = await trace();
  const trailOrder = () => Promise.all(pages.map(p => p.evaluate(() => {
    const parent = window.partGateRoot.getObjectByName('gate-trail');
    return parent.children.map(child => ({id:child.uuid, parent:child.parent?.uuid, mesh:child.isMesh === true}));
  })));
  const mountedOrder = await trailOrder();
  for (const [i, value] of reattached.entries()) {
    const {trail, marker} = value.live;
    assert.equal(marker.group,withMarker[i].live.marker.group);
    assert.equal(marker.parent,trail.group);
    assert.equal(trail.firstParent,value.live.player.parent,'first update must run on the actor anchor');
    assert.equal(trail.firstMarker,marker.group,'first update must see the retained child');
    assert.deepEqual(mountedOrder[i], [
      {id:trail.child, parent:trail.group, mesh:true},
      {id:marker.group, parent:trail.group, mesh:false},
      {id:trail.dynamicMesh, parent:trail.group, mesh:true},
    ]);
    assert.notEqual(trail.group,withMarker[i].live.trail.group);
    assert.deepEqual(trail.samples,withMarker[i].live.trail.samples);
    assert.equal(value.calls.marker,withMarker[i].calls.marker);
  }
  const rejectedParent = replace(newParent, 'group.position.y = .7;', `
    if (!group.userData.firstMarker) throw Error('marker missing during preview');
    throw Error('reject mounted parent');`);
  await release(rejectedParent,'retained');
  for (const value of await states()) assert.match(value.latestReports.render.detail,/reject mounted parent/);
  assert.deepEqual(await trailOrder(),mountedOrder,'rejection restores the marker between the same two meshes');
  await release(replace(newParent,'trail: createTrail, marker:', 'marker:'),'retained');
  const beforeRemoval = await trace();
  assert.deepEqual(beforeRemoval.map(s => s.live),reattached.map(s => s.live));
  const withoutMarkerSource = replace(newParent,', marker: createMarker}', '}');
  await release(withoutMarkerSource); const withoutMarker = await trace();
  for (const [i, value] of withoutMarker.entries()) {
    const {marker:removed, ...remaining} = reattached[i].live;
    assert.ok(removed); assert.deepEqual(value.calls,beforeRemoval[i].calls); assert.deepEqual(value.live,remaining);
  }
  const helper = replace(withoutMarkerSource, 'roughness: .6','roughness: .2');
  await release(helper); const shared = await trace();
  for (const [i, value] of shared.entries()) {
    const old = withoutMarker[i]; assert.deepEqual(value.calls,{...old.calls,track:old.calls.track+1,player:old.calls.player+1});
    assert.deepEqual(value.live.trail,old.live.trail); assert.deepEqual(value.live.lamp,old.live.lamp);
  }
  const beforeFailure = await pictures();
  const invalid = replace(helper, 'group.position.y = .7;', "state.samples.push(-9); group.position.y = 4; throw Error('trail history rejected');");
  await release(invalid,'retained');
  const badReceipts = await states();
  for (const s of badReceipts) assert.match(s.latestReports.render.detail,/trail history rejected/);
  assert.deepEqual((await trace()).map(s => s.live),shared.map(s => s.live));
  assert.deepEqual(await pictures(),beforeFailure);

  // Only the mounted mesh owns these hooks. A private shadow is free to draw its own objects.
  // Each hook records a non-rollbackable effect before throwing. Rejection alone is insufficient.
  for (const hook of ['onBeforeRender', 'onAfterRender']) {
    await Promise.all(pages.map(page => page.evaluate(hook => {
      const mesh = window.partGateRoot.getObjectByName('gate-track').children[0];
      window.partGateHookCalls = 0;
      mesh[hook] = () => { window.partGateHookCalls++; throw Error('retained mesh hook called: ' + hook); };
    }, hook)));
    try {
      // The candidate's own draw always rejects, even on a host that safely isolates retained hooks.
      const badDraw = replace(helper,'group.position.y = .7;', `
        group.children[0].renderOrder = 100;
        group.children[0].onAfterRender = () => { throw Error('candidate draw rejected for ${hook}'); };
        group.position.y = .7;`);
      await release(badDraw,'retained');
      for (const page of pages) {
        assert.equal(await page.evaluate(() => window.partGateHookCalls), 0, `${hook} ran on the retained track`);
      }
      assert.deepEqual((await trace()).map(s => s.live),shared.map(s => s.live));
      assert.deepEqual(await pictures(),beforeFailure);
    } finally {
      await Promise.all(pages.map(page => page.evaluate(hook => {
        delete window.partGateRoot.getObjectByName('gate-track').children[0][hook];
      }, hook)));
    }
  }

  const game = replace(gameSource,'phase:state.phase','partsProbe:1,phase:state.phase');
  const paired = replace(helper,'group.position.y = .7;', `
    if (frame.partsProbe !== 1) throw Error('expected paired game frame');
    (group.userData.frames ??= []).push({phase:frame.phase, steps:frame.steps, context:surface.contextId});
    group.position.y = .95;`);
  const rejectedPair = replace(paired, 'group.position.y = .95;', "if (frame.phase === 'paused') { state.samples.push(-7); throw Error('paired trail rejected'); } group.position.y = .95;");
  await release(rejectedPair,'retained',{game});
  for (const s of await states()) assert.match(s.latestReports.game.detail,/paired trail rejected/);
  assert.deepEqual((await trace()).map(s => s.live),shared.map(s => s.live));
  assert.deepEqual(await pictures(), beforeFailure);
  // The disposable shadow accepts every frame. Only the final candidate update on
  // the mounted player's real graphics context sees the context that created this history.
  const liveFailure = replace(paired, 'group.position.y = .95;', `
    if (frame.phase === 'paused' && surface.contextId === state.firstContext) {
      state.samples.push(-8); group.position.y = 9; throw Error('live context trail rejected');
    }
    group.position.y = .95;`);
  await release(liveFailure,'retained',{game});
  for (const s of await states()) assert.match(s.latestReports.game.detail,/live context trail rejected/);
  assert.deepEqual((await trace()).map(s => s.live),shared.map(s => s.live));
  assert.deepEqual(await pictures(), beforeFailure);
  // A candidate which supports only non-empty histories must fail the new-round sample.
  const skipsFresh = replace(paired, 'group.position.y = .95;', `
    if (!group.userData.historyAtBuild.length) throw Error('fresh trail needs initialization');
    group.position.y = .95;`);
  await release(skipsFresh,'retained',{game});
  for (const s of await states()) {
    assert.equal(s.latestReports.game.stage,'preflight.sample');
    assert.match(s.latestReports.game.detail,/fresh trail needs initialization/);
  }
  assert.deepEqual((await trace()).map(s => s.live),shared.map(s => s.live));
  assert.deepEqual(await pictures(),beforeFailure);

  const finalPaint = replace(paired, 'group.position.y = .95;', `
    if (frame.phase !== 'paused' && group.userData.historyAtBuild.length) throw Error('fresh sample inherited live history');
    if (frame.phase === 'paused') {
      const mesh = group.children[0];
      mesh.scale.setScalar(10);
      mesh.material.toneMapped = false;
      mesh.onBeforeRender = () => {
        group.userData.finalDraws = (group.userData.finalDraws ?? 0) + 1;
        if (group.userData.finalDraws > 1) throw Error('validated final mesh drawn twice');
        mesh.material.color.setHex(0xff00ff);
      };
    }
    group.position.y = .95;`);
  await Promise.all(pages.map(page => page.evaluate(() => { window.partGatePairStart = window.partGate.length; })));
  await release(finalPaint,'paint',{game});
  const applied = await states();
  for (const [i,page] of pages.entries()) {
    const {frame,render} = applied[i];
    const result = await page.evaluate(contextId => {
      const trials = window.partGate.slice(window.partGatePairStart).filter(row => row.name === 'trail');
      const final = trials.filter(({group}) => group.userData.frames?.some(f => f.context === contextId));
      if (final.length !== 1) throw Error('expected one final trail on the active rendering context');
      const trail = final[0].group;
      window.partGateRoot = trail.parent.parent;
      if (!window.partGateRoot.isScene) throw Error('final trail must be mounted under the actor anchor');
      const board = document.querySelector('#board');
      const rgba = board.getContext('2d').getImageData(0, 0, board.width, board.height).data;
      let magenta = 0;
      for (let p = 0; p < rgba.length; p += 4) {
        if (rgba[p] > 225 && rgba[p+1] < 30 && rgba[p+2] > 225) magenta++;
      }
      return {magenta, playerVisible:window.partGateRoot.getObjectByName('gate-player').children[0].visible,
        frames:trail.userData.frames, finalDraws:trail.userData.finalDraws,
        fresh:trials.filter(row => row !== final[0]).map(({group}) => ({history:group.userData.historyAtBuild, frames:group.userData.frames}))};
    }, render.contextId);
    assert.deepEqual(result.frames,[{phase:'paused', steps:frame.steps, context:render.contextId}]);
    assert.equal(result.finalDraws,1);
    assert.equal(result.playerVisible,false,'unchanged player factory must receive the projected final frame');
    assert.ok(result.magenta > 50,`validated magenta trail missing from board (${result.magenta} pixels)`);
    const sampleFrames = result.fresh.flatMap(row => {
      assert.deepEqual(row.history,[],'fresh scene started with history from the paused game');
      return row.frames;
    });
    for (const [phase, steps] of [['ready',0],['playing',1]]) {
      assert.ok(sampleFrames.some(f => f.phase === phase && f.steps === steps && f.context !== render.contextId),
        `missing independent ${phase} sample at step ${steps}`);
    }
    const {live} = await snapshot(page);
    assert.deepEqual(live.trail.historyAtBuild,shared[i].live.trail.samples);
    assert.deepEqual(live.trail.samples,shared[i].live.trail.samples,'fresh steps must not enter installed history');
    console.log(`PASS parts ${dimension}/${render.backend}: context=${render.contextId}, steps=${frame.steps}, history=${live.trail.samples.length}, final draws=1, magenta pixels=${result.magenta}, retained callbacks=0`);
  }

  const beforeRoot = await trace();
  // Move trail to the first slot so positional state handoff cannot pass as a match by ID.
  const rootPaint = replace(replace(finalPaint, '0x102539', '0xff0000'),
    'track: createTrack, player: createPlayer, lamp: createLamp, trail: createTrail',
    'trail: createTrail, track: createTrack, player: createPlayer, lamp: createLamp');
  await release(rootPaint, 'paint', {newContext:true});
  const rootStates = await states();
  for (const [i, page] of pages.entries()) {
    await page.evaluate(contextId => {
      const trail = window.partGate.find(({name, group}) => name === 'trail' &&
        group.userData.frames?.some(frame => frame.context === contextId));
      const root = trail?.group.parent?.parent;
      if (!root?.isScene) throw Error('missing rebuilt trail on the active GPU context');
      window.partGateRoot = root;
    }, rootStates[i].render.contextId);
  }
  const rebuilt = await trace(), rootPixels = await Promise.all(pages.map(pixels));
  for (const [i, value] of rebuilt.entries()) {
    const old = beforeRoot[i], {frame} = rootStates[i];
    assert.equal(frame.phase, 'paused'); assert.ok(frame.steps > 0 && old.live.trail.samples.length >= 2);
    assert.ok(value.contexts > old.contexts, 'the browser must acquire a new GPU context');
    assert.notEqual(value.root, old.root);
    assert.deepEqual(Object.keys(value.live).sort(), Object.keys(old.live).sort());
    for (const name of Object.keys(old.live)) assert.notEqual(value.live[name].group, old.live[name].group, name);
    assert.equal(value.live.trail.parent, value.live.player.parent);
    assert.deepEqual(value.live.trail.historyAtBuild, old.live.trail.samples);
    assert.deepEqual(value.live.trail.samples, old.live.trail.samples);
    assert.equal(value.live.trail.firstContext, applied[i].render.contextId);
    assert.equal(value.disposed[old.live.trail.group], 1);
    const [r, g, b] = rootPixels[i].background;
    assert.ok(r > 140 && r > 2*g && r > 2*b, `new root background missing from board: ${rootPixels[i].background}`);
  }

  const brokenRoot = replace(rootPaint, 'actor.position.set(', `
    if (frame.phase === 'paused') {
      scene.getObjectByName('gate-trail').userData.samples.push(-11);
      throw Error('rebuilt root rejected');
    }
    actor.position.set(`);
  await release(brokenRoot, 'retained');
  const rejected = await states(), kept = await trace();
  assert.deepEqual(await pictures(), rootPixels.map(p => p.digest), 'every paused board pixel survives a failed root');
  for (const [i, value] of kept.entries()) {
    assert.match(rejected[i].latestReports.render.detail, /rebuilt root rejected/);
    assert.equal(rejected[i].latestReports.render.stage, 'render.preflight');
    assert.ok(value.contexts > rebuilt[i].contexts, 'the failed root must run on a private GPU');
    assert.equal(value.root, rebuilt[i].root);
    assert.deepEqual(value.live, rebuilt[i].live, 'candidate writes must not enter the mounted history');
    assert.equal(value.disposed[value.live.trail.group], undefined);
  }

  const localPaint = replace(rootPaint, 'mesh.material.color.setHex(0xff00ff)', 'mesh.material.color.setHex(0x00ff00)');
  await release(localPaint);
  const local = await trace(), localPixels = await pictures();
  for (const [i, value] of local.entries()) {
    const old = kept[i];
    assert.equal(value.root, old.root); assert.equal(value.contexts, old.contexts);
    assert.deepEqual(value.calls, {...old.calls, trail:old.calls.trail+1});
    for (const name of ['track','player','lamp']) assert.deepEqual(value.live[name], old.live[name], name);
    assert.notEqual(value.live.trail.group, old.live.trail.group);
    assert.deepEqual(value.live.trail.historyAtBuild, old.live.trail.samples);
    assert.deepEqual(value.live.trail.samples, old.live.trail.samples);
    assert.notEqual(localPixels[i], rootPixels[i].digest, 'local trail edit must reach the board after rejection');
  }
}
