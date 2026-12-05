// Offer metadata (shared by both host channels); never stringify arbitrary values.
export function releaseSummary(value) {
  if(typeof value!=='string'||value.length>320||/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value))return;
  const text=value.trim();
  if(text&&[...text].length<=160)return text;
}

// Stable loader. Each trusted, same-origin input policy gets a revocable set of DOM listeners.
export function createInputHost(ui, report) {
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
      const owner={hash, scope:new AbortController()}; trial=owner;
      let preparing=true, count=0;
      const on=(target,type,fn,options={})=>{
        if (!preparing||typeof fn!=='function'||typeof type!=='string'||++count>128) throw Error('输入监听声明无效');
        target.addEventListener(type,event=>{ if (active===owner) fn(event); },{...options,signal:owner.scope.signal});
      };
      // Staged listeners and commands remain dormant even if installation throws halfway through.
      try {
        const result=installInput({...ui,on,command:action=>{ if (active===owner) ui.command(action); }});
        if (result!==undefined||!count) throw Error('installInput 必须同步登记监听且不返回值');
      } finally { preparing=false; }
      const old=active;
      if (old) { ui.command('clear'); for (const b of ui.touchButtons) b.classList.remove('pressed'); }
      active=owner; old?.scope.abort();
      notify(old?'applied':'boot',hash,old?'已切换，请重新按住原来的键':'输入已就绪',releaseSummary(offer.summary));
    } catch (err) {
      if (trial!==active) trial?.scope.abort();
      if (!closed&&turn===ticket) notify(active?'retained':'unavailable',hash,err.message);
    }
  }
  return {update,inspect:()=>last&&{...last},close(){ closed=true; ++ticket; active?.scope.abort(); active=null; }};
}
