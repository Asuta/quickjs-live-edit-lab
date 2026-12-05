// Browser/device adapter only: send facts, never assign keyboard codes to game actions.
export function installInput(api) {
  const {on,command,board,touchButtons,primary,pause,reset,captureKey}=api;
  const focus=()=>board.focus({preventScroll:true});
  const pressed=new Map(); // Browser routing only: keyup follows the same physical source even after focus changes.
  const emit=(type,fields)=>command({v:1,type,...fields});
  const clear=reason=>{pressed.clear();emit('clear',{reason});};
  const keyFields=e=>({code:e.code,repeat:e.repeat,shift:e.shiftKey,ctrl:e.ctrlKey,alt:e.altKey,meta:e.metaKey,time:e.timeStamp});
  for(const button of [primary,pause,reset])on(button,'click',()=>{emit('click',{control:button.id});focus();});
  on(window,'keydown',e=>{
    if(!e.code||e.defaultPrevented||e.isComposing||e.target?.isContentEditable||e.target?.closest?.('input,textarea,select,[role="textbox"]'))return;
    let control=pressed.get(e.code)??'';
    if(!pressed.has(e.code)&&(e.code==='Space'||e.code==='Enter')){
      const b=e.target?.closest?.('button,summary');
      if(b&&!touchButtons.includes(b))return; // Preserve native button/summary activation.
      if(b)control=b.dataset.hold;
    }
    pressed.set(e.code,control);
    if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.code!=='Tab'&&(control||captureKey(e.code)))e.preventDefault();
    emit('keydown',{...keyFields(e),control});
  });
  on(window,'keyup',e=>{
    if(!pressed.has(e.code))return;
    const control=pressed.get(e.code);pressed.delete(e.code);
    emit('keyup',{...keyFields(e),control});
  });
  on(window,'blur',()=>clear('blur'));
  on(document,'visibilitychange',()=>{if(document.hidden)clear('hidden');});
  for(const b of touchButtons){
    on(b,'pointerdown',e=>{
      if(e.button!==0)return;
      e.preventDefault();focus();b.setPointerCapture(e.pointerId);
      emit('pointerdown',{control:b.dataset.hold,pointerId:e.pointerId,time:e.timeStamp});
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])on(b,type,e=>
      emit(type,{control:b.dataset.hold,pointerId:e.pointerId,time:e.timeStamp}));
  }
  on(board,'pointerdown',focus);
}
