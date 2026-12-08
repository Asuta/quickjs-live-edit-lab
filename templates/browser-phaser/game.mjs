// QuickJS owns the rule, the HUD and the *layout declaration* of physical bodies.
// The orb's pose is an observation from Arcade, not a second simulated body.
export function startGame(label) {
  globalThis.starts=(globalThis.starts??0)+1;
  const body=[{x:320,y:180}],collisionBody=body;
  const state={round:0,phase:'ready',steps:0,contacts:0,score:0,axis:0,sources:{}};
  function collisionPoints(){return 1;}
  // Declared ids are stable. New ids spawn at the given point; existing ids keep
  // their live pose, so adding or removing blocks is an ordinary scene release.
  function bodies(){
    return [
      {id:'crate-a',type:'crate',x:64,y:140,w:40,h:40,color:'#d98b5f'},
      {id:'crate-b',type:'crate',x:120,y:110,w:36,h:36,color:'#e0a15f'},
      {id:'crate-c',type:'crate',x:176,y:90,w:44,h:40,color:'#c9775a'},
      {id:'crate-d',type:'crate',x:232,y:120,w:36,h:36,color:'#e0a15f'},
      {id:'crate-e',type:'crate',x:90,y:60,w:32,h:32,color:'#d98b5f'},
      {id:'crate-f',type:'crate',x:200,y:48,w:34,h:34,color:'#c9775a'},
      {id:'crate-g',type:'crate',x:408,y:90,w:40,h:38,color:'#c9775a'},
      {id:'crate-h',type:'crate',x:464,y:120,w:36,h:36,color:'#e0a15f'},
      {id:'crate-i',type:'crate',x:520,y:100,w:44,h:40,color:'#d98b5f'},
      {id:'crate-j',type:'crate',x:576,y:130,w:36,h:36,color:'#e0a15f'},
      {id:'crate-k',type:'crate',x:440,y:50,w:32,h:32,color:'#d98b5f'},
      {id:'crate-l',type:'crate',x:550,y:56,w:34,h:34,color:'#c9775a'},
      {id:'wall-l',type:'wall',x:270,y:176,w:16,h:64,color:'#3d5b75'},
      {id:'wall-r',type:'wall',x:370,y:176,w:16,h:64,color:'#3d5b75'},
      {id:'shelf-l',type:'wall',x:110,y:200,w:48,h:12,color:'#3d5b75'},
      {id:'shelf-r',type:'wall',x:530,y:200,w:48,h:12,color:'#3d5b75'},
    ];
  }
  function bindings(){return {ArrowLeft:'left',KeyA:'left',ArrowRight:'right',KeyD:'right',Escape:'pause'};}
  function steer(){
    const held=Object.values(state.sources);
    state.axis=Number(held.includes('right'))-Number(held.includes('left'));
  }
  function input(signal){
    if(signal[0]==='{'){
      const e=JSON.parse(signal); if(e.v!==1)return;
      if(e.type==='arcade-contact'){
        if(state.phase==='playing'&&e.round===state.round&&(e.rail==='top'||e.rail==='bottom')){
          state.contacts++;state.score+=collisionPoints();
        }
        return;
      }
      if(e.type==='arcade-pose'){
        if(state.phase==='playing'&&e.round===state.round){body[0].x=e.x;body[0].y=e.y;}
        return;
      }
      if(e.type==='clear')signal='clear';
      else if(e.type==='click'){
        if(e.control==='reset')signal='restart';
        else if(e.control==='primary'||e.control==='pause')signal='toggle';
        else return;
      }else{
        const key=e.type==='keydown'||e.type==='keyup',down=e.type==='keydown'||e.type==='pointerdown';
        if(!key&&!down&&e.type!=='pointerup'&&e.type!=='pointercancel'&&e.type!=='lostpointercapture')return;
        const id=key?'key:'+e.code:'ptr:'+e.pointerId;
        if(!down){delete state.sources[id];steer();return;}
        if(e.repeat||e.ctrl||e.meta||e.alt||state.sources[id])return;
        const action=e.control||bindings()[e.code];
        if(action==='pause')signal='toggle';
        else{
          if(action!=='left'&&action!=='right')return;
          if(state.phase==='ready')state.phase='playing';
          if(state.phase==='playing'){state.sources[id]=action;steer();}
          return;
        }
      }
    }
    if(signal==='clear'||signal==='restart'||signal==='toggle'){state.sources={};state.axis=0;}
    if(signal==='restart'){
      state.round++;state.steps=state.contacts=state.score=0;state.phase='ready';body[0].x=320;body[0].y=180;
    }else if(signal==='toggle')state.phase=state.phase==='playing'?'paused':'playing';
  }
  function tick(){if(state.phase==='playing')state.steps++;}
  function view(){
    return {frameSchema:'starter/phaser-arcade@1',dataVersion:1,migrationFields:[],label,
      hud:[
        {type:'text',id:'score',label:'得分',value:state.score},
        {type:'text',id:'rule',label:'每次碰轨得分',value:collisionPoints()},
        {type:'text',id:'contacts',label:'碰轨次数',value:state.contacts},
        {type:'text',id:'hint',label:'光球在双轨间反弹，可推动方块。方向键或 A / D 控制左右，Esc 暂停。'},
        {type:'button',id:'left',label:'向左'}, {type:'button',id:'right',label:'向右'},
      ],
      captureKeys:Object.keys(bindings()),pressedControls:Object.values(state.sources),
      bodies:bodies(),
      phase:state.phase,round:state.round,steps:state.steps,contacts:state.contacts,score:state.score,
      axis:state.axis,collisionPoints:collisionPoints(),player:body[0]};
  }
  input('restart');
  return {tick,input,view,body,collisionBody};
}
