// Protocol 3: migration is a business-data policy, not a fallback for unsupported closure graphs.
export function requireOffer(offer){
  if(offer?.error)throw Error(offer.error);
  if(offer?.protocol!==3||offer.migrationProtocol!==1||typeof offer.migrationSource!=='string'||
     !/^[a-f0-9]{16}$/.test(offer.migrationHash??''))
    throw Error('需要场景协议 3 和显式迁移策略（migrationProtocol: 1）；不能使用旧 offer');
}
export function requireMigrationEngine(vm){
  if(vm.migrationProtocol!==1)throw Error('WASM/JS 未接入原子 statePatch 与目标帧预检（迁移 ABI 1）');
}
const fieldName=k=>typeof k==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(k)&&k!=='prototype'&&!(k in Object.prototype);
export function declaration(frame){
  if(!frame||typeof frame!=='object'||Array.isArray(frame))throw Error('缺少场景帧');
  const version=Object.hasOwn(frame,'dataVersion')?frame.dataVersion:1,fields=frame.migrationFields;
  if(!Number.isSafeInteger(version)||version<1)throw Error('dataVersion 必须为正安全整数');
  if(fields===undefined&&version===1)return {version,fields:[]};
  if(!Array.isArray(fields)||!fields.every(fieldName)||new Set(fields).size!==fields.length)
    throw Error('migrationFields 必须是唯一合法的可写顶层字段名数组');
  return {version,fields};
}
function sameDeclaration(actual,expected){
  const a=declaration(actual);
  if(a.version!==expected.version||a.fields.length!==expected.fields.length||a.fields.some(k=>!expected.fields.includes(k)))
    throw Error('同一玩法的 dataVersion / migrationFields 声明随状态改变');
}
// User code lives entirely in a disposable, interrupt-budgeted QuickJS painter. Its arguments
// arrive by JSON and are frozen recursively there. Validate before stringify (e.g. NaN -> null,
// undefined -> missing), then independently check the allowlist and ABI limits in the host.
const migrationAdapter=`export function draw(scene,target){
  const freeze=o=>{if(o&&typeof o==='object'){for(const k of Object.keys(o))freeze(o[k]);Object.freeze(o);}return o;};
  const proto=Object.prototype, getProto=Object.getPrototypeOf, keys=Reflect.ownKeys,
    desc=Object.getOwnPropertyDescriptor, create=Object.create, setProto=Object.setPrototypeOf,
    finite=Number.isFinite, has=Object.hasOwn;
  const patch=migrate(freeze(scene),freeze(target));
  if(!patch||typeof patch!=='object'||(getProto(patch)!==proto&&getProto(patch)!==null))throw Error('必须返回普通顶层 scalar patch 或 {}');
  const out=create(null), names=keys(patch);
  if(names.length>16)throw Error('statePatch 最多 16 项');
  for(let i=0;i<names.length;i++){
    const k=names[i], d=desc(patch,k), v=d.value;
    if(typeof k!=='string'||!d.enumerable||!has(d,'value')||!(v===null||typeof v==='boolean'||typeof v==='string'||finite(v)))
      throw Error('statePatch 只接受可枚举的数据属性和有限 scalar');
    out[k]=v;
  }
  return setProto([out],null);
}`;
function openPlanner(shadow,offer){
  const {migrationSource,migrationPrefix}=offer;
  if(typeof shadow.newMigrationPlanner!=='function')return shadow.newPainter(`${migrationSource}\n${migrationAdapter}`);
  // Prior servers sent only a function slice. Identify those coordinates as slice-relative.
  const original=typeof migrationPrefix==='string',file=original?'migration.mjs':'migration-declaration.mjs';
  const module=original?migrationPrefix+migrationSource:`${migrationSource}\nexport {migrate};`;
  return shadow.newMigrationPlanner(module,file,`import {migrate} from './${file}';\n${migrationAdapter}`);
}
export function planMigration(shadow,offer,active,before,targetFrame){
  const from=declaration(before).version,to=declaration(targetFrame),ran=to.version>from;
  const migration={from,to:to.version,ran,fields:[],hash:offer.migrationHash};
  if(to.version<from)throw Error(`不能降级业务数据版本 ${from} → ${to.version}`);
  let statePatch={};
  if(ran){
    const planner=openPlanner(shadow,offer);
    try{
      const result=planner.draw({...before,hash:active.hash,dataVersion:from},
        {...targetFrame,hash:offer.hash,dataVersion:to.version});
      if(!Array.isArray(result)||result.length!==1)throw Error('迁移策略返回了无效 plan');
      [statePatch]=result;
      if(!statePatch||typeof statePatch!=='object'||Array.isArray(statePatch))throw Error('statePatch 不是对象');
      const fields=Object.keys(statePatch);
      if(fields.length>16)throw Error('statePatch 最多 16 项');
      for(const k of fields){
        if(!fieldName(k)||!to.fields.includes(k))throw Error(`目标未声明可迁移字段 ${k}`);
        const v=statePatch[k];
        if(v!==null&&typeof v!=='boolean'&&!Number.isFinite(v)&&!(typeof v==='string'&&new TextEncoder().encode(v).length<=1024))
          throw Error(`字段 ${k} 不符合 scalar/长度限制`);
      }
      migration.fields=fields;
    }finally{planner.close();}
  }
  return {rows:[{points:null,shield:null,statePatch}],migration};
}

