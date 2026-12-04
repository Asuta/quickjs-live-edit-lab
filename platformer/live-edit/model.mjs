// Browser-side planner. No live VM references: inputs and outputs are detached plain data.
// A new type is a bounded round-local definition, not code injected into the game VM.
const limits={objects:56, types:8, shapes:8, ops:24, edits:2048};
const builtins=['player','foe','coin','chest'];
const clone=structuredClone;
function need(test,msg){if(!test)throw Error(msg);}
function record(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function fields(v,names){need(record(v)&&Object.keys(v).every(k=>names.includes(k)),`对象格式或字段错误（允许 ${names.join(', ')}）`);}
function num(v,min,max,name){need(Number.isFinite(v)&&v>=min&&v<=max,`${name} 超出 ${min}..${max}`);return v;}
function typeName(v){need(typeof v==='string'&&/^local:[a-z][a-z0-9-]{0,23}$/.test(v),'临时类型名须为 local:小写名');}
function validateType(t){
  fields(t,['name','w','h','shapes','trigger','actions']);typeName(t.name);
  num(t.w,4,96,'宽');num(t.h,4,96,'高');
  need(Array.isArray(t.shapes)&&t.shapes.length>0&&t.shapes.length<=limits.shapes,'每类须有 1–8 个图元');
  for(const g of t.shapes){fields(g,['shape','x','y','w','h','color']);need(['rect','ellipse'].includes(g.shape),'未知图元');
    num(g.x,0,t.w,'图元 x');num(g.y,0,t.h,'图元 y');num(g.w,.1,t.w-g.x,'图元宽');num(g.h,.1,t.h-g.y,'图元高');
    need(typeof g.color==='string'&&/^#[\da-f]{6}$/i.test(g.color),'颜色须为 #RRGGBB');}
  need(['none','land','touch'].includes(t.trigger),'未知触发方式');
  need(Array.isArray(t.actions)&&t.actions.length<=3&&(t.trigger==='none'?t.actions.length===0:t.actions.length>0),'行为列表与触发方式不匹配');
  const seen=new Set();for(const a of t.actions){need(record(a)&&!seen.has(a.op),'重复或非法行为');seen.add(a.op);
    if(a.op==='bounce'){fields(a,['op','speed']);need(t.trigger==='land','弹跳须从上方触发');num(a.speed,2,22,'弹力');}
    else if(a.op==='score'){fields(a,['op','points']);need(Number.isInteger(a.points),'分值须为整数');num(a.points,0,500,'分值');}
    else if(a.op==='consume')fields(a,['op']);else throw Error('未登记的临时类型行为');}
}
function foeRow(f,i,level){const route=level.patrols[i];return {id:f.id??`foe-${i+1}`,type:'foe',x:f.x,y:f.y,alive:f.alive,dir:f.dir,minX:f.minX??route[2],maxX:f.maxX??route[3]};}
export function describeFrame(f){
  const objects=[{id:'player',type:'player',x:f.player.x,y:f.player.y,vx:f.player.vx,vy:f.player.vy,face:f.player.face},
    ...f.foes.map((v,i)=>foeRow(v,i,f.level))];
  if(f.chest)objects.push({id:'chest-1',type:'chest',x:f.chest.x,y:f.chest.y});
  if(f.pickups)for(const v of f.pickups)objects.push({id:v.id,type:'coin',x:v.x,y:v.y});
  else for(let i=0;i<f.level.coins.length;i++)if(!(f.mask&(1<<i))){const [x,y]=f.level.coins[i];objects.push({id:`coin-${i+1}`,type:'coin',x,y});}
  for(const v of f.items??[])objects.push({id:v.id,type:v.type,x:v.x,y:v.y});
  const camera=Math.round(Math.max(0,Math.min(f.level.width-960,f.player.x-960*.31)));
  return {schema:'scene-edit/1',round:f.round,phase:f.phase,steps:f.steps,score:f.score,coins:f.coins,
    serial:f.editor?.serial??0,viewport:{x:camera,y:0,w:960,h:480},objects,types:clone(f.types??[])};
}
export function prepare(f,ops){
  need(!['lost','won'].includes(f.phase),'本局已结束');need(f.editor?.version===1,'此玩法未接入现场编辑');
  need(Array.isArray(ops)&&ops.length>0&&ops.length<=limits.ops,'每批需要 1–24 项操作');
  const initial=describeFrame(f), draft=clone(initial), rows=new Map(draft.objects.map(v=>[v.id,v]));
  const types=new Map(draft.types.map(v=>[v.name,v])), touched=new Set(), touchedTypes=new Set();
  const checkRow=r=>{
    const size=r.type==='player'?[f.player.w,f.player.h]:r.type==='foe'?[26,24]:r.type==='chest'?[34,24]:r.type==='coin'?[0,0]:[types.get(r.type).w,types.get(r.type).h];
    num(r.x,0,f.level.width-size[0],'x');num(r.y,0,480-size[1],'y');
    if(r.type==='player'){num(r.vx,-24,24,'vx');num(r.vy,-24,24,'vy');need([-1,1].includes(r.face),'朝向须为 ±1');}
    if(r.type==='foe'){need(typeof r.alive==='boolean'&&[-1,1].includes(r.dir),'栗怪的 alive 或 dir 无效');
      num(r.minX,0,f.level.width-26,'minX');num(r.maxX,r.minX,f.level.width-26,'maxX');need(r.x>=r.minX&&r.x<=r.maxX,'栗怪位置须在自己的巡逻范围内');}
  };
  for(const op of ops){
    need(record(op),'操作必须是对象');
    if(op.op==='define'){fields(op,['op','type']);validateType(op.type);need(!types.has(op.type.name),'类型已存在');
      types.set(op.type.name,clone(op.type));touchedTypes.add(op.type.name);}
    else if(op.op==='undefine'){fields(op,['op','name']);typeName(op.name);need(types.has(op.name),'类型不存在');
      need(![...rows.values()].some(v=>v.type===op.name),'类型仍有实例');types.delete(op.name);touchedTypes.add(op.name);}
    else if(op.op==='add'){
      fields(op,['op','type','fields']);const type=op.type;need(type!=='player'&&(builtins.includes(type)||types.has(type)),'不能新增此类型');
      const data=op.fields;fields(data,type==='foe'?['x','y','dir','alive','minX','maxX']:['x','y']);
      const id=`tmp-${++draft.serial}`,r={id,type,...(type==='foe'?{dir:1,alive:true,minX:Math.max(0,data.x-56),maxX:Math.min(f.level.width-26,data.x+56)}:{}),...data};
      checkRow(r);rows.set(id,r);touched.add(id);
    }else if(op.op==='set'||op.op==='remove'){
      fields(op,op.op==='set'?['op','id','expect','fields']:['op','id','expect']);
      const row=rows.get(op.id);need(row,`对象不存在：${op.id}`);
      if(Object.hasOwn(op,'expect')){fields(op.expect,Object.keys(row));for(const [k,v] of Object.entries(op.expect))need(row[k]===v,`前提不符：${row.id}.${k}`);}
      if(op.op==='remove'){need(row.type!=='player','不能删除本局的玩家');rows.delete(row.id);}
      else{fields(op.fields,Object.keys(row).filter(k=>k!=='id'&&k!=='type'));need(Object.keys(op.fields).length,'未指定字段');Object.assign(row,op.fields);checkRow(row);}
      touched.add(row.id);
    }else throw Error(`未知操作 ${op.op}`);
    need(rows.size<=limits.objects&&types.size<=limits.types,'超出本局对象或临时类型上限');
  }
  const all=[...rows.values()],old=new Map(initial.objects.map(r=>[r.id,r]));
  const changes=[...touched].map(id=>({id,before:old.get(id)??null,after:rows.get(id)??null}));
  const typeChanges=[...touchedTypes].map(name=>({name,before:initial.types.find(t=>t.name===name)??null,after:types.get(name)??null}));
  const changed=(type)=>changes.some(c=>(c.after??c.before)?.type===type);
  const write={round:f.round,epoch:f.editor.epoch,serial:draft.serial};
  if(changed('player'))write.player=rows.get('player');
  if(changed('foe'))write.foes=all.filter(v=>v.type==='foe');
  if(touched.has('chest-1')){const v=rows.get('chest-1');write.chest=v?{x:v.x,y:v.y,w:34,h:24}:null;}
  if(changed('coin'))write.pickups=all.filter(v=>v.type==='coin');
  if(changes.some(c=>{const r=c.before??c.after;return r&&!['player','foe','coin'].includes(r.type)&&r.id!=='chest-1';})){
    write.items=all.filter(v=>!['player','foe','coin'].includes(v.type)&&v.id!=='chest-1').map(v=>({...v,
      inside:f.items?.some(old=>old.id===v.id&&old.x===v.x&&old.y===v.y&&old.inside)??false}));}
  if(typeChanges.length)write.types=[...types.values()];
  const projected={...f,...write,player:{...f.player,...(write.player??{})}};
  return {write,projected,changes,typeChanges};
}

export function confirm(f,plan){
  const scene=describeFrame(f),map=new Map(scene.objects.map(r=>[r.id,r]));
  const changes=plan.changes.map(c=>({...c,after:map.get(c.id)??null}));
  const typeChanges=plan.typeChanges.map(c=>({...c,after:scene.types.find(t=>t.name===c.name)??null}));
  // Unordered JSON object keys; numeric and boolean state stays typed.
  const same=(a,b)=>a===b||a&&b&&typeof a==='object'&&typeof b==='object'&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
  need(f.round===plan.write.round&&f.editor.epoch===plan.write.epoch+1&&scene.serial===plan.write.serial&&
    changes.every((c,i)=>same(c.after,plan.changes[i].after))&&typeChanges.every((c,i)=>same(c.after,plan.typeChanges[i].after)),'VM 提交后读回值与计划不一致');
  return {changes,typeChanges,epoch:f.editor.epoch};
}
