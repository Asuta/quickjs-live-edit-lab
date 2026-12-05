// Alternative to the standard board-only listener host: use only if a project must
// explicitly move a stable handler between *named, owned* event targets. No selectors,
// raw code strings, capture flags or global input policy. No registrations on import.
export function createTargetListeners({targets,handlers,allow}) {
  let live = new Map();
  function validate(list) {
    if (!Array.isArray(list) || list.length > 32) throw Error('监听清单最多 32 项');
    const seen = new Set();
    return list.map(r => {
      if (!r || Object.keys(r).length !== 3 || !['target','type','action'].every(k=>Object.hasOwn(r,k) && typeof r[k]==='string'))throw Error('监听字段不完整');
      if (!Object.hasOwn(targets,r.target) || !Object.hasOwn(handlers,r.action) || typeof handlers[r.action] !== 'function' || allow(r)!==true || seen.has(r.action))throw Error('未授权或重复监听');
      const target = targets[r.target]; if(!target || target.isConnected === false || !target.addEventListener || !target.removeEventListener)throw Error('监听目标不可用');
      seen.add(r.action); return {...r};
    });
  }
  function prepare(list) {
    const rows = validate(list), next = new Map(), added = [];
    function discardAdded() { for (const item of added.splice(0).reverse()) item.off(); }
    try {
      for (const row of rows) {
        const old = live.get(row.action);
        if (old && old.row.target === row.target && old.row.type === row.type) { next.set(row.action,old); continue; }
        const target = targets[row.target], handler = handlers[row.action];
        // Own a distinct native registration, even when two actions alias one handler.
        function listener(event) { if (live.get(row.action) === item) return Reflect.apply(handler,this,[event]); }
        const item = {row,off:()=>target.removeEventListener(row.type,listener,false)};
        added.push(item); target.addEventListener(row.type,listener,false); next.set(row.action,item);
      }
    } catch(e) { discardAdded(); throw e; }
    let settled = false;
    return {abort(){if (!settled) { settled=true; discardAdded(); }},commit(){
      if (settled) return; settled=true;
      const previous = live; live = next;
      for (const [action,item] of previous) if (next.get(action) !== item) item.off();
    }};
  }
  return {validate,prepare,inspect:()=>[...live.values()].map(({row})=>({...row})),close(){prepare([]).commit();}};
}

// Optional declarative recorder. Its callback is trusted startup code, not remotely supplied JS.
// Capabilities describe intentions only; no DOM object, timer handle or AudioContext is passed.
export function declareResources(declare) {
  const spec = {period:null,events:[],gain:false};
  const result = declare(Object.freeze({listen:(target,type,action)=>spec.events.push({target,type,action}),
    period:ms=>{spec.period=ms;},silentGain:()=>{spec.gain=true;}}));
  if(result && typeof result.then === 'function')throw Error('资源声明必须同步');
  return structuredClone(spec);
}