// Browser modules validate GPU submissions asynchronously. Their caller holds the lane from
// capture through commit. Command painters still stage and commit in one synchronous turn.
export async function applyRelease({offer,active,vm,lane,engine,owned,painter,catalog,isCurrent,
  activeDeclaration,prepareDisplay,stageFrame,install,present,report,freeze}){
  if(!isCurrent()||offer.bundle===active.bundle)return;
  let stage='offer',shadow,trial,tx,prepared=false,installed=false,before,next,migration,captureBytes,projectedBytes,kind='direct';
  try{
    stage=offer.stage??'offer';requireOffer(offer);
    stage='compatibility';if(offer.shape!==active.shape)throw Error('开局初始化结构不兼容；scalar 迁移不支持替换 startGame 初始化图');
    const gameChanged=offer.hash!==active.hash,paintChanged=offer.paintHash!==active.paintHash;
    let probe,targetFrame,targetDecl;
    if(gameChanged){
      stage='shadow.open';shadow=await engine(offer.source,{shadow:true});if(!isCurrent())return;
      if(shadow.shadowBudgeted!==true)throw Error('影子引擎缺少候选执行预算');
      probe=shadow.open('probe');targetFrame=shadow.frame(probe);targetDecl=declaration(targetFrame);
    }
    if(prepareDisplay){
      stage='preflight.renderer';await prepareDisplay();if(!isCurrent())return;
    }
    stage='capture';before=vm.frame(lane);sameDeclaration(before,activeDeclaration);
    const rev=vm.revision();next=before;
    stage='listeners.prepare';tx=owned.prepare(offer.bindings);
    let detail=paintChanged?'画法已更新':offer.migrationHash!==active.migrationHash?'策略已发布，同数据版本不重跑':'订阅/玩法已更新';
    if(gameChanged){
      stage='migration.plan';const plan=planMigration(shadow,offer,active,before,targetFrame);migration=plan.migration;
      stage='candidate';let target=catalog.get(offer.hash);
      if(target===undefined){target=vm.candidate(offer.source);catalog.set(offer.hash,target);}
      kind=migration.ran||!vm.compatible(target)?'migrated':'direct';
      stage='preflight.prepare';detail=vm.prepare(rev,target,plan.rows);prepared=true;
      if(migration.ran)detail=`数据 v${migration.from} → v${migration.to}，${migration.fields.length} 项写入；${detail}`;
    }else if(paintChanged)kind='paint';
    if(gameChanged||paintChanged){stage='preflight.renderer';trial=vm.newPainter(offer.paintSource);}
    if(gameChanged){
      stage='preflight.sample';const initialDraw=stageFrame(trial,offer,targetFrame,false);
      if(initialDraw){await initialDraw;if(!isCurrent())return;}
      shadow.key(probe,'toggle');shadow.tick(probe);const sample=shadow.frame(probe);
      sameDeclaration(sample,targetDecl);const sampleDraw=stageFrame(trial,offer,sample,false);
      if(sampleDraw){await sampleDraw;if(!isCurrent())return;}
      stage='preflight.project';
      const captured=vm.preparedViewData(lane);
      captureBytes=captured.byteLength;
      next=shadow.projectView(probe,captured,size=>{projectedBytes=size;});
      sameDeclaration(next,targetDecl);
    }
    stage='preflight.paint';const projectedDraw=stageFrame(trial??painter,offer,next,true);
    if(projectedDraw){await projectedDraw;if(!isCurrent())return;}
    stage='commit.native';if(prepared){vm.commit(rev);prepared=false;}
    // From this point on there is no rollback: even a listener/presentation failure must not say retained.
    installed=true;stage='commit.install';install(offer,trial,targetDecl??activeDeclaration);trial=null;
    stage='commit.listeners';tx.commit();stage='present';present(next,projectedBytes);
    report({kind,stage:'applied',detail,before,after:next,listenerDelta:tx.delta,migration,captureBytes});
  }catch(e){
    if(!isCurrent()&&!installed)return;
    if(prepared){vm.abort();prepared=false;}
    if(installed)freeze(e,`publish.${stage}`);
    report({kind:installed?'installed-error':'retained',stage,detail:String(e?.message??e),before,
      after:installed?next:before,listenerDelta:installed?tx?.delta:null,migration,captureBytes});
  }finally{
    if(prepared)vm.abort();
    if(!installed)tx?.abort();
    trial?.close();shadow?.close();
  }
}
