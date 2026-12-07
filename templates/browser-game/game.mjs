// Edit speed() or bindings(), save, and inspect the current round's receipt.
export function startGame(label) {
  globalThis.starts=(globalThis.starts??0)+1;
  const body=[{x:100,y:180}], collisionBody=body;
  const state={round:0,phase:'ready',steps:0,score:0,sources:{}};
  function speed(){return 3;}
  function bindings(){return {ArrowLeft:'left',KeyA:'left',ArrowRight:'right',KeyD:'right',Escape:'pause'};}
  function input(signal){
    const s=state;
    if(signal[0]==='{'){
      const e=JSON.parse(signal); if(e.v!==1)return;
      if(e.type==='clear')signal='clear';
      else if(e.type==='click') {
        if(e.control==='reset')signal='restart';
        else if(e.control==='pause'||e.control==='primary')signal='toggle';
        else return;
      } else {
        const key=e.type==='keydown'||e.type==='keyup';
        const down=e.type==='keydown'||e.type==='pointerdown';
        if(!key&&!down&&e.type!=='pointerup'&&e.type!=='pointercancel'&&e.type!=='lostpointercapture')return;
        const id=key?'key:'+e.code:'ptr:'+e.pointerId;
        if(!down){delete s.sources[id];return;}
        if(e.repeat||e.ctrl||e.meta||e.alt||s.sources[id])return;
        const action=e.control||bindings()[e.code];
        if(action==='pause')signal='toggle';
        else {
          if(action!=='left'&&action!=='right')return;
          if(s.phase==='ready')s.phase='playing';
          if(s.phase==='playing')s.sources[id]=action;
          return;
        }
      }
    }
    if(signal==='clear'||signal==='restart'||signal==='toggle')s.sources={};
    if(signal==='restart'){body[0].x=100;body[0].y=180;s.round++;s.steps=s.score=0;s.phase='ready';}
    else if(signal==='toggle'){s.phase=s.phase==='playing'?'paused':'playing';}
  }
  function tick(){
    if(state.phase!=='playing')return;
    state.steps++;
    const held=Object.values(state.sources);
    const dx=Number(held.includes('right'))-Number(held.includes('left'));
    body[0].x=Math.max(12,Math.min(628,body[0].x+speed()*dx));
  }
  function view(){
    return {frameSchema:'starter/scene@1',dataVersion:1,migrationFields:[],label,
      hud:[
        {type:'text',id:'score',label:'分数',value:state.score},
        {type:'text',id:'hint',label:'方向键或 A / D 移动，Esc 暂停'},
        {type:'button',id:'left',label:'向左移动'},
        {type:'button',id:'right',label:'向右移动'},
      ],
      captureKeys:Object.keys(bindings()),pressedControls:Object.values(state.sources),
      phase:state.phase,round:state.round,steps:state.steps,score:state.score,speed:speed(),player:body[0]};
  }
  input('restart');
  return {tick,input,view,body,collisionBody};
}
