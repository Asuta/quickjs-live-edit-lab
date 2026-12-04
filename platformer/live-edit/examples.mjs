// Recipes select objects from the target's detached snapshot, not cached server telemetry.
export const examples={
  revive:{plan:`function plan(scene){
  const left=scene.viewport.x, right=left+scene.viewport.w;
  const dead=scene.objects.filter(v=>v.type==='foe'&&!v.alive&&v.x+26>left&&v.x<right);
  if(dead.length!==1) throw Error('视野内没有唯一的尸体，请明确对象 ID');
  return [{op:'set',id:dead[0].id,expect:{alive:false},fields:{alive:true}}];
}`},
  chest:{plan:`function plan(scene){
  const p=scene.objects.find(v=>v.id==='player');
  return [{op:'add',type:'chest',fields:{x:Math.max(0,Math.min(2846,p.x-5)),y:Math.max(0,p.y-64)}}];
}`},
  spring:{plan:`function plan(scene){
  const p=scene.objects.find(v=>v.id==='player'), name='local:mint-spring';
  const definition={name,w:34,h:14,trigger:'land',actions:[{op:'bounce',speed:17}],shapes:[
    {shape:'rect',x:0,y:0,w:34,h:4,color:'#69e6af'},
    {shape:'rect',x:5,y:4,w:4,h:6,color:'#245b58'},
    {shape:'rect',x:25,y:4,w:4,h:6,color:'#245b58'},
    {shape:'rect',x:2,y:10,w:30,h:4,color:'#277c66'}]};
  return [...(scene.types.some(t=>t.name===name)?[]:[{op:'define',type:definition}]),
    {op:'add',type:name,fields:{x:Math.min(2846,p.x+68),y:Math.max(0,Math.min(466,p.y+18))}}];
}`},
  replace:{plan:`function plan(scene){
  const dead=scene.objects.filter(v=>v.type==='foe'&&!v.alive&&v.x+26>scene.viewport.x&&v.x<scene.viewport.x+scene.viewport.w);
  if(!dead.length)throw Error('视野内没有尸体');
  return dead.flatMap(v=>[{op:'remove',id:v.id,expect:{alive:false}},
    {op:'add',type:'chest',fields:{x:Math.min(2846,v.x),y:v.y}}]);
}`},
  move:{ops:[{op:'set',id:'player',fields:{x:108,y:366,vx:0,vy:0}}]},
};
