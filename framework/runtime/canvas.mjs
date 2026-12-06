// Stable browser boundary: validate bounded drawing commands without depending on a game's schema.
const shapes={fill:0,rect:4,roundRect:5,circle:3,ellipse:5,line:5};
export function createSurface(canvas){
 const visible=canvas.getContext('2d');const scratch=document.createElement('canvas');scratch.width=canvas.width;scratch.height=canvas.height;const ctx=scratch.getContext('2d');
 const canShake=typeof canvas.animate==='function';
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 const surface=Object.freeze({width:canvas.width,height:canvas.height,protocol:1,backend:'canvas2d',dimension:'2d',shake:canShake});
 let stagedShake=null,motion=null;
 function stage(list){
   stagedShake=null;
   let shake=null;
   if(!Array.isArray(list)||list.length===0||list.length>4096||list[0]?.[0]!=='fill')throw Error('绘制帧必须以 fill 开头并在 4096 条以内');
   for(const item of list){if(Array.isArray(item)&&item[0]==='shake'){
       const [,pixels,ms]=item;
       if(!canShake||shake||item.length!==3||!Number.isFinite(pixels)||pixels<1||pixels>12||!Number.isFinite(ms)||ms<40||ms>240)throw Error('震动指令超限或不受此画布支持');
       shake={pixels,ms};continue;
     }
     if(!Array.isArray(item)||!Object.hasOwn(shapes,item[0])||item.length!==2+shapes[item[0]])throw Error('未知或参数错误的画图指令：'+String(item?.[0]));const [op,color,...v]=item;if(typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color)||v.some(n=>typeof n!=='number'||!Number.isFinite(n)||Math.abs(n)>16384))throw Error('画图颜色或坐标不合法');
     if((op==='rect'||op==='roundRect')&&(v[2]<0||v[3]<0)||(op==='roundRect'&&v[4]<0)||(op==='circle'&&v[2]<0)||(op==='ellipse'&&(v[2]<0||v[3]<0))||(op==='line'&&v[4]<=0))throw Error('画图尺寸不合法');
   }
   for(const [op,color,...v] of list){ctx.fillStyle=color;
     switch(op){case 'fill':ctx.fillRect(0,0,surface.width,surface.height);break;case 'rect':ctx.fillRect(...v);break;case 'roundRect':ctx.beginPath();ctx.roundRect(...v);ctx.fill();break;case 'circle':ctx.beginPath();ctx.arc(...v,0,Math.PI*2);ctx.fill();break;case 'ellipse':ctx.beginPath();ctx.ellipse(...v,0,Math.PI*2);ctx.fill();break;case 'line':ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=v[4];ctx.moveTo(v[0],v[1]);ctx.lineTo(v[2],v[3]);ctx.stroke();break;}
   }
   stagedShake=shake;
 }
 function present(){
   visible.drawImage(scratch,0,0);
   const shake=stagedShake;stagedShake=null;
   if(!shake||reducedMotion.matches)return;
   motion?.cancel();
   const {pixels:p,ms}=shake;
   motion=canvas.animate([
     {transform:'none'}, {transform:`translate(${-p}px, ${p/2}px)`},
     {transform:`translate(${p*.7}px, ${-p*.35}px)`}, {transform:`translate(${-p*.35}px, ${p*.2}px)`},
     {transform:'none'},
   ],{duration:ms});
   const running=motion;running.onfinish=()=>{if(motion===running)motion=null};
 }
 return {surface,stage,present};
}
