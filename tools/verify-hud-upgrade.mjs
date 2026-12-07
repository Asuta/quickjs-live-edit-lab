// Exercise HUD publication on the caller's existing paused, nonempty game and server.
import assert from 'node:assert/strict';
import {expect} from 'playwright/test';

export async function verifyHudUpgrade(page,source,publish,advance){
  const inspect=()=>page.evaluate(()=>window.gameLab.inspect());
  const hud=page.locator('#game-hud'),rows=hud.locator('[data-hud-id]');
  const row=id=>hud.locator(`[data-hud-id="${id}"]`);
  const ids=()=>rows.evaluateAll(nodes=>nodes.map(node=>node.dataset.hudId).sort());
  const poll=fn=>expect.poll(fn,{timeout:30000}); // Also works on the Canvas gate's frozen browser clock.
  const old=await inspect();
  assert.equal(old.frame.phase,'paused');assert.ok(old.frame.steps>0);assert.notEqual(old.frame.player.x,100);
  assert.deepEqual(await ids(),['hint','left','right','score']);
  assert.deepEqual(old.frame.hud.find(item=>item.id==='score'),{id:'score',type:'text',label:'分数',value:old.frame.score});
  assert.equal(await row('score').locator('b').textContent(),String(old.frame.score));

  async function release(candidate,kind){
    const previous=(await inspect()).latestReports.game;
    await publish(candidate);
    await poll(async()=>(await inspect()).latestReports.game.bundle).not.toBe(previous.bundle);
    const state=await inspect(),receipt=state.latestReports.game;
    if(kind==='retained')assert.equal(receipt.kind,kind,JSON.stringify(receipt));
    else {
      assert.ok(['direct','migrated'].includes(receipt.kind),JSON.stringify(receipt));
      assert.equal(receipt.stage,'applied');assert.equal(state.bundle,receipt.bundle);
    }
    assert.equal(receipt.session,old.latestReports.game.session);assert.equal(state.frame.round,old.frame.round);
    assert.equal(state.mounts,1);assert.ok(state.sameBody&&state.sameCallbacks);assert.equal(state.fault,null);
    return state;
  }
  const field=/\bhud:\[[^\]]*\],/;
  assert.match(source,field);
  const withHud=expression=>source.replace(field,`hud:${expression},`);
  const omitted=source.replace(field,'');
  // The ready and single-tick shadow samples are valid. Only the captured paused player has a bad max.
  await hud.evaluate(root=>{
    window.observedHud=root;
    window.hudMutations=[];
    window.hudObserver=new MutationObserver(records=>window.hudMutations.push(...records.map(r=>r.type)));
    window.hudObserver.observe(root,{subtree:true,attributes:true,childList:true,characterData:true});
  });
  const invalid=withHud("[{id:'candidate',type:'progress',label:'候选',value:0,max:state.phase==='paused'?0:100}]");
  const failed=await release(invalid,'retained');
  assert.equal(failed.latestReports.game.stage,'preflight.paint',JSON.stringify(failed.latestReports.game));
  for(const key of ['frame','bundle','revision','edition','input'])assert.deepEqual(failed[key],old[key],key);
  assert.ok(await hud.evaluate(root=>root===window.observedHud),'preflight replaced the visible HUD');
  assert.deepEqual(await page.evaluate(()=>{window.hudObserver.disconnect();return window.hudMutations;}),[],'preflight changed the visible HUD');
  assert.deepEqual(await ids(),['hint','left','right','score']);

  const layout=`[{id:'score',type:'text',label:'当前分数',value:state.score},
    {id:'meter',type:'progress',label:'步数',value:state.steps,max:100000},
    {id:'dash',type:'button',label:'冲刺'}]`;
  const control="const action=e.control||bindings()[e.code];";
  const withButton=withHud(layout);
  assert.ok(withButton.includes(control));
  const applied=await release(withButton.replace(control,"const action=e.control==='dash'?'right':e.control||bindings()[e.code];"));
  for(const key of ['steps','score','round','player'])assert.deepEqual(applied.frame[key],old.frame[key],key);
  assert.deepEqual(await ids(),['dash','meter','score']);assert.match(await row('score').textContent(),/当前分数/);
  assert.match(await row('meter').textContent(),/步数/);
  const progress=row('meter').locator('progress');
  assert.deepEqual(await progress.evaluate(el=>[el.value,el.max]),[old.frame.steps,100000]);
  const button=hud.locator('button[data-hold="dash"]');assert.equal(await button.textContent(),'冲刺');
  const box=await button.boundingBox();assert.ok(box);
  await page.keyboard.press('Escape');await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  try{
    assert.ok((await inspect()).frame.pressedControls.includes('right'),'dynamic button must route control=dash');
    if(advance)await advance();
    await poll(()=>progress.evaluate(el=>el.value)).toBeGreaterThan(old.frame.steps);
    await page.mouse.up();assert.ok(!(await inspect()).frame.pressedControls.includes('right'),'pointerup releases the new control');
    await page.mouse.down();assert.ok((await inspect()).frame.pressedControls.includes('right'));
    const removed=await release(omitted);
    assert.ok(!Object.hasOwn(removed.frame,'hud'));assert.deepEqual(await ids(),[]);
    await poll(async()=>(await inspect()).frame.pressedControls).toEqual([]); // Before physical pointerup.
  }finally{await page.mouse.up();}
  await release(source);
  assert.deepEqual(await ids(),['hint','left','right','score']);
  const empty=await release(withHud('[]'));
  assert.deepEqual(empty.frame.hud,[]);assert.deepEqual(await ids(),[]);
  console.log(`PASS ${old.surface.dimension}/${old.surface.backend} HUD: paused round=${old.frame.round}, steps=${old.frame.steps}, identities preserved; rejected projection made zero DOM mutations; text, progress, button release and empty HUD`);
}
