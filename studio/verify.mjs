import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chromium' });
const checks = [],
  pageErrors = [];
function passed(name, evidence) {
  checks.push({ name, evidence });
  console.log('PASS', name);
}
try {
  const p = await browser.newPage();
  let nav = 0;
  p.on('framenavigated', (f) => {
    if (f === p.mainFrame()) nav++;
  });
  p.on('pageerror', (err) => pageErrors.push(err.message));
  await p.clock.install();
  await p.clock.pauseAt(new Date(Date.now() + 1000));
  await p.goto(new URL('../live-studio.html', import.meta.url).href);
  await p.waitForFunction(() => window.bootError || window.studio?.lanes.length === 2);
  assert.equal(await p.evaluate(() => window.bootError), undefined);
  const state = () => p.evaluate(() => studio.inspect());
  const frame = (id) => p.evaluate((i) => studio.vm.frame(i), id);
  const preview = (v, script) =>
    p.evaluate(([v, s]) => studio.preview(v, s ?? testCatalog.agent), [v, script]);
  const commit = (ticket, fault = -1) => p.evaluate(([t, f]) => studio.commit(t, f), [ticket, fault]);
  const good = async (v, src) => {
    const r = await preview(v, src);
    assert.equal(r.kind, 'prepared', JSON.stringify(r));
    return r;
  };
  const cdp = await p.context().newCDPSession(p);
  async function registrations(target, type) {
    const obj = await cdp.send('Runtime.evaluate', { expression: target, objectGroup: 'listeners' });
    try {
      return (
        await cdp.send('DOMDebugger.getEventListeners', { objectId: obj.result.objectId })
      ).listeners.filter((l) => l.type === type).length;
    } finally {
      await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'listeners' });
    }
  }
  const board = "document.querySelector('#lane-0')";
  assert.equal(await registrations(board, 'keyup'), 0);
  const initialDown = await registrations(board, 'keydown');
  assert.equal(initialDown, 1);
  await p.evaluate(() => {
    window.oldCanvases = studio.lanes.map((l) => l.canvas);
    window.oldHandlers = studio.lanes.map((l) => l.handlers.press);
    studio.tick(0);
  });
  let t = await good(1);
  assert.equal(t.detail.treatment, 'direct');
  assert.equal((await commit(t.ticket)).kind, 'direct');
  await p.evaluate(() => studio.tick(0));
  assert.equal((await frame(0)).score, 3);
  passed('same-layout direct patch; held tick now adds two', {
    revision: (await state()).revision,
    score: 3,
  });
  await p.locator('#lane-0').focus();
  await p.keyboard.press('o');
  await p.keyboard.down('Space');
  assert.equal((await frame(0)).armed, true);
  const oldDrop = (await frame(0)).drops;
  assert.equal(oldDrop.length, 1);
  const oldTask = await p.evaluate(() => {
    studio.arm(0);
    studio.arm(1);
    return studio.startRoute(0);
  });
  await p.clock.runFor(350);
  await p.evaluate(() => studio.pin('classMethod'));
  const boundMethod = await preview(2);
  assert.equal(boundMethod.kind, 'retained');
  assert.match(boundMethod.detail, /class method is externally held/);
  await p.evaluate(() => studio.pin(false));
  const before = await state();
  assert.equal(before.lanes[0].cooldown.remaining, 150);
  const wrong = await preview(
    2,
    `function(s,t){const p=(${await p.evaluate(() => testCatalog.agent)})(s,t);p.lanes[1].points[0].x=999;return p}`,
  );
  assert.equal(wrong.kind, 'retained');
  assert.match(wrong.detail, /coordinate/);
  assert.deepEqual(await state(), before);
  t = await good(2);
  assert.equal(await registrations(board, 'keyup'), 0);
  assert.deepEqual(await state(), before);
  const failure = await commit(t.ticket, 1);
  assert.equal(failure.kind, 'retained');
  assert.match(failure.detail, /B/);
  assert.deepEqual(await state(), before);
  assert.equal(await registrations(board, 'keyup'), 0);
  assert.equal(await p.locator('.shield').count(), 0);
  passed('all-lane preflight and injected late host rollback', {
    heldMethodRefusal: boundMethod.detail,
    coordinateRefusal: wrong.detail,
    lateHostFailure: failure.detail,
    liveListeners: 0,
    originalRemaining: 150,
  });
  t = await good(2);
  const skip = await commit(t.ticket);
  assert.equal(skip.kind, 'migrated', JSON.stringify(skip));
  const migrated = await state();
  assert.equal(migrated.mounts, 2);
  assert.equal(migrated.constructors, 2);
  assert.equal(migrated.lanes[0].cooldown.remaining, 60);
  for (const [i, l] of migrated.lanes.entries()) {
    assert.equal(l.sameObjects, true);
    assert.equal(l.heldFunctions, true);
    assert.deepEqual(
      l.frame.body,
      before.lanes[i].frame.body.map((n) => ({ x: n % 8, y: n >> 3 })),
    );
    assert.deepEqual(l.frame.drops, before.lanes[i].frame.drops);
    assert.equal(l.frame.armor, 11);
    assert.equal(l.frame.correctClass, true);
    assert.equal(l.frame.aliases, true);
    assert.deepEqual(l.frame.shield, { hp: 3 + before.lanes[i].frame.score });
  }
  assert.equal(await p.locator('.shield').count(), 2);
  assert.equal((await commit(t.ticket)).kind, 'retained');
  assert.equal(await p.locator('.shield').count(), 2);
  assert.equal(await registrations(board, 'keydown'), initialDown);
  assert.equal(await registrations(board, 'keyup'), 1);
  await p.keyboard.up('Space');
  let s = await state();
  assert.equal(s.lanes[0].frame.shots, 1);
  assert.equal(s.lanes[0].stats.release, 1);
  assert.equal(s.lanes[0].frame.score, 6);
  assert.equal(s.lanes[1].frame.shots, 0);
  assert.equal(s.lanes[0].frame.drops.length, 2);
  assert.equal(s.lanes[1].frame.drops.length, 0);
  passed('first real keyup after a held key, new private helper uses old body and new per-lane array', {
    A: s.lanes[0].frame,
    B: s.lanes[1].frame,
    keydownRegistrations: 1,
    keyupRegistrations: 1,
  });
  passed(
    'aliased graph migrated in place, class/prototype and imported module updated, partial init once',
    {
      constructors: migrated.constructors,
      mounts: migrated.mounts,
      AIntegrity: s.lanes[0].sameObjects,
      shields: migrated.lanes.map((l) => l.frame.shield.hp),
      armor: 11,
      rewardFromNewModule: 3,
    },
  );
  await p.clock.runFor(59);
  assert.equal((await frame(0)).pulses, 0);
  await p.clock.runFor(2);
  assert.equal((await frame(0)).pulses, 3);
  assert.equal((await frame(1)).pulses, 3);
  await p.clock.runFor(500);
  assert.equal((await frame(0)).pulses, 3);
  passed('500 ms cooldown hot-swapped to 200 ms, preserving elapsed fraction, fires once', {
    oldRemaining: 150,
    newRemaining: 60,
    beforeExpiry: 0,
    afterExpiry: 3,
  });
  await p.evaluate((id) => studio.finishRoute(0, id, 99), oldTask);
  s = await state();
  assert.equal(s.lanes[0].stats.ignored, 1);
  assert.equal(s.lanes[0].frame.route, 0);
  await p.locator('#new').click();
  const c = await frame(2);
  assert.equal(c.shield.hp, 3);
  assert.deepEqual(c.drops, []);
  assert.equal(c.correctClass, true);
  assert.equal((await state()).constructors, 3);
  assert.equal(await registrations("document.querySelector('#lane-2')", 'keyup'), 1);
  assert.equal(await p.locator('.shield').count(), 3);
  const cap = await preview(3);
  assert.equal(cap.kind, 'retained');
  assert.match(cap.detail, /Web Audio/);
  await p.locator('#audio').click();
  await p.waitForFunction(() => !!studio.audio);
  await p.evaluate(() => studio.pin(true));
  const held = await preview(3);
  assert.equal(held.kind, 'retained');
  assert.match(held.detail, /outside/);
  await p.evaluate(() => studio.pin(false));
  t = await good(3);
  await p.evaluate(() => studio.tick(1));
  const stale = await commit(t.ticket);
  assert.equal(stale.kind, 'retained');
  assert.match(stale.detail, /变化/);
  assert.equal((await state()).edition, 2);
  const fin = await p.evaluate(() => studio.startRoute(1));
  t = await good(3);
  assert.match(t.detail.native, /3 removed/);
  const broken = await commit(t.ticket, 1);
  assert.equal(broken.kind, 'retained');
  s = await state();
  assert.ok(s.lanes.every((l) => !l.gain && l.shield));
  assert.equal(await registrations('window', 'keyup'), 0);
  assert.equal(await registrations(board, 'keyup'), 1);
  t = await good(3);
  assert.equal((await commit(t.ticket)).kind, 'migrated');
  assert.equal(await registrations(board, 'keyup'), 0);
  assert.equal(await registrations('window', 'keyup'), 3);
  assert.equal(await p.evaluate(() => studio.lanes.every((l) => l.gain instanceof GainNode)), true);
  await p.locator('#lane-0').focus();
  await p.keyboard.press('Space');
  s = await state();
  assert.equal(s.lanes[0].frame.shots, 2);
  assert.equal(s.lanes[0].stats.release, 2);
  assert.equal(s.lanes[1].stats.release, 0);
  await p.evaluate((id) => studio.finishRoute(1, id, 8), fin);
  assert.equal((await frame(1)).route, 8);
  passed(
    'fresh C, missing host capability, externally retained helper, stale ticket, actual rebind/removal',
    {
      freshC: c.shield,
      missing: cap.detail,
      escaped: held.detail,
      stale: stale.detail,
      stage: t.detail.native,
      windowListeners: 3,
      audio: '3 real silent GainNodes',
    },
  );
  const cancelled = await p.evaluate(() => studio.startRoute(0));
  const cancelScript = (await p.evaluate(() => testCatalog.agent)).replace(
    "target === 2 ? 'discard' : 'finish'",
    "'cancel'",
  );
  t = await good(4, cancelScript);
  assert.equal((await commit(t.ticket)).kind, 'migrated');
  await p.evaluate(() => Promise.resolve());
  s = await state();
  assert.equal(s.lanes[0].stats.cancelled, 1);
  assert.equal(s.lanes[0].pending.length, 0);
  assert.equal(await registrations('window', 'keyup'), 0);
  assert.equal(await registrations(board, 'keyup'), 0);
  assert.equal(await registrations(board, 'keydown'), 1);
  assert.ok(s.lanes.every((l) => !l.gain));
  await p.keyboard.press('Space');
  assert.equal((await frame(0)).shots, 2);
  assert.equal((await state()).lanes[0].stats.release, 2);
  await p.keyboard.press('o');
  assert.equal((await frame(0)).drops.length, 4);
  await p.evaluate(() => studio.startRoute(0, 50, 12));
  await p.clock.runFor(51);
  assert.equal((await frame(0)).route, 12);
  passed(
    'pending async operations: discard old result, accept compatible completion, abort, and deliver new result',
    { ignored: 99, acceptedUnderNewSchema: 8, cancelledTask: cancelled, newRoute: 12 },
  );
  const intact = await p.evaluate(() => {
    studio.vm.gc();
    return studio.lanes.map((l, i) => ({
      native: studio.vm.same(i) && studio.vm.rootIdentity(i),
      originalCanvas: i > 1 || l.canvas === oldCanvases[i],
      originalPress: i > 1 || l.handlers.press === oldHandlers[i],
    }));
  });
  assert.ok(intact.every((l) => Object.values(l).every(Boolean)));
  assert.equal(nav, 1);
  assert.deepEqual(pageErrors, []);
  passed('cleanup: no live keyup remains, keydown still works, one navigation, old handles survive GC', {
    nav,
    intact,
    shots: 2,
  });
  const authored = await p.evaluate(async () => {
    const src = testCatalog.modules.filter((m) => m.game)[4].source;
    const poison = await studio.propose('globalThis.starts += 700;\n' + src, testCatalog.agent);
    const mark = studio.vm.starts();
    const later = src
      .replace(
        '  function tick() {',
        '  function tailBonus() { return body.length + shield.hp; }\n  function tick() {',
      )
      .replace('body.pop(); score++;', 'body.pop(); score += tailBonus();');
    const proposal = await studio.propose(later, testCatalog.agent);
    if (proposal.kind !== 'prepared') throw Error(JSON.stringify(proposal));
    const receipt = studio.commit(proposal.ticket);
    const before = studio.vm.frame(0);
    studio.tick(0);
    const after = studio.vm.frame(0);
    return {
      poison,
      mark,
      proposal,
      receipt,
      delta: after.score - before.score,
      expected: before.body.length + before.shield.hp,
      identity: studio.vm.same(0) && studio.vm.rootIdentity(0),
    };
  });
  assert.equal(authored.poison.kind, 'retained');
  assert.equal(authored.mark, 3);
  assert.equal(authored.receipt.kind, 'migrated');
  assert.equal(authored.delta, authored.expected);
  assert.ok(authored.identity);
  passed(
    'new source authored after mount: new helper reads two old captures; top-level side effect rejected before evaluation',
    {
      refusal: authored.poison.detail,
      added: authored.proposal.detail.native,
      scoreDelta: authored.delta,
    },
  );
  const directAgain = await p.evaluate(async () => {
    const src = studio.authored.get(studio.edition).source.replace('return body.length + shield.hp;', 'return body.length + shield.hp + 10;');
    const pre = await studio.propose(src, 'function(){throw Error("unneeded migration ran")}');
    if(pre.kind!=='prepared')throw Error(JSON.stringify(pre));const out = studio.commit(pre.ticket);
    const old=studio.vm.frame(0);studio.tick(0);return {out,delta:studio.vm.frame(0).score-old.score};
  });
  assert.equal(directAgain.out.kind,'direct');assert.equal(directAgain.delta,authored.delta+10);
  passed('runtime classified a novel body-only edit as direct without calling the Agent script',directAgain);
  assert.deepEqual(pageErrors,[]);assert.equal(nav,1);
  await p.screenshot({ path: fileURLToPath(new URL('verified.png', import.meta.url)) });
  await p.evaluate(() => studio.close());
  const report = {
    browser: browser.version(),
    wasmSha256: createHash('sha256')
      .update(fs.readFileSync(new URL('../build/studio.wasm', import.meta.url)))
      .digest('hex'),
    pageErrors,
    navigations: nav,
    checks,
  };
  fs.writeFileSync(new URL('results.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  console.log('verified', checks.length, 'groups;', report.browser, report.wasmSha256);
} finally {
  await browser.close();
}
