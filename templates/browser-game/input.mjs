// Browser/device adapter only: send facts, never assign keyboard codes to game actions.
export function installInput(api) {
  const {on,command,board,hud,touchButtons,primary,pause,reset,captureKey}=api;
  const focus=()=>board.focus({preventScroll:true});
  // Each physical source keeps its original route even if focus or the HUD changes.
  const keys=new Map(), pointers=new Map();
  const emit=(type,fields)=>command({v:1,type,...fields});
  function clear(reason){
    keys.clear();pointers.clear();emit('clear',{reason});
  }
  const keyFields=e=>({code:e.code,repeat:e.repeat,shift:e.shiftKey,ctrl:e.ctrlKey,alt:e.altKey,meta:e.metaKey,time:e.timeStamp});
  for(const button of [primary,pause,reset])on(button,'click',()=>{emit('click',{control:button.id});focus();});
  on(window,'keydown',e=>{
    if(!e.code||e.defaultPrevented||e.isComposing||e.target?.isContentEditable||e.target?.closest?.('input,textarea,select,[role="textbox"]'))return;
    let route=keys.get(e.code);
    if(route===null){e.preventDefault();return;} // Removed while held. Wait for the real keyup.
    if(!route){
      let button=null;
      if(e.code==='Space'||e.code==='Enter'){
        button=e.target?.closest?.('button,summary');
        if(button&&!touchButtons.includes(button)&&!(hud?.contains(button)&&button.matches('button[data-hold]')))return;
      }
      // A repeat can arrive after blur or adapter replacement, without a down in this owner.
      if(e.repeat)return;
      route={control:button?.dataset.hold??'',hudButton:Boolean(button&&hud?.contains(button))};
      keys.set(e.code,route);
    }
    if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.code!=='Tab'&&(route.control||captureKey(e.code)))e.preventDefault();
    emit('keydown',{...keyFields(e),control:route.control});
  });
  on(window,'keyup',e=>{
    const route=keys.get(e.code);
    keys.delete(e.code);
    if(route)emit('keyup',{...keyFields(e),control:route.control});
  });
  on(window,'blur',()=>clear('blur'));
  on(document,'visibilitychange',()=>{if(document.hidden)clear('hidden');});

  function wirePointers(root,isHud){
    on(root,'pointerdown',e=>{
      if(e.button!==0||pointers.has(e.pointerId))return;
      const button=isHud?e.target?.closest?.('button[data-hold]'):root;
      if(!button||(isHud&&!root.contains(button)))return;
      e.preventDefault();focus();
      // Synthetic device events may have no active browser pointer to capture.
      try{button.setPointerCapture(e.pointerId);}catch(error){if(error.name!=='NotFoundError')throw error;}
      const control=button.dataset.hold;
      pointers.set(e.pointerId,{button,control,hudButton:isHud});
      emit('pointerdown',{control,pointerId:e.pointerId,time:e.timeStamp});
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])on(root,type,e=>{
      const route=pointers.get(e.pointerId);
      if(!route||!route.button.contains(e.target))return;
      pointers.delete(e.pointerId);
      emit(type,{control:route.control,pointerId:e.pointerId,time:e.timeStamp});
    });
  }
  for(const button of touchButtons)wirePointers(button,false);
  if(hud){
    wirePointers(hud,true);
    on(hud,'hudcontrolremoved',e=>{
      for(const [code,route] of keys){
        if(!route?.hudButton||route.control!==e.detail)continue;
        keys.set(code,null);
        emit('keyup',{control:route.control,code,repeat:false,time:e.timeStamp});
      }
      for(const [pointerId,route] of pointers){
        if(!route.hudButton||route.control!==e.detail)continue;
        pointers.delete(pointerId);
        emit('pointercancel',{control:route.control,pointerId,time:e.timeStamp});
      }
    });
  }
  on(board,'pointerdown',focus);
}
