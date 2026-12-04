// Legacy example for a scene-enabled host; this painter knows only one cell, NOT a food list.
export const frameSchema = 'orchard/food@1';
export function draw(frame,surface){
  const k=surface.width/frame.width, out=[['fill','#193d32']];
  for(let i=frame.body.length-1;i>=0;i--){const n=frame.body[i];out.push(['roundRect',i?'#b3d878':'#e4ed9e',n%frame.width*k+1,Math.floor(n/frame.width)*k+1,k-2,k-2,5]);}
  if(frame.food>=0)out.push(['circle','#ed805d',(frame.food%frame.width+.5)*k,(Math.floor(frame.food/frame.width)+.58)*k,k*.3]);
  return out;
}
