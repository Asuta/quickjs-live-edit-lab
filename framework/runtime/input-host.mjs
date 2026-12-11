// Offer metadata (shared by both host channels); never stringify arbitrary values.
export function releaseSummary(value) {
  if(typeof value!=='string'||value.length>320||/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value))return;
  const text=value.trim();
  if(text&&[...text].length<=160)return text;
}

const inputTypes=new Set(['keydown','keyup','click','dblclick','contextmenu','clear','blur','visibilitychange','pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','wheel','hudcontrolremoved']);
const physicalCode=/^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Shift(?:Left|Right)|Control(?:Left|Right)|Alt(?:Left|Right)|F(?:[1-9]|1[0-9]|2[0-4])|Numpad[0-9])$/;
const privateMetadata={fields:{},privateInput:true};
const keyboard=type=>type==='keydown'||type==='keyup';
const editable=node=>node?.isContentEditable||node?.closest?.('input,textarea,select,[role="textbox"]');

// Snapshot during dispatch, while the composed path still exposes editable descendants.
export function captureInput(event){
  if(!event||event.isComposing||event.keyCode===229||['beforeinput','input','paste','compositionstart','compositionupdate','compositionend'].includes(event.type)||
    editable(event.target)||event.composedPath?.().some(editable))return privateMetadata;
  const {type,code}=event;
  const fields=inputTypes.has(type)?{eventType:type}:{};
  if(keyboard(type)&&typeof code==='string'&&physicalCode.test(code))fields.code=code;
  return {fields,privateInput:false};
}
export function mergeInput(previous,next){
  if(!previous)return next;
  if(previous.privateInput||next.privateInput)return privateMetadata;
  const a=previous.fields,b=next.fields;
  if(a.eventType===b.eventType&&a.code===b.code)return previous;
  return {fields:a.eventType&&a.eventType===b.eventType?{eventType:a.eventType}:{},privateInput:false};
}

// Stable loader. Each trusted, same-origin input policy gets a revocable set of DOM listeners.
export function createInputHost(ui, report, requestFrame, diagnostics={}) {
  const {measureInput=run=>run(),traceInstall=run=>run()}=diagnostics;
  let active=null, ticket=0, closed=false, last=null;
  function notify(kind, offered, detail, summary) {
    last={kind, offered, active:active?.hash??null, detail};
    if(kind==='applied'&&typeof summary==='string')last.summary=summary;
    report(last);
  }
  async function update(offer) {
    if (closed) return;
    const turn=++ticket, hash=offer?.hash;
    let trial;
    try {
      if (!/^[0-9a-f]{16}$/.test(hash)||offer.error) throw Error(offer?.error||'输入版本无效');
      if (hash===active?.hash) { notify('unchanged',hash,'当前版本已就绪'); return; }
      const {installInput}=await import(`/input/${hash}.mjs`);
      if (closed||turn!==ticket) return;
      if (typeof installInput!=='function') throw Error('缺少 installInput');
      const owner={hash, scope:new AbortController(), pending:new Map()}; trial=owner;
      let preparing=true, count=0;
      const on=(target,type,fn,options={})=>{
        if (!preparing||typeof fn!=='function'||typeof type!=='string'||++count>128) throw Error('输入监听声明无效');
        const listener=`event.${count}`;
        const failures=new Map();let sequence=0;
        const dispatch=event=>{
          const previous=owner.current,metadata=mergeInput(previous,captureInput(event));
          // Each registration handles one event type. Distinguish its failing keys in memory
          // only; recovery and failure reports identify the episode with an opaque number.
          const route=JSON.stringify([metadata.privateInput,keyboard(type)?event.code??'':'']);
          const atStart=failures.get(route);
          const failure=error=>{
            if(active!==owner)return;
            const issue=failures.get(route)?.issue??`${listener}.${++sequence}`;
            failures.set(route,{issue});diagnostics.eventFailed?.(issue,error,metadata);
          };
          const success=()=>{
            if(active===owner&&atStart&&failures.get(route)===atStart){
              failures.delete(route);diagnostics.eventSucceeded?.(atStart.issue,metadata);
            }
          };
          owner.current=metadata;
          try{
            const result=fn(event);
            if(result?.then)Promise.resolve(result).then(success,failure);else success();
          }catch(error){failure(error);throw error;}finally{owner.current=previous;}
        };
        target.addEventListener(type,event=>{
          if(active===owner)measureInput(()=>dispatch(event));
        },{...options,signal:owner.scope.signal});
      };
      const beforeFrame=fn=>{
        if(active!==owner||closed)return;
        if(typeof fn!=='function')throw Error('beforeFrame 需要同步回调');
        const queued=owner.pending.has(fn);
        owner.pending.set(fn,mergeInput(owner.pending.get(fn),owner.current??privateMetadata));
        if(!queued)requestFrame();
      };
      // Staged listeners, commands and frame callbacks stay dormant until installation succeeds.
      try {
        // Browser promises have no per-invocation context for this shared API. Outside
        // synchronous dispatch/flush, never infer the origin from an emitted action.
        const result=traceInstall(()=>installInput({...ui,on,beforeFrame,command:action=>{
          if(active===owner)ui.command(action,undefined,owner.current??privateMetadata);
        }}));
        if (result!==undefined||!count) throw Error('installInput 必须同步登记监听且不返回值');
      } finally { preparing=false; }
      const old=active;
      if (old) { ui.command('clear'); for (const b of ui.touchButtons) b.classList.remove('pressed'); }
      active=owner;old?.pending.clear();old?.scope.abort();
      notify(old?'applied':'boot',hash,old?'已切换，请重新按住原来的键':'输入已就绪',releaseSummary(offer.summary));
    } catch (err) {
      if (trial!==active) trial?.scope.abort();
      if (!closed&&turn===ticket){
        if(!active)diagnostics.unavailable?.(err);
        notify(active?'retained':'unavailable',hash,err?.message??String(err));
      }
    }
  }
  const hasPending=()=>Boolean(active?.pending.size);
  function flush(){
    if(!hasPending())return;
    const owner=active,batch=owner.pending;owner.pending=new Map(); // Re-queued callbacks belong to the next display turn.
    for(const [fn,metadata] of batch){
      if(closed||active!==owner)break;
      const previous=owner.current;owner.current=mergeInput(previous,metadata);
      try{
        const result=fn();
        if(result?.then){Promise.resolve(result).catch(()=>{});throw Error('beforeFrame 回调不得异步');}
      }catch(error){
        // The player freezes on the thrown value. Drop the original stack and message
        // here before they can reach the persistent runtime history.
        if(owner.current.privateInput)throw '文本输入处理失败';
        throw error;
      }finally{owner.current=previous;}
    }
  }
  return {update,hasPending,flush,inspect:()=>last&&{...last},close(){closed=true;++ticket;active?.pending.clear();active?.scope.abort();active=null;}};
}
