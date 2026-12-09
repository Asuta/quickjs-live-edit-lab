// Both pages belong to the disposable Canvas starter used by verify:upgrade.
import assert from 'node:assert/strict';
import {expect} from 'playwright/test';
import {sourceHash} from '../framework/runtime/publication.mjs';

const poll = fn => expect.poll(fn, {timeout:12000}); // The caller has frozen the live game's clock.
const inspect = page => page.evaluate(() => window.gameLab.inspect());
const buttonSelector = '#game-hud button[data-hold="right"]';

export async function verifyStyleUpgrade(page, peer, original, save) {
  const url = page.url();
  const cssURL = source => new URL(`/style.css?__style_snapshot=${sourceHash(source)}`, url).href;
  const legacy = await fetch(new URL('/style.css?v=1', url));
  assert.equal(legacy.status, 200); assert.equal(await legacy.text(), original);
  assert.equal((await fetch(new URL('/style.css?__style_snapshot=0000000000000000', url))).status, 404);
  const color = tab => tab.locator(buttonSelector).evaluate(el => getComputedStyle(el).backgroundColor);
  const tabs = [page, peer];
  const lanes = await Promise.all(tabs.map(async tab => {
    await poll(async () => (await inspect(tab)).latestReports.style?.activeStyleHash).toBe(sourceHash(original));
    const state = await inspect(tab);
    assert.equal(state.latestReports.style.stage, 'style.synced');
    const button = await tab.locator(buttonSelector).evaluateHandle(el => el);
    return {tab, state, button, originalColor:await color(tab)};
  }));
  assert.equal(lanes[0].state.frame.phase, 'paused');
  assert.ok(lanes[0].state.frame.steps > 0 && lanes[0].state.frame.player.x !== 100);
  assert.notEqual(lanes[0].state.latestReports.game.session, lanes[1].state.latestReports.game.session);

  async function verifyPage({tab, state, button}, offered, active, kind, stage, background) {
    await poll(async () => (await inspect(tab)).latestReports.style?.styleHash).toBe(sourceHash(offered));
    const now = await inspect(tab), receipt = now.latestReports.style;
    assert.equal(receipt.activeStyleHash, sourceHash(active), JSON.stringify(receipt));
    assert.equal(receipt.kind, kind, JSON.stringify(receipt));
    assert.equal(receipt.stage, stage, JSON.stringify(receipt));
    assert.equal(receipt.session, state.latestReports.game.session);
    assert.equal(receipt.mounts, 1); assert.ok(receipt.sameBody && receipt.sameCallbacks);
    assert.deepEqual(receipt.before, receipt.after); assert.equal(receipt.after.round, state.frame.round);
    assert.equal(await color(tab), background, 'CSS applied to the visible HUD button');
    assert.ok(await button.evaluate((el, selector) => el === document.querySelector(selector), buttonSelector), 'HUD button replaced');
    assert.equal(now.mounts, 1); assert.ok(now.sameCallbacks && now.sameBody);
    for (const key of ['frame','edition','revision','bundle','input','fault']) assert.deepEqual(now[key], state[key], key);
    assert.deepEqual(now.latestReports.game, state.latestReports.game, 'CSS save published a game receipt');
    return receipt;
  }
  async function verifyServer(source, receipts) {
    const expected = sourceHash(source);
    await poll(async () => {
      const status = await fetch(new URL('/status', url)).then(r => r.json());
      return status.style?.hash === expected && !status.style.error && receipts.every(receipt =>
        status.reports.some(r => r.channel === 'style' && r.session === receipt.session && r.receiptSequence === receipt.receiptSequence &&
          r.kind === receipt.kind && r.stage === receipt.stage && r.styleHash === expected && r.activeStyleHash === receipt.activeStyleHash));
    }).toBe(true);
  }
  const theme = rgb => `${original}\n${buttonSelector} { background-color: ${rgb}; }\n`;
  const green = 'rgb(11, 79, 41)', purple = 'rgb(113, 22, 85)', blue = 'rgb(22, 46, 131)';
  const first = theme(green), second = theme(purple), delayed = theme(blue);
  assert.ok(lanes.every(lane => lane.originalColor !== green));
  const legacyPage = await peer.context().browser().newPage();
  try {
    // Exercise an existing project's unpinned link and a CSSOM rule installed before the player boots.
    await legacyPage.route(url, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace(new URL(cssURL(original)).search, '?v=1');
      await route.fulfill({response, body});
    });
    await legacyPage.addInitScript(() => document.addEventListener('load', event => {
      const link = event.target;
      if (link instanceof HTMLLinkElement && link.href.endsWith('/style.css?v=1')) {
        window.initialSheet = link.sheet;
        link.sheet.insertRule(':root { --startup-rule: kept; }');
      }
    }, true));
    await legacyPage.goto(url);
    await poll(() => legacyPage.evaluate(() => window.gameLab?.inspect().latestReports.style?.stage)).toBe('style.synced');
    assert.ok(await legacyPage.evaluate(() => window.initialSheet === document.querySelector('link[rel="stylesheet"]').sheet));
    assert.equal(await legacyPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--startup-rule').trim()), 'kept');
  } finally { await legacyPage.close(); }
  const startup = await peer.context().browser().newPage();
  try {
    // Delay the real SSE connection until after the first sheet has loaded and changed on disk.
    let connect;
    await startup.route(u=>u.pathname==='/host-events', route => { connect = route; });
    await startup.goto(url);
    await poll(() => Boolean(connect)).toBe(true);
    assert.equal(await startup.locator('link[rel="stylesheet"]').evaluate(link => link.sheet.href), cssURL(original));
    await save(first);
    await poll(async () => (await (await fetch(new URL('/status', url))).json()).style.hash).toBe(sourceHash(first));
    await connect.continue();
    await poll(async () => (await inspect(startup)).latestReports.style?.stage).toBe('style.applied');
    assert.equal(await color(startup), green);
    assert.ok(await startup.locator('#release-feed').getByText('样式已更新').count());
  } finally { await startup.close(); }
  await verifyServer(first, await Promise.all(lanes.map(lane => verifyPage(lane, first, first, 'paint', 'style.applied', green))));

  // Only one browser loses the actual versioned request. The other proves the server offered valid CSS.
  await page.route(cssURL(second), route => route.abort('failed'), {times:1});
  await save(second);
  await verifyServer(second, await Promise.all([
    verifyPage(lanes[0], second, first, 'retained', 'style.load', green),
    verifyPage(lanes[1], second, second, 'paint', 'style.applied', purple),
  ]));
  const prior = await fetch(cssURL(first));
  assert.ok(prior.ok); assert.match(prior.headers.get('content-type'), /^text\/css\b/i);
  assert.equal(await prior.text(), first, 'previous hash must still serve its own CSS bytes');
  await save(first);
  await verifyServer(first, await Promise.all([
    verifyPage(lanes[0], first, first, 'synced', 'style.synced', green),
    verifyPage(lanes[1], first, first, 'paint', 'style.applied', green),
  ]));

  // Hold an older load past the newer save and its installation. A canceled request can terminate
  // before the gate opens, so accept either browser network outcome when draining the old request.
  const delayedURL = cssURL(delayed);
  let held;
  await page.route(delayedURL, route => { held = route; }, {times:1});
  const settled = request => request.url() === delayedURL;
  let finished = false;
  const observe = request => { if (settled(request)) finished = true; };
  page.on('requestfinished', observe); page.on('requestfailed', observe);
  try {
    await save(delayed);
    await poll(() => Boolean(held)).toBe(true);
    assert.equal(await color(page), green, 'old CSS must stay active while loading');
    await save(original);
    const receipts = await Promise.all(lanes.map(lane => verifyPage(lane, original, original, 'paint', 'style.applied', lane.originalColor)));
    await held.fulfill({contentType:'text/css', body:delayed}); held = null;
    await poll(() => finished).toBe(true);
    await page.clock.runFor(50);
    const final = await verifyPage(lanes[0], original, original, 'paint', 'style.applied', lanes[0].originalColor);
    assert.equal(final.receiptSequence, receipts[0].receiptSequence, 'late CSS completion replaced the latest receipt');
    await verifyServer(original, receipts);
  } finally {
    if (held) await held.abort();
    page.off('requestfinished', observe); page.off('requestfailed', observe);
  }
  console.log(`PASS CSS: painted paused round=${lanes[0].state.frame.round}, steps=${lanes[0].state.frame.steps}; preserved VM and button identity, per-page load failure, same-content recovery and late load`);
}
