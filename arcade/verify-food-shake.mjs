import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function verifyFoodShake(browser,url){
  const canvasSource=await readFile(new URL('canvas.mjs',import.meta.url),'utf8');
  async function check(mode){
    const page=await browser.newPage({reducedMotion:mode==='reduced'?'reduce':'no-preference'});
    try{
      await page.addInitScript(()=>{
        window.shakes=[];
        const animate=Element.prototype.animate;
        Element.prototype.animate=function(keyframes,options){
          if(this.id==='board')window.shakes.push({keyframes,duration:options.duration});
          return animate.call(this,keyframes,options);
        };
      });
      if(mode==='legacy'){
        const legacy=canvasSource.replace('protocol:1,shake:canShake','protocol:1')
          .replace('stagedShake=null;\n   let shake=null;',"stagedShake=null;\n   if(list.some(command=>command[0]==='shake'))throw Error('unsupported');\n   let shake=null;");
        assert.notEqual(legacy,canvasSource);
        await page.route(url+'canvas.mjs',r=>r.fulfill({contentType:'text/javascript',body:legacy}));
      }
      await page.goto(url);await page.waitForFunction(()=>!!window.orchard);
      await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
      const snapshot=()=>page.evaluate(()=>({frame:orchard.inspect().frame,shakes:window.shakes,pixel:[...document.getElementById('board').getContext('2d').getImageData(3,1,1,1).data]}));
      let got=await snapshot();assert.equal(got.shakes.length,0);const basePixel=got.pixel;
      await page.locator('#board').focus();await page.keyboard.press('ArrowRight');await page.clock.runFor(got.frame.speed);
      got=await snapshot();assert.equal(got.frame.eaten,0);assert.equal(got.shakes.length,0);assert.deepEqual(got.pixel,basePixel);
      await page.clock.runFor(got.frame.speed);got=await snapshot();assert.equal(got.frame.eaten,1);
      const expected=mode==='modern'?1:0;assert.equal(got.shakes.length,expected);
      if(mode==='legacy')assert.notDeepEqual(got.pixel,basePixel);else assert.deepEqual(got.pixel,basePixel);
      if(mode==='modern'){assert.equal(got.shakes[0].duration,110);assert.equal(got.shakes[0].keyframes.at(-1).transform,'none');}
      const head=got.frame.body[0],width=got.frame.width;
      const next=[[head-width,'ArrowUp'],[head+width,'ArrowDown'],[head+1,'ArrowRight']].find(([cell])=>!got.frame.foods.includes(cell));
      if(next)await page.keyboard.press(next[1]);
      else{await page.keyboard.press('p');await page.keyboard.press('ArrowUp');} // All three fruits surround the old head; the old tail has room.
      const queued=await snapshot();assert.equal(queued.shakes.length,expected,'queued input must not replay the shake');
      await page.clock.runFor(queued.frame.speed);got=await snapshot();assert.equal(got.frame.eaten,1);assert.equal(got.shakes.length,expected);assert.deepEqual(got.pixel,basePixel);
      return expected;
    }finally{await page.close()}
  }
  return {normal:await check('modern'),reducedMotion:await check('reduced'),legacy:await check('legacy')};
}
