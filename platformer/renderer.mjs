// Painter lives in its own QuickJS realm; only bounded Canvas commands leave it.
export const frameSchema = 'platformer/flag-run@1';

const HERO = [
  '...rrrrrr...','..rrrrrrrr..','..rrRRRRRRr.','..bbbssb....',
  '.bsbsssbs...','.bsbbsssbs..','..bbsssss...','...rrrrr....',
  '..rrdrdrr...','.srrdddrss..','.ssddddsss..','...dddDd....',
  '...ddddd....','...ddd.d....','..bbb..bb...','.bbbb..bbb..',
];
const FOE = [
  '....mmmm....','...mmmmmm...','..mMMMMMMm..','.mMMMMMMMMm.',
  '.mMwMMwMMMm.','mMMwmMwmMMMm','mMMwwMwwMMMm','mMMMMMMMMMMm',
  '.mMMMmmMMMm.','..tttttttt..','..bbb..bbb..','.bbbb..bbbb.',
];
const ink={r:'#ec4e3b',R:'#ff7654',b:'#51332e',s:'#ffd094',d:'#2467aa',D:'#f7be4a',
  m:'#724035',M:'#b97448',w:'#fff9dd',t:'#efbe86'};
function sprite(out, art, x, y, facing, px=2) {
  for(let j=0;j<art.length;j++) {
    const line=art[j];
    for(let i=0;i<line.length;){
      const c=line[i];let end=i+1;
      while(end<line.length&&line[end]===c)end++;
      if(ink[c])out.push(['rect',ink[c],x+(facing<0?line.length-end:i)*px,y+j*px,(end-i)*px,px]);
      i=end;
    }
  }
}
function cloud(out, x, y, s) {
  out.push(['roundRect','#c2e9dc',x-4*s,y+13*s,122*s,20*s,10*s],
    ['roundRect','#fff8da',x,y+9*s,116*s,19*s,9*s],
    ['circle','#fff8da',x+34*s,y+11*s,17*s],['circle','#fff8da',x+60*s,y+6*s,22*s],
    ['circle','#fff8da',x+86*s,y+12*s,14*s]);
}
export function draw(frame, surface) {
  const {level,player:p,steps,phase,grounded}=frame, {width:w,height:h}=surface;
  const camera=Math.round(Math.max(0,Math.min(level.width-w,p.x-w*.31)));
  const out=[['fill','#9edccd'],['rect','#b1e5d3',0,110,w,118],['rect','#c4ebd4',0,228,w,104],
    ['rect','#d8eed0',0,332,w,h-332]];
  out.push(['circle','#fde3a1',w-158-camera*.04,100,54],['circle','#ffedbc',w-158-camera*.04,100,43]);
  for(let i=-1;i<=6;i++)cloud(out,i*259+48-camera*.25,63+(i+3)%3*36,.70+(i+3)%3*.16);
  for(let i=-1;i<=8;i++){
    const x=i*234-camera*.36, y=400+(i+3)%3*12;
    out.push(['ellipse','#a5d4b2',x,y,136,130+(i+3)%3*25,0]);
  }
  for(let i=-1;i<=9;i++){
    const x=i*177+38-camera*.58;
    out.push(['ellipse','#81bc9d',x,447,104,113+(i+3)%3*17,0],
      ['ellipse','#93c8a3',x-14,438,65,90+(i+3)%3*17,0]);
  }
  for(const [x,span] of level.ground){
    const a=x-camera, b=a+span, y=level.floor;
    if(a>w||b<0)continue;
    out.push(['rect','#784936',a,y,span,h-y],['rect','#a56242',a,y+11,span,59],
      ['rect','#3e835c',a,y,span,13],['rect','#81ba62',a,y,span,6]);
    for(let i=Math.max(0,Math.floor(-a/24));i*24<span&&a+i*24<w+24;i++){
      const tx=a+i*24, tile=Math.min(24,span-i*24);
      out.push(['rect',i%3===0?'#c28253':'#b4734a',tx+2,y+17,Math.max(0,tile-4),12]);
      if(tile>=12)out.push(['rect','#93543a',tx+5,y+38+i%3*9,6,4],['rect','#c28253',tx+12,y+63-i%2*8,5,3]);
    }
    for(let i=0;i*112+47<span;i++){
      const x=a+43+i*112;if(x< -36||x>w+36)continue;
      out.push(['ellipse','#40816a',x,y-4,21,7,0],['ellipse','#539773',x,y-9,13,9,0],
        ['ellipse','#71ad7a',x-6,y-12,5,3,0]);
    }
  }
  const broken=frame.broken??{};
  for(const [x,y,span] of level.bricks){
    const a=x-camera;if(a>w||a+span<0)continue;
    for(let i=0;i<span;i+=24){
      if(broken[x+i])continue; // Knocked-out tiles leave a real hole in the bridge.
      const wide=Math.min(24,span-i);
      out.push(['rect','#773d37',a+i,y,wide,24],['rect','#c36e48',a+i+1,y+1,wide-2,20],
        ['rect','#eda16b',a+i+1,y+1,wide-2,3],['rect','#a95640',a+i+1,y+12,wide-2,3]);
      if(wide>10)out.push(['rect','#de8556',a+i+4,y+6,wide-8,4]);
    }
  }
  const flagX=level.finish-camera, base=level.floor;
  if(flagX>-185&&flagX<w+22){
    const house=flagX+67;
    out.push(['rect','#b86144',house,base-89,98,89],['rect','#f6c48b',house+7,base-78,84,78],
      ['rect','#8e483f',house-6,base-92,110,13],['rect','#d77651',house+4,base-109,90,17],
      ['rect','#e58a5b',house+16,base-121,66,12],['roundRect','#784437',house+35,base-48,27,48,8],
      ['rect','#8e483f',house+12,base-60,16,19],['rect','#8e483f',house+70,base-60,16,19],
      ['rect','#f9d18c',house+16,base-56,8,11],['rect','#f9d18c',house+74,base-56,8,11],
      ['rect','#fff0bc',flagX-2,base-175,5,175],['circle','#ffe18b',flagX,base-177,8]);
    const flagY=phase==='won'?base-55:base-168;
    out.push(['rect','#e74f42',flagX+3,flagY,52,28],['rect','#ff7657',flagX+3,flagY,52,5],
      ['rect','#e74f42',flagX+55,flagY+5,8,18],['rect','#fff3c7',flagX+19,flagY+10,14,8]);
  }
  const chests=frame.chest?[frame.chest]:[];
  for(const item of frame.items??[]){
    if(item.type==='chest'){chests.push({...item,w:34,h:24});continue;}
    const def=frame.types.find(t=>t.name===item.type),x=Math.round(item.x-camera),y=Math.round(item.y);
    if(!def||x>w||x+def.w<0)continue;
    for(const g of def.shapes){if(g.shape==='rect')out.push(['rect',g.color,x+g.x,y+g.y,g.w,g.h]);
      else out.push(['ellipse',g.color,x+g.x+g.w/2,y+g.y+g.h/2,g.w/2,g.h/2,0]);}
  }
  for(const chest of chests){
    if(chest.x-camera+chest.w<0||chest.x-camera>w)continue;
    const x=Math.round(chest.x-camera),y=Math.round(chest.y),cw=chest.w,ch=chest.h;
    out.push(['roundRect','#57382d',x,y,cw,ch,4],['rect','#804a31',x+2,y+12,cw-4,ch-14],
      ['roundRect','#ca783d',x+2,y+2,cw-4,11,3],['rect','#f0a95c',x+5,y+3,cw-10,3],
      ['rect','#df9345',x+4,y+12,3,ch-14],['rect','#df9345',x+cw-7,y+12,3,ch-14],
      ['rect','#e4a13e',x+1,y+11,cw-2,3],['rect','#ffe18b',x+cw/2-4,y+9,8,9],
      ['rect','#76462e',x+cw/2-1,y+12,2,4]);
    if(steps%54<15)out.push(['line','#fff5c7',x+cw-9,y-4,x+cw-1,y-4,1.5],
      ['line','#fff5c7',x+cw-5,y-8,x+cw-5,y,1.5]);
  }
  const pickups=frame.pickups;
  // An optional round-local skin affects drawing only. The VM's original coins still own pickup, count and score.
  const coinSkin=frame.types?.find(t=>t.name==='local:coin-skin'&&t.trigger==='none');
  const margin=coinSkin?coinSkin.w:12;
  for(let i=0;i<(pickups??level.coins).length;i++){
    if(!pickups&&(frame.mask&(1<<i)))continue;
    const [wx,y]=pickups?[pickups[i].x,pickups[i].y]:level.coins[i], x=wx-camera;if(x< -margin||x>w+margin)continue;
    const r=4+5*Math.abs(Math.cos(steps*.088+i*.47));
    if(coinSkin){
      const spin=r/9,anchorX=coinSkin.w*.45,anchorY=coinSkin.h*11/24;
      for(const g of coinSkin.shapes){
        const left=x+(g.x-anchorX)*spin,top=y+g.y-anchorY,width=g.w*spin;
        if(g.shape==='ellipse')out.push(['ellipse',g.color,left+width/2,top+g.h/2,width/2,g.h/2,0]);
        else out.push(['rect',g.color,left,top,width,g.h]);
      }
      continue;
    }
    out.push(['ellipse','#af633b',x+1,y+1,r+1,12,0],['ellipse','#f6b840',x,y,r,11,0],
      ['ellipse','#ffe397',x,y,r*.58,8,0],['rect','#fff6c6',x-1,y-6,2,7]);
  }
  // Monsters are 50% bigger: 3px art pixels, 39x36 body, feet still anchored on the old footline.
  for(const foe of frame.foes){
    if(foe.gone)continue;
    const x=Math.round(foe.x-camera), y=Math.round(foe.y), base=y+24, left=x-6, top=base-36;
    if(x< -40||x>w)continue;
    if(foe.alive){sprite(out,FOE,left,top,foe.dir,3);continue;}
    // The same foe stays at its last position; this pose is anchored to its old footline.
    out.push(['rect','#51332e',left+3,base-9,33,9],['rect','#724035',left+4,base-21,31,12],
      ['rect','#955e45',left+8,base-30,23,14],['rect','#b38358',left+11,base-29,17,3]);
    for(const bx of [left+13,left+25])out.push(['line','#fff0c6',bx-2,base-22,bx+2,base-17,2],
      ['line','#fff0c6',bx+2,base-22,bx-2,base-17,2]);
  }
  const px=Math.round(p.x-camera), py=Math.round(p.y);
  if(grounded)out.push(['ellipse','#4f9064',px+12,py+32,12,3,0]);
  const bob=grounded&&Math.abs(p.vx)>1?Math.floor(steps/4)%2:0;
  sprite(out,HERO,px,py-bob,p.face);
  for(const shot of frame.shots??[]){
    const x=Math.round(shot.x-camera),y=Math.round(shot.y),trail=x-shot.dir*12;
    if(x< -18||x>w+18)continue;
    out.push(['line','#df8e45',trail,y,x,y,3],['ellipse','#9e5240',x,y,6,4,0],
      ['ellipse','#ffbd55',x,y,5,3,0],['rect','#fff4bc',x-1,y-1,3,2]);
  }
  for(const eff of frame.effects){
    if(eff.kind==='corpse'){
      const t=1-eff.life/26, x=eff.x-camera, y=eff.y, ease=1-(1-t)*(1-t);
      if(t<.3)out.push(['circle','#f6e6c6',x,y,15*(1-t/.3)],['circle','#caa878',x,y,9.5*(1-t/.3)]);
      for(let i=0;i<16;i++){
        const a=i*Math.PI/8+t*.6, d=5+ease*27;
        const sx=x+Math.cos(a)*d, sy=y+Math.sin(a)*d+20*t*t;
        if(i%4===0)out.push(['rect',i%2?'#724035':'#b97448',Math.round(sx),Math.round(sy),Math.max(.6,8-6*t),Math.max(.5,4.5-3.5*t)]);
        else out.push(['circle',i%2?'#f3e2c2':'#d8b691',sx,sy,Math.max(.4,4.4-3.8*t)]);
      }
      for(let i=0;i<4;i++){
        const a=i*Math.PI/2+.78, d=11+ease*21, tw=Math.max(.6,2.6-2*t);
        out.push(['rect','#fff7dc',Math.round(x+Math.cos(a)*d-tw/2),Math.round(y+Math.sin(a)*d-tw/2),tw,tw]);
      }
      continue;
    }
    if(eff.kind==='brick'){
      const t=1-eff.life/26, x=eff.x-camera, y=eff.y, ease=1-(1-t)*(1-t);
      if(t<.28)out.push(['circle','#ffd99a',x,y,17*(1-t/.28)],['circle','#fff3cd',x,y,10*(1-t/.28)]);
      for(let i=0;i<16;i++){
        const a=i*Math.PI/8+t*.4, d=6+ease*24;
        const sx=x+Math.cos(a)*d, sy=y+Math.sin(a)*d+16*t*t;
        if(i%3===0)out.push(['rect',i%2?'#8d4534':'#c36e48',Math.round(sx),Math.round(sy),Math.max(.6,8-5.5*t),Math.max(.5,5-3.2*t)]);
        else out.push(['circle',i%2?'#f0cf9e':'#d99a67',sx,sy,Math.max(.4,4-3.5*t)]);
      }
      continue;
    }
    if(eff.kind==='chest'){
      const t=1-eff.life/26, x=eff.x-camera, y=eff.y;
      const spread=1-(1-t)*(1-t);
      if(t<.24)out.push(['circle','#ffb54f',x,y,20*(1-t/.24)],['circle','#fff1b4',x,y,12*(1-t/.24)]);
      for(let i=0;i<16;i++){
        const a=i*Math.PI/8, d=9+(i%3+3)*10*spread;
        const sx=x+Math.cos(a)*d,sy=y+Math.sin(a)*d+30*t*t;
        if(i%3===0)out.push(['rect',i%2?'#9c5836':'#bf7a46',Math.round(sx),Math.round(sy),8-5*t,5-3*t]);
        else out.push(['circle',i%2?'#ffd573':'#ee8548',sx,sy,4-3.4*t]);
      }
      continue;
    }
    if(eff.kind==='coin'){
      const t=1-eff.life/21, x=eff.x-camera, y=eff.y, ease=1-(1-t)*(1-t);
      if(t<.3){const f=1-t/.3;out.push(['circle','#fffbe3',x,y,14*f],['circle','#ffe58a',x,y,9.5*f]);}
      // Two golden rings: a fast outer sweep and a slower inner one, both shrinking as they fade.
      for(let i=0;i<18;i++){const a=i*Math.PI/9+t*1.1,d=6+ease*46;
        out.push(['circle',i%3?'#ffd45e':'#fff4b9',x+Math.cos(a)*d,y+Math.sin(a)*d,Math.max(.4,3.2-2.5*t)]);}
      for(let i=0;i<12;i++){const a=i*Math.PI/6-t*.9,d=4+ease*23;
        out.push(['circle',i%2?'#ffefad':'#ffb84e',x+Math.cos(a)*d,y+Math.sin(a)*d,Math.max(.3,2.2-1.9*t)]);}
      // Rotating starburst rays.
      for(let i=0;i<10;i++){const a=i*Math.PI/5+t*.8,d=5+ease*28;
        out.push(['line','#ffec9c',x+Math.cos(a)*5,y+Math.sin(a)*5,x+Math.cos(a)*d,y+Math.sin(a)*d,Math.max(.6,2.3-1.5*t)]);}
      // Twinkling four-point sparkles that drift up and settle back down.
      for(let i=0;i<9;i++){
        const a=i*Math.PI*2/9+.4, d=13+i%3*10, sx=x+Math.cos(a)*d*ease, sy=y+Math.sin(a)*d*ease-16*t+30*t*t;
        const s=Math.max(.7,3.4-2.7*t), wide=s*(i%2?.8:1.15);
        out.push(['rect','#fff7cf',Math.round(sx-1.1),Math.round(sy-wide),2.2,wide*2],
          ['rect','#ffe9a0',Math.round(sx-wide),Math.round(sy-1.1),wide*2,2.2]);
      }
      // A final soft halo that swells as the sparkles die.
      if(t>.35)out.push(['circle','#ffe08a',x,y,Math.max(.5,5+20*(t-.35))]);
      continue;
    }
    const t=1-eff.life/21, x=eff.x-camera, y=eff.y-8*t;
    const colors=eff.kind==='shot'?['#fff4bd','#ee7846']:['#fff0cb','#f5915e'];
    for(let i=0;i<7;i++){
      const ang=i*Math.PI*2/7, d=5+33*t;
      out.push(['rect',colors[i%2],Math.round(x+Math.cos(ang)*d),Math.round(y+Math.sin(ang)*d),4-3*t,4-3*t]);
    }
  }
  return out;
}
