export const frameSchema='starter/scene@1';

// Gameplay keeps its 640×360 coordinates. Only the painter maps them into world units.
export function draw(frame,surface){
  const x=(frame.player.x-surface.width/2)/50, y=(surface.height/2-frame.player.y)/50;
  const flat=surface.dimension==='2d';
  const frameOps=[['fill','#102539']];
  if(flat){
    // Orthographic: eye, target, visible vertical span (world units).
    frameOps.push(['camera',[0,0,10],[0,0,0],surface.height/50],
      ['mesh','track','plane','#436477',[0,-0.28,0],[0,0,0],[surface.width/50,0.04,1]]);
  }else{
    // Perspective: eye, target, vertical field of view (degrees).
    frameOps.push(['camera',[2,5,11],[0,0,0],40],
      ['mesh','track','box','#294555',[0,-0.45,0],[0,0,0],[12.8,0.2,2.4]],
      ['mesh','rail','box','#62919e',[0,-0.33,-1.08],[0,0,0],[12.6,0.04,0.08]]);
    for(let i=-3;i<=3;i++){
      frameOps.push(['mesh','tick'+i,'box','#62919e',[2*i,-0.33,0.95],[0,0,0],[0.07,0.04,0.24]]);
    }
  }
  const size=flat?0.48:0.7;
  frameOps.push(['mesh','player','box','#71e4d6',[x,y,0],[0,0,0],[size,size,size]]);
  if(!flat)frameOps.push(['mesh','visor','box','#1b5663',[x,y+0.05,0.35],[0,0,0],[0.44,0.12,0.02]]);
  return frameOps;
}
