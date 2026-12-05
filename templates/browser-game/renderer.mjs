export const frameSchema='starter/scene@1';
export function draw(frame,surface){
  const {x,y}=frame.player;
  return [['fill','#102539'],['rect','#294555',0,surface.height/2+13,surface.width,1],
    ['roundRect','#71e4d6',x-12,y-12,24,24,4]];
}
