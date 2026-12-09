// Exercise a running standalone Canvas game. The padding is inside the factory so its
// retained source used for identity checks is as large as the published module.
import assert from 'node:assert/strict';
import {expect} from 'playwright/test';

export async function verifySizeUpgrade({page,url,source,inspect,change}) {
  const limit=1024*1024;
  const edit=(text,old,next)=>{assert.ok(text.includes(old),old);return text.replace(old,next);};
  await page.keyboard.down('ArrowRight');await page.clock.runFor(160);
  await page.keyboard.up('ArrowRight');await page.keyboard.press('Escape');
  const old=await inspect(page);
  assert.equal(old.frame.phase,'paused');assert.ok(old.frame.steps>0&&old.frame.player.x>100);
  const probe=edit(source,'if(e.v!==1)return;',`if(e.v!==1)return;
      if(e.type==='keydown'&&e.code==='KeyZ'){state.cache='x'.repeat(${limit});return;}
      if(e.type==='keydown'&&e.code==='KeyX'){delete state.cache;return;}`);
  const padded=edit(probe,'function speed()', '/* 海🌊 */\n  function speed()');
  const full=edit(padded,'海🌊','海🌊'+'x'.repeat(limit-Buffer.byteLength(padded)));
  const applied=await change(page,{'game.mjs':full},'direct','applied',{scene:'验证大模块同局更新'});
  assert.deepEqual(applied.frame,old.frame);assert.equal(applied.revision,old.revision+1);
  async function checkServerUsage(receipt){
    await expect.poll(async()=>{
      const {reports}=await fetch(url+'status').then(r=>r.json());
      return reports.find(r=>r.session===receipt.session&&r.receiptSequence===receipt.receiptSequence)?.usage;
    },{timeout:12000}).toEqual(receipt.usage);
  }
  const {usage}=applied.latestReports.game;
  assert.equal(usage.sourceBytes,limit);assert.ok(usage.captureBytes>0&&usage.captureBytes<16384);
  assert.ok(usage.framePeakBytes>=Buffer.byteLength(JSON.stringify(old.frame))&&usage.framePeakBytes<16384);
  await checkServerUsage(applied.latestReports.game);

  async function retained(code,stage,match){
    const state=await change(page,{'game.mjs':code},'retained',stage);
    assert.match(state.latestReports.game.detail,match);
    const expected=Buffer.byteLength(code);
    assert.equal(state.latestReports.game.usage.sourceBytes,expected>limit?undefined:expected);
    assert.equal(state.bundle,applied.bundle);assert.equal(state.revision,applied.revision);
    assert.deepEqual(state.frame,old.frame);assert.equal(state.mounts,1);assert.ok(state.sameBody&&state.sameCallbacks);
  }
  await retained(full+'x','publish.read',/game\.mjs.*1048577.*1048576/);
  // Only the post-tick sample includes the large field. The live game stays paused.
  const oversizedFrame=edit(edit(probe,'state.steps++;',`state.steps++;state.sample='x'.repeat(${limit});`),
    'speed:speed(),player:',"sample:state.sample??'',speed:speed(),player:");
  await retained(oversizedFrame,'preflight.sample',/view frame.*bytes.*1048576/i);
  // Keep a large string in the live state that the view references but never returns.
  await page.keyboard.press('z');await page.clock.runFor(16);
  await retained(probe,'preflight.project',/view capture.*bytes.*1048576/i);
  await page.keyboard.press('x');await page.clock.runFor(16);
  const restored=await change(page,{'game.mjs':source},'direct','applied');
  assert.deepEqual(restored.frame,old.frame);assert.equal(restored.mounts,1);
  // Keep the page paused. The final frame is larger than every live frame so far,
  // but smaller than the shadow's initial/sample frames, which must never count.
  const projected=edit(source,'speed:speed(),player:',
    `payload:state.phase==='paused'?'${'海'.repeat(44000)}':'${'a'.repeat(180000)}',speed:speed(),player:`);
  const invalidHud=edit(projected,"id:'hint'","id:state.phase==='paused'?'':'hint'");
  const rejected=await change(page,{'game.mjs':invalidHud},'retained','preflight.paint');
  assert.equal(rejected.latestReports.game.usage.framePeakBytes,restored.latestReports.game.usage.framePeakBytes);
  const larger=await change(page,{'game.mjs':projected},'direct','applied');
  const frameBytes=Buffer.byteLength(JSON.stringify(larger.frame));
  assert.equal(larger.frame.steps,old.frame.steps);assert.equal(larger.frame.phase,'paused');
  assert.ok(frameBytes>128*1024&&frameBytes<180000);
  assert.equal(larger.latestReports.game.usage.framePeakBytes,frameBytes);
  await checkServerUsage(larger.latestReports.game);

  // The gameplay module was read in both batches. One sibling fails to parse,
  // the other cannot be read. Each receipt must describe the offered game's bytes.
  for(const [listeners,stage] of [['{','publish.listeners'],[' '.repeat(65537),'publish.read']]){
    const candidate=source+'\n// 新候选 '+stage;
    const failed=await change(page,{'game.mjs':candidate,'listeners.json':listeners},'retained',stage);
    assert.equal(failed.bundle,larger.bundle);assert.equal(failed.revision,larger.revision);
    assert.equal(failed.latestReports.game.usage.sourceBytes,Buffer.byteLength(candidate));
    assert.equal(failed.latestReports.game.usage.framePeakBytes,frameBytes);
    await checkServerUsage(failed.latestReports.game);
  }
  const smaller=await change(page,{'game.mjs':source,'listeners.json':'[]'},'direct','applied');
  assert.deepEqual(smaller.frame,old.frame);
  assert.equal(smaller.latestReports.game.usage.framePeakBytes,frameBytes);
  console.log(`PASS receipts: paused projection ${frameBytes} bytes, larger previews excluded, source size retained through validation and read failures`);
  console.log(`PASS size upgrade: ${usage.sourceBytes} source bytes, ${usage.captureBytes} capture bytes, ${usage.framePeakBytes} peak frame bytes; three independent rejections retained round ${old.frame.round}, steps ${old.frame.steps}, mounts ${restored.mounts}`);
}
