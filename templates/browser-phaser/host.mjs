const WIDTH=640,HEIGHT=360,RADIUS=12,TOP=64,BOTTOM=296,RAIL_HEIGHT=8,FPS=60;
const SPEED_Y=240,SPEED_X=180,CRATE_GRAVITY=900,MAX_BODIES=32;
const surface=Object.freeze({width:WIDTH,height:HEIGHT,dimension:'2d',backend:'phaser-arcade'});
const count=n=>Number.isSafeInteger(n)&&n>=0;
const BODY_ID=/^[a-z0-9][a-z0-9_-]{0,23}$/;

// The QuickJS frame declares the physical layout, so adding or removing blocks is a
// scene release, not a host edit. A declaration only describes where a *new* body
// appears; existing bodies keep their live pose.
function bodyOf(item){
  if(!item||typeof item!=='object')throw Error('Phaser body 必须是对象');
  if(typeof item.id!=='string'||!BODY_ID.test(item.id))throw Error('Phaser body 需要合法的 id');
  if(item.type!=='crate'&&item.type!=='wall')throw Error('Phaser body 类型必须为 crate 或 wall');
  if(![item.x,item.y,item.w,item.h].every(Number.isFinite))throw Error('Phaser body 坐标和尺寸必须是有限数字');
  if(item.x<0||item.x>WIDTH||item.y<0||item.y>HEIGHT)throw Error('Phaser body 必须位于画面内');
  if(item.w<8||item.w>160||item.h<8||item.h>160)throw Error('Phaser body 尺寸超出范围');
  if(item.color!==undefined&&!/^#[0-9a-f]{6}$/i.test(item.color))throw Error('Phaser body 颜色必须是 #rrggbb');
  return item;
}

// Validate in isolation: sample/projected frames belong to disposable VMs. Never
// create, remove or move a live body while validating.
function validate(frame){
  if(frame?.frameSchema!=='starter/phaser-arcade@1')throw Error('Phaser 帧 schema 不匹配');
  if(!['ready','playing','paused','won','lost'].includes(frame.phase)||!count(frame.round)||frame.round===0||
    !count(frame.steps)||!count(frame.score)||!count(frame.contacts)||!count(frame.collisionPoints))
    throw Error('Phaser 帧的阶段、局号、步数、碰撞次数或分数无效');
  if(![-1,0,1].includes(frame.axis))throw Error('Phaser axis 必须为 -1、0 或 1');
  const x=frame.player?.x,y=frame.player?.y;
  if(!Number.isFinite(x)||x<RADIUS||x>WIDTH-RADIUS||!Number.isFinite(y)||
    y<TOP+RAIL_HEIGHT/2+RADIUS||y>BOTTOM-RAIL_HEIGHT/2-RADIUS)
    throw Error('Phaser player 必须位于球场内');
  if(frame.bodies!==undefined){
    if(!Array.isArray(frame.bodies)||frame.bodies.length>MAX_BODIES)throw Error('Phaser body 清单超出上限');
    const ids=new Set();
    for(const item of frame.bodies){
      const body=bodyOf(item);
      if(ids.has(body.id))throw Error('Phaser body id 必须唯一');
      ids.add(body.id);
    }
  }
}

export async function openPhaserHost(board){
  // Resolve the vendor inside shared boot.graphics so a missing npm install gets a receipt.
  const {CANVAS,Game,Scene,Scenes,VERSION}=await import('/phaser.esm.js');
  if(VERSION!=='3.90.0')throw Error(`需要 Phaser 3.90.0，实际为 ${VERSION}`);
  const context=board?.getContext('2d');
  if(!context)throw Error('Phaser 需要支持 Canvas 2D 的游戏画布');
  let game,scene,world,orb,top,bottom,round=null,steps=0,contacts=0,lastRail=null,staged=null,facts=null,closed=false;
  let crates=null,walls=null,bodyMap=new Map();
  let spawnBody,dropBody,reconcileBodies,clearBodies;
  const callbacks=new Map();let nextHandle=0;
  let ready,failed;
  const boot=new Promise((resolve,reject)=>{ready=resolve;failed=reject;});

  function onContact(rail){
    // A tangent and the following separation can both call the collider. In this
    // two-rail arena the orb must reach the other rail before a return can score.
    if(rail===lastRail)return;
    lastRail=rail;contacts++;
    facts.push({v:1,type:'arcade-contact',round,rail});
  }
  class Arena extends Scene{
    constructor(){super('arcade');}
    create(){
      if(closed)return; // A late Phaser boot after a startup timeout has no active owner.
      try{
        scene=this;world=this.physics.world;
        // customUpdate disables World.update on the Scene clock. 3.90 still installs
        // postUpdate, so remove that hook too; singleStep below owns the complete pair.
        this.events.off(Scenes.Events.POST_UPDATE,world.postUpdate,world);
        this.add.rectangle(WIDTH/2,HEIGHT/2,WIDTH,BOTTOM-TOP,0x14283b);
        for(let x=16;x<WIDTH;x+=32)this.add.rectangle(x,HEIGHT/2,12,2,0x344b5e);
        const rail=(y,name,color)=>{
          const object=this.add.rectangle(WIDTH/2,y,WIDTH,RAIL_HEIGHT,color);
          this.physics.add.existing(object,true);
          this.physics.add.collider(orb,object,()=>onContact(name));
          return object;
        };
        orb=this.add.circle(WIDTH/2,HEIGHT/2,RADIUS,0xffcf68).setStrokeStyle(2,0xffefd1);
        this.physics.add.existing(orb);
        orb.body.setCircle(RADIUS).setCollideWorldBounds(true).setBounce(0,1);
        top=rail(TOP,'top',0x63d8ce);bottom=rail(BOTTOM,'bottom',0x63d8ce);
        // Declarative bodies live in groups, so colliders stay valid while the
        // QuickJS frame adds or removes members.
        crates=this.physics.add.group();
        walls=this.physics.add.staticGroup();
        this.physics.add.collider(crates,crates);
        for(const rail_ of [top,bottom])this.physics.add.collider(crates,rail_);
        this.physics.add.collider(crates,walls);
        this.physics.add.collider(orb,crates);
        this.physics.add.collider(orb,walls);

        const arena=this;
        spawnBody=body=>{
          const color=body.color?parseInt(body.color.slice(1),16):body.type==='crate'?0xd98b5f:0x3d5b75;
          const object=arena.add.rectangle(body.x,body.y,body.w,body.h,color)
            .setStrokeStyle(2,body.type==='crate'?0xfff1df:0x8fb3c9,0.3);
          if(body.type==='crate'){
            arena.physics.add.existing(object);
            object.body.setGravityY(CRATE_GRAVITY).setBounce(0.25).setDragX(60)
              .setCollideWorldBounds(true).setMaxVelocity(480,1000);
            crates.add(object);
          }else{
            arena.physics.add.existing(object,true);
            walls.add(object);
          }
          return {id:body.id,key:`${body.type}:${body.w}x${body.h}`,type:body.type,object};
        };
        dropBody=entry=>(entry.type==='crate'?crates:walls).remove(entry.object,true,true);
        reconcileBodies=list=>{
          const next=new Map();
          for(const item of list){
            const body=bodyOf(item),key=`${body.type}:${body.w}x${body.h}`;
            let entry=bodyMap.get(body.id);
            if(entry&&entry.key!==key){dropBody(entry);entry=null;}
            if(!entry)entry=spawnBody(body);
            next.set(body.id,entry);
          }
          for(const [id,entry] of bodyMap)if(!next.has(id))dropBody(entry);
          bodyMap=next;
        };
        clearBodies=()=>{for(const entry of bodyMap.values())dropBody(entry);bodyMap=new Map();};
        world.on('worldstep',()=>{steps++;});
        ready();
      }catch(error){failed(error);}
    }
    update(time){
      // A newly requested callback waits for the next Scene.update, and a later
      // callback canceled inside this batch must not run.
      for(const handle of [...callbacks.keys()]){
        const callback=callbacks.get(handle);
        if(callback){callbacks.delete(handle);callback(time);}
      }
    }
  }
  function close(){
    if(closed)return;
    closed=true;callbacks.clear();staged=null;
    game?.destroy(false); // Phaser tears down on its next safe turn, retaining the page-owned canvas.
  }
  const timeout=setTimeout(()=>failed(Error('Phaser 场景未在 15 秒内就绪')),15000);
  try{
    // parent:null leaves the supplied canvas in its existing .board-wrap.
    game=new Game({type:CANVAS,parent:null,canvas:board,context,width:WIDTH,height:HEIGHT,scene:Arena,
      callbacks:{preBoot:instance=>{game=instance;}},
      backgroundColor:'#0d1a28',banner:false,autoFocus:false,audio:{noAudio:true},
      input:{keyboard:false,mouse:false,touch:false,gamepad:false},
      physics:{default:'arcade',arcade:{fps:FPS,fixedStep:true,customUpdate:true,gravity:{x:0,y:0}}}});
    await boot;
  }catch(error){close();throw error;}finally{clearTimeout(timeout);}

  function requireOpen(){if(closed)throw Error('Phaser 宿主已关闭');}
  function enterRound(id,x,y){
    if(round===id)return;
    orb.body.reset(x,y);orb.body.setVelocity(0,SPEED_Y);lastRail=null;round=id;clearBodies();
  }
  return {
    board,surface,
    requestFrame(callback){requireOpen();const handle=++nextHandle;callbacks.set(handle,callback);return handle;},
    cancelFrame(handle){callbacks.delete(handle);},
    step(frame,dtSeconds){
      requireOpen();validate(frame);
      if(frame.phase!=='playing'||dtSeconds!==1/FPS||facts)throw Error('Phaser 只接受进行中的实时固定步');
      // A reset and start may both arrive before the next paint. Apply the new
      // round here in that case, never rewind a same-round body to its VM snapshot.
      enterRound(frame.round,frame.player.x,frame.player.y);
      orb.body.setVelocityX(frame.axis*SPEED_X);
      facts=[];
      try{
        world.singleStep(); // exactly one 60 Hz integration, collision pass and pose sync
        facts.push({v:1,type:'arcade-pose',round,x:orb.x,y:orb.y});
        return facts;
      }finally{facts=null;}
    },
    stage(frame){
      requireOpen();validate(frame);
      // Keep only what the scene paints. No references to mutable candidate data.
      staged={round:frame.round,x:frame.player.x,y:frame.player.y,phase:frame.phase,
        bodies:(frame.bodies??[]).map(item=>({...item}))};
    },
    abort(){staged=null;},
    present(){
      requireOpen();if(!staged)throw Error('Phaser 没有已验证的帧');
      const {round:id,x,y,phase,bodies}=staged;staged=null;
      enterRound(id,x,y);
      reconcileBodies(bodies);
      orb.setFillStyle(phase==='paused'?0xb8c5d4:phase==='ready'?0xf2e5c6:0xffc354);
    },
    inspect(){
      const list=[...bodyMap.values()];
      const diagnostics={version:VERSION,sceneKey:scene.sys.settings.key,round,steps,contacts,
        crates:list.filter(entry=>entry.type==='crate').length,
        walls:list.filter(entry=>entry.type==='wall').length,
        position:{x:orb.x,y:orb.y},velocity:{x:orb.body.velocity.x,y:orb.body.velocity.y},
        cratePoses:list.filter(entry=>entry.type==='crate').map(entry=>({id:entry.id,x:entry.object.x,y:entry.object.y}))};
      // Browser assertions can compare the actual engine objects, but ordinary JSON
      // diagnostics should not traverse Phaser's cyclic scene graph.
      return Object.defineProperty(diagnostics,'objects',{value:{game,scene,world,orb,body:orb.body,top,bottom,crates,walls}});
    },
    close,
  };
}
