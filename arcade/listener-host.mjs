// Owned DOM inputs only. No code strings, selectors, DOM event objects or global key capture.
export function validateListeners(list){
  if(!Array.isArray(list)||list.length>32) throw Error('监听清单须为最多 32 项的数组');
  const ids=new Set(),routes=new Set();
  return list.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row))throw Error('无效监听声明');
    const {id,target,event,key,action}=row,keyboard=event==='keydown'||event==='keyup';
    const fields=keyboard?['id','target','event','key','action']:['id','target','event','action'];
    if(Object.keys(row).length!==fields.length||!fields.every(k=>Object.hasOwn(row,k)))throw Error('未知或缺失监听字段');
    if(typeof id!=='string'||!/^[-a-z][a-z0-9-]{0,39}$/.test(id)||ids.has(id))throw Error('监听 id 无效或重复');
    if(target!=='board')throw Error('只允许棋盘事件目标');
    if(!keyboard&&!['click','dblclick','contextmenu'].includes(event))throw Error('不支持的浏览器事件');
    if(keyboard&&(typeof key!=='string'||!/^[a-z0-9]$/.test(key)||(event==='keydown'&&'wasd'.includes(key))))throw Error('无效按键或与固定方向控件冲突');
    if(typeof action!=='string'||!/^([a-z][a-z0-9-]{0,19}:)?[a-z0-9][a-z0-9-]{0,30}$/.test(action))throw Error('游戏输入名无效');
    const route=[target,event,key??''].join(':');if(routes.has(route))throw Error('同一输入绑定了两个动作');ids.add(id);routes.add(route);
    return keyboard?{id,target,event,key,action}:{id,target,event,action};
  });
}
export function createListenerHost(board,dispatch){
  let live=new Map();
  function prepare(list){
    const next=new Map(),created=[],removed=[];
    function abort(){for(const item of created)item.off()}
    try{
      for(const row of validateListeners(list)){
        const old=live.get(row.id),signature=JSON.stringify(row);
        if(old?.signature===signature){next.set(row.id,old);continue}
        const fn=e=>{
          if(live.get(row.id)!==item||e.ctrlKey||e.metaKey||e.altKey)return;
          if(row.key&&(e.repeat||e.isComposing||e.key.toLowerCase()!==row.key))return;
          if(e.cancelable)e.preventDefault();dispatch(row.action);
        };
        const item={row,signature,off:()=>board.removeEventListener(row.event,fn,false)};
        created.push(item);board.addEventListener(row.event,fn,false);next.set(row.id,item);
      }
      for(const [id,item] of live)if(next.get(id)!==item)removed.push(item);
    }catch(e){abort();throw e}
    // Prepared additions are dormant. Commit occurs in the same synchronous browser turn as the VM swap.
    return {delta:{added:created.map(i=>i.row.id),removed:removed.map(i=>i.row.id)},abort,commit(){live=next;for(const item of removed)item.off()}};
  }
  return {prepare,inspect:()=>Array.from(live.values(),i=>({...i.row})),close(){const old=live;live=new Map();for(const i of old.values())i.off()}};
}
