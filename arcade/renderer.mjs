// Drawing module, independent of the DOM. Coordinates are logical canvas pixels.
// The schema declaration pairs this painter with a compatible view before either revision is installed.
export const frameSchema = 'orchard/foods@1';
const observations = new Map(); // Keep the preflight probe separate from the running game.
const BANG_TICKS = 8; // Must match game.mjs: the host ticks at its 35ms floor while this counts down.
// Four burst variants live here; the game only picks an index, so styles stay hot-swappable.
function burst(cmds, style, t, cx, cy, k) {
  const ease = 1 - Math.pow(1 - t, 2);
  const kind = Number.isFinite(style) ? Math.floor(style) % 4 : 0;
  const size = (v) => Math.max(.01, v);
  if (kind === 1) {
    // 冰蓝星芒：六道长射线 + 中心闪光
    const color = t < .5 ? '#e2f7ff' : '#7fd4ff';
    for (let s = 0; s < 6; s++) {
      const a = s * Math.PI / 3 + .3, d = k * (.35 + ease * 1.5);
      cmds.push(['line', color, cx + Math.cos(a) * k * .18, cy + Math.sin(a) * k * .18,
                 cx + Math.cos(a) * d, cy + Math.sin(a) * d, size(k * (.10 * (1 - t) + .02))]);
    }
    for (let s = 0; s < 4; s++) {
      const a = s * Math.PI / 2, d = k * (.18 + ease * .55);
      cmds.push(['circle', color, cx + Math.cos(a) * d, cy + Math.sin(a) * d, size(k * (.09 * (1 - t) + .02))]);
    }
    if (t < .5) cmds.push(['circle', '#ffffff', cx, cy, size(k * .26 * (1 - t / .5))]);
  } else if (kind === 2) {
    // 金色碎片：方形碎片四散
    const color = t < .5 ? '#ffe9a8' : '#e58f3c';
    for (let s = 0; s < 12; s++) {
      const a = s * Math.PI / 6 + .15, d = k * (.25 + ease * 1.1), side = size(k * (.12 * (1 - t) + .02));
      cmds.push(['rect', color, cx + Math.cos(a) * d, cy + Math.sin(a) * d, side, side]);
    }
    if (t < .45) cmds.push(['circle', '#fff4d1', cx, cy, size(k * .22 * (1 - t / .45))]);
  } else if (kind === 3) {
    // 紫罗兰冲击波：一圈细点 + 四向白光
    const color = t < .45 ? '#f2b6ff' : '#c46bff';
    const ring = k * (.25 + ease * 1.6);
    for (let s = 0; s < 20; s++) {
      const a = s * Math.PI / 10;
      cmds.push(['circle', color, cx + Math.cos(a) * ring, cy + Math.sin(a) * ring, size(k * (.05 * (1 - t) + .015))]);
    }
    for (let s = 0; s < 4; s++) {
      const a = s * Math.PI / 2 + Math.PI / 4, d = k * (.2 + ease * .9);
      cmds.push(['line', '#ffffff', cx, cy, cx + Math.cos(a) * d, cy + Math.sin(a) * d, size(k * .06 * (1 - t))]);
    }
  } else {
    // 默认橙色火环：一圈火星 + 八道射线 + 瞬亮核心
    const color = t < .34 ? '#fff2c2' : t < .67 ? '#ffd166' : '#ff9f45';
    const ring = k * (.30 + ease * 1.35);
    for (let s = 0; s < 10; s++) {
      const a = s * Math.PI / 5 + t * .9;
      cmds.push(['circle', color, cx + Math.cos(a) * ring, cy + Math.sin(a) * ring, size(k * (.11 * (1 - t) + .03))]);
    }
    for (let s = 0; s < 8; s++) {
      const a = s * Math.PI / 4 + .18, d = k * (.30 + ease);
      cmds.push(['line', color, cx + Math.cos(a) * d * .55, cy + Math.sin(a) * d * .55,
                 cx + Math.cos(a) * d, cy + Math.sin(a) * d, size(k * (.085 * (1 - t * .7)))]);
    }
    if (t < .6) cmds.push(['circle', '#fff6d8', cx, cy, size(k * .34 * (1 - t / .6))]);
  }
}

