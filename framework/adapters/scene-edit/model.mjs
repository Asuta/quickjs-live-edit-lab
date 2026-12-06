// Detached scene-edit/1 data only. No renderer, VM references, or game layout here.
const limits = Object.freeze({objects:56, types:8, shapes:8, actions:3, ops:24});
const clone = structuredClone;
function need(ok, message) { if (!ok) throw Error(message); }
function record(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function fields(v, names) {
  need(record(v) && Object.keys(v).every(k => names.includes(k)), `无效字段（允许 ${names.join(', ')}）`);
}
function range(v, lo, hi, name) { need(Number.isFinite(v) && v >= lo && v <= hi, `${name} 超出 ${lo}..${hi}`); }
function localName(v) { need(typeof v === 'string' && /^local:[a-z][a-z0-9-]{0,23}$/.test(v), '类型名须为 local:小写名'); }
export function sync(value) { need(!value || typeof value.then !== 'function', '适配器必须同步执行'); return value; }
export const same = (a,b) => a === b || recordOrArray(a) && recordOrArray(b) && Array.isArray(a) === Array.isArray(b) &&
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b,k) && same(a[k],b[k]));
function recordOrArray(v) { return v !== null && typeof v === 'object'; }

/** Builtins declare {fields,add?,remove?,validate(row,scene),defaults?(fields,scene)}.
 * Local types keep the bounded visual grammar; behavior names have NO implementation in the host.
 * validateLocal validates the app's coordinate system/bounds. triggers maps each permitted trigger
 * to its own {actionName: (action,type)=>void} allowlist. Validators throw on rejection. */