export function draw(frame, surface) {
  const prior=observations.get(frame.label);
  const sameRound=prior?.round===frame.round;
  const justAte=sameRound&&frame.eaten>prior.eaten;
  const bump=frame.phase==='playing'&&(justAte||(sameRound&&prior.step===frame.steps&&prior.bump));
  observations.set(frame.label,{round:frame.round,step:frame.steps,eaten:frame.eaten,bump});
  const {width, height, body, direction, foods} = frame, k = surface.width / width;
  const tints = [['#e4ed9e','#b3d878','#9cc66e'],['#9adcf0','#6cc6e6','#55a9cc'],['#f5b3d8','#e78cbf','#cf6da4']];
  const tint = tints[(frame.palette ?? 0) % tints.length];
  const cmds = [['fill', '#193d32']];
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    cmds.push(['rect',(x+y)%2?'#214537':'#24483a',x*k+1,y*k+1,k-2,k-2],['rect','#385a46',x*k+k*.48,y*k+k*.48,2,2]);
  }
  for (let i=body.length-1;i>=0;i--) {
    const x=body[i]%width*k,y=Math.floor(body[i]/width)*k;
    cmds.push(['roundRect',i===0?tint[0]:i%2?tint[1]:tint[2],x+1.5,y+1.5,k-3,k-3,i?5:8]);
    if(!i){const dx=[0,1,0,-1][direction],dy=[-1,0,1,0][direction];for(const s of [-1,1])cmds.push(['circle','#1d3d30',x+k*(.5+dx*.22-dy*s*.19),y+k*(.5+dy*.22+dx*s*.19),k*.077]);}
  }
  for (const cell of foods) {
    const x=cell%width*k,y=Math.floor(cell/width)*k;
    cmds.push(['ellipse','#ed805d',x+k*.39,y+k*.58,k*.24,k*.28,-.25],['ellipse','#ed805d',x+k*.61,y+k*.58,k*.24,k*.28,.25],['ellipse','#bcdb83',x+k*.57,y+k*.22,k*.18,k*.07,-.6]);
  }
  for (const {cell,dir,life} of frame.shots ?? []) {
    const dx=[0,1,0,-1][dir],dy=[-1,0,1,0][dir];
    const age=Math.max(0,Math.min(1,(typeof life==='number'?life:9)/9));
    const x=(cell%width+.5+dx*.32)*k,y=(Math.floor(cell/width)+.5+dy*.32)*k;
    cmds.push(['ellipse','#ffb84f',x-dx*k*.14,y-dy*k*.14,k*(.12+.11*age),k*(.05+.04*age),dy?Math.PI/2:0],['circle','#fff3ba',x,y,k*(.05+.055*age)]);
  }
  const bang=frame.bang??0;
  if (bang>0) {
    const t=Math.min(1,Math.max(0,1-bang/BANG_TICKS));
    const cell=Number.isFinite(frame.bangAt)&&frame.bangAt>=0?frame.bangAt:body[0];
    burst(cmds,frame.bangStyle??0,t,(cell%width+.5)*k,(Math.floor(cell/width)+.5)*k,k);
  }
  if (surface.shake) {
    if (justAte) cmds.push(['shake', 5, 110]);
  } else if (bump) {
    // An already open protocol-1 host only draws on game ticks: bump once, then snap back on the next tick.
    for (const cmd of cmds) {
      switch (cmd[0]) {
        case 'rect': case 'roundRect': case 'circle': case 'ellipse': cmd[2] -= 4; cmd[3] += 2; break;
      }
    }
  }
  return cmds;
}