export function createSceneModel({builtins = {}, validateLocal, triggers = {}} = {}) {
  const local = {fields:['x','y'], add:true, remove:true, validate:validateLocal};
  function policy(type, types) {
    const p = types.has(type) ? local : Object.hasOwn(builtins,type) ? builtins[type] : null;
    need(p && Array.isArray(p.fields) && p.fields.every(k => typeof k === 'string' && !['id','type','__proto__','constructor','prototype'].includes(k)) &&
      typeof p.validate === 'function', `没有可验证的对象类型：${type}`);
    return p;
  }
  function checkType(t) {
    fields(t,['name','w','h','shapes','trigger','actions']); localName(t.name);
    range(t.w,4,96,'宽'); range(t.h,4,96,'高');
    need(Array.isArray(t.shapes) && t.shapes.length > 0 && t.shapes.length <= limits.shapes, '每类须有 1–8 个图元');
    for (const g of t.shapes) {
      fields(g,['shape','x','y','w','h','color']); need(['rect','ellipse'].includes(g.shape), '未知图元');
      range(g.x,0,t.w,'图元 x'); range(g.y,0,t.h,'图元 y'); range(g.w,.1,t.w-g.x,'图元宽'); range(g.h,.1,t.h-g.y,'图元高');
      need(typeof g.color === 'string' && /^#[\da-f]{6}$/i.test(g.color), '颜色须为 #RRGGBB');
    }
    const inert = t.trigger === 'none';
    need(inert || (typeof t.trigger === 'string' && Object.hasOwn(triggers,t.trigger)), '未知触发方式');
    need(Array.isArray(t.actions) && t.actions.length <= limits.actions && (inert ? !t.actions.length : t.actions.length > 0), '行为列表与触发方式不匹配');
    const seen = new Set();
    for (const a of t.actions) {
      need(record(a) && typeof a.op === 'string' && !seen.has(a.op) && Object.hasOwn(triggers[t.trigger],a.op), '重复或未授权的行为');
      seen.add(a.op); sync(triggers[t.trigger][a.op](a,t));
    }
  }
  function prepare(scene,ops) {
    need(Array.isArray(ops) && ops.length > 0 && ops.length <= limits.ops, '每批需要 1–24 项操作');
    const draft = clone(scene), {objects,types:definitions} = draft;
    need(Array.isArray(objects) && Array.isArray(definitions) && Number.isSafeInteger(draft.serial) && draft.serial >= 0, '场景格式无效');
    const rows = new Map(), types = new Map(), touched = new Set(), touchedTypes = new Set();
    function count() { need(rows.size <= limits.objects && types.size <= limits.types, '对象或临时类型超限'); }
    for (const t of definitions) { checkType(t); need(!types.has(t.name) && !Object.hasOwn(builtins,t.name), '类型名冲突'); types.set(t.name,t); }
    function checkRow(r) {
      const p = policy(r.type,types); fields(r,['id','type',...p.fields]);
      if (types.has(r.type)) need(Number.isFinite(r.x) && Number.isFinite(r.y), '临时对象坐标无效');
      sync(p.validate(r,draft,types.get(r.type)));
    }
    for (const r of objects) { need(typeof r.id === 'string' && r.id.length && !rows.has(r.id),'对象 ID 缺失或重复'); checkRow(r); rows.set(r.id,r); }
    count();
    for (const op of ops) {
      need(record(op), '操作必须是对象');
      if (op.op === 'define') {
        fields(op,['op','type']); checkType(op.type); need(!types.has(op.type.name) && !Object.hasOwn(builtins,op.type.name), '类型已存在');
        types.set(op.type.name,clone(op.type)); touchedTypes.add(op.type.name);
      } else if (op.op === 'undefine') {
        fields(op,['op','name']); localName(op.name); need(types.has(op.name),'类型不存在');
        need(![...rows.values()].some(r => r.type === op.name),'类型仍有实例'); types.delete(op.name); touchedTypes.add(op.name);
      } else if (op.op === 'add') {
        fields(op,['op','type','fields']); const p = policy(op.type,types); need(p.add === true,'不能新增此类型'); fields(op.fields,p.fields);
        const id = `tmp-${++draft.serial}`; need(Number.isSafeInteger(draft.serial) && !rows.has(id),'分配 ID 冲突或超限');
        const defaults = p.defaults ? sync(p.defaults(op.fields,draft)) : {}; fields(defaults,p.fields);
        const row = {id,type:op.type,...defaults,...clone(op.fields)}; checkRow(row); rows.set(id,row); touched.add(id);
      } else if (op.op === 'set' || op.op === 'remove') {
        const set = op.op === 'set'; fields(op,set ? ['op','id','expect','fields'] : ['op','id','expect']);
        const row = rows.get(op.id); need(row, `对象不存在：${op.id}`); const p = policy(row.type,types);
        if (Object.hasOwn(op,'expect')) { fields(op.expect,Object.keys(row)); for (const [k,v] of Object.entries(op.expect)) need(same(row[k],v),`前提不符：${row.id}.${k}`); }
        if (!set) { need(p.remove === true,'不能删除此类型'); rows.delete(row.id); }
        else { fields(op.fields,p.fields); need(Object.keys(op.fields).length,'未指定字段'); Object.assign(row,clone(op.fields)); checkRow(row); }
        touched.add(row.id);
      } else throw Error(`未知操作 ${op.op}`);
      count(); draft.objects = [...rows.values()]; draft.types = [...types.values()];
    }
    const before = new Map(scene.objects.map(r => [r.id,r])), oldTypes = new Map(scene.types.map(t => [t.name,t]));
    return {draft, changes:[...touched].map(id => ({id,before:before.get(id) ?? null,after:rows.get(id) ?? null})),
      typeChanges:[...touchedTypes].map(name => ({name,before:oldTypes.get(name) ?? null,after:types.get(name) ?? null}))};
  }
  return {prepare};
}

export function confirm(readback, before, batch) {
  const {round,epoch,scene} = readback;
  need(round === before.round && epoch === before.epoch + 1 && scene.serial === batch.draft.serial,'提交后局号、编辑序号或分配序号不一致');
  const changes = batch.changes.map(c => ({...c,after:scene.objects.find(r => r.id === c.id) ?? null}));
  const typeChanges = batch.typeChanges.map(c => ({...c,after:scene.types.find(t => t.name === c.name) ?? null}));
  need(same(changes,batch.changes) && same(typeChanges,batch.typeChanges),'提交后读回值与计划不一致');
  return {changes,typeChanges,epoch};
}
