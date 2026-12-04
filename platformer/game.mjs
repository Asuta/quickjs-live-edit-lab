// StartGame's setup is the stable shell. Edit input/tick/view bodies to update an open run.
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  const level = {
    width: 2880, finish: 2668, floor: 398,
    ground: [[0,668],[798,582],[1522,538],[2198,682]],
    bricks: [[276,304,144],[494,253,104],[878,321,126],[1080,258,106],
      [1262,312,76],[1582,298,130],[1770,242,128],[1930,319,92],
      [2242,319,112],[2428,249,118],[2560,306,56]],
    coins: [[325,273],[366,273],[532,222],[576,222],[704,334],[749,309],
      [913,289],[961,289],[1128,226],[1300,278],[1434,330],[1480,307],
      [1618,265],[1670,265],[1810,209],[1857,209],[1968,286],[2105,333],
      [2150,308],[2285,285],[2478,217],[2584,275]],
    patrols: [[558,398,451,640],[1000,398,852,1184],[1610,398,1550,1748],
      [1950,398,1804,2018],[2320,398,2238,2485]],
  };
  const body = [{x:76,y:366,vx:0,vy:0,face:1,w:24,h:32}], collisionBody = body;
  const state = {phase:'ready',reason:'',round:0,steps:0,score:0,coins:0,mask:0,
    foes:[],effects:[],left:false,right:false,last:1,jump:0,coyote:0,grounded:true};

  function input(action) {
    const p=body[0], s=state;
    // Reserved host ABI. Only the dedicated endpoint constructs these writes; keyboard
    // manifests cannot contain JSON or this prefix. All fields are decoded before commit.
    if(action.startsWith('@scene-edit/1 ')){
      const q=JSON.parse(action.slice(14));
      if(q.round!==s.round||q.epoch!==(s.editEpoch??0)||s.phase==='won'||s.phase==='lost')throw Error('编辑指令已过期');
      // Keep the existing player and surviving foe objects. Resolve every reference before writing.
      const foes=[], links=[];
      if(q.foes){for(const row of q.foes){
        let target=null;
        for(let i=0;i<s.foes.length;i++)if((s.foes[i].id??'foe-'+(i+1))===row.id){target=s.foes[i];break;}
        foes.push(target??row);if(target)links.push([target,row]);
      }}
      if(q.player){const moved=p.x!==q.player.x||p.y!==q.player.y;
        p.x=q.player.x;p.y=q.player.y;p.vx=q.player.vx;p.vy=q.player.vy;p.face=q.player.face;
        if(moved){s.grounded=false;s.coyote=0;s.jump=0;}}
      for(const [to,row] of links){to.id=row.id;to.x=row.x;to.y=row.y;to.dir=row.dir;to.alive=row.alive;to.minX=row.minX;to.maxX=row.maxX;}
      if(q.foes)s.foes=foes;
      if(q.chest!==undefined)s.chest=q.chest;
      if(q.pickups)s.pickups=q.pickups;if(q.items)s.items=q.items;if(q.types)s.types=q.types;
      s.editSerial=q.serial;s.editEpoch=q.epoch+1;return;
    }
    if (action === 'clear') { s.left=false; s.right=false; s.jump=0; return; }
    if (action === 'restart') {
      Object.assign(p,{x:76,y:366,vx:0,vy:0,face:1});
      Object.assign(s,{phase:'ready',reason:'',steps:0,score:0,coins:0,mask:0,left:false,right:false,
        last:1,jump:0,coyote:0,grounded:true});
      s.round++; s.foes.length=0; s.effects.length=0;
      delete s.chest;
      delete s.reviveOnce;
      if(s.shots) s.shots.length=0;
      s.pickups=null;s.items=[];s.types=[];s.editEpoch=0;s.editSerial=0;delete s.broken;
      for(const [x,y,minX,maxX] of level.patrols) s.foes.push({id:'foe-'+(s.foes.length+1),x,y:y-24,dir:-1,alive:true,minX,maxX});
      return;
    }
    if (action === 'toggle') {
      if (s.phase === 'playing') { s.phase='paused'; s.left=false; s.right=false; s.jump=0; }
      else if (s.phase === 'ready' || s.phase === 'paused') s.phase='playing';
      return;
    }
    if (action === 'left-up') { s.left=false; return; }
    if (action === 'right-up') { s.right=false; return; }
    if (s.phase !== 'ready' && s.phase !== 'playing') return;
    if (action === 'fire') {
      s.phase='playing';
      const shots=s.shots??(s.shots=[]);
      const facing=s.left&&s.right?s.last:s.right?1:s.left?-1:p.face;
      if(shots.length<12) shots.push({x:p.x+(facing===1?p.w:0),y:p.y+p.h*.56,dir:facing,life:54});
      return;
    }
    if (action !== 'left-down' && action !== 'right-down' && action !== 'jump') return;
    s.phase='playing';
    if (action === 'left-down') { s.left=true; s.last=-1; }
    else if (action === 'right-down') { s.right=true; s.last=1; }
    else s.jump=7;
  }

  function tick() {
    const p=body[0], s=state;
    if (s.phase !== 'playing') return;
    // Absent means not placed yet; null means the one chest for this round burst.
    if(s.chest===undefined){
      const w=34,h=24,x=Math.max(0,Math.min(level.width-w,p.x+(p.w-w)/2));
      let y=p.y-64;
      for(const [bx,by,bw] of level.bricks)
        if(bx<x+w&&bx+bw>x&&by<p.y&&by+24>y)y=Math.max(y,by+26);
      s.chest={x,y:Math.min(y,p.y-h),w,h};
    }
    const runSpeed=5.5, gravity=.59, jumpSpeed=13.2;
    const direction=s.left&&s.right?s.last:s.right?1:s.left?-1:0;
    const target=direction*runSpeed, acceleration=direction ? .82 : .96;
    p.vx+=Math.max(-acceleration,Math.min(acceleration,target-p.vx));
    if(direction) p.face=direction;
    s.coyote=s.grounded?6:Math.max(0,s.coyote-1);
    if(s.jump>0&&s.coyote>0){p.vy=-jumpSpeed;s.jump=0;s.coyote=0;s.grounded=false;}
    else if(s.jump>0)s.jump--;

    const oldX=p.x, oldBottom=p.y+p.h;
    p.x=Math.max(0,Math.min(level.width-p.w,p.x+p.vx));
    // Bridges are bricks: each 24px tile can be knocked out from below, so every solid check is per tile.
    for(const [bx,by,bw] of level.bricks){
      for(let tx=0;tx<bw;tx+=24){
        const x=bx+tx, tw=Math.min(24,bw-tx);
        if(s.broken?.[x])continue;
        if(p.y>=by+24||p.y+p.h<=by||p.x>=x+tw||p.x+p.w<=x)continue;
        if(p.vx>0&&oldX+p.w<=x){p.x=x-p.w;p.vx=0;}
        else if(p.vx<0&&oldX>=x+tw){p.x=x+tw;p.vx=0;}
      }
    }
    const oldY=p.y;
    p.vy=Math.min(15,p.vy+gravity);p.y+=p.vy;s.grounded=false;
    if(p.vy>=0){
      let landing=Infinity;
      for(const [x,w] of level.ground)
        if(p.x+p.w>x&&p.x<x+w&&oldBottom<=level.floor&&p.y+p.h>=level.floor) landing=level.floor;
      for(const [bx,by,bw] of level.bricks){
        for(let tx=0;tx<bw;tx+=24){
          const x=bx+tx, tw=Math.min(24,bw-tx);
          if(s.broken?.[x])continue;
          if(p.x+p.w>x&&p.x<x+tw&&oldBottom<=by&&p.y+p.h>=by) landing=Math.min(landing,by);
        }
      }
      if(Number.isFinite(landing)){p.y=landing-p.h;p.vy=0;s.grounded=true;}
    }else{
      let ceiling=-Infinity,brickX=null,brickY=0,brickW=0,cx=p.x+p.w/2;
      for(const [bx,by,bw] of level.bricks){
        for(let tx=0;tx<bw;tx+=24){
          const x=bx+tx, tw=Math.min(24,bw-tx);
          if(s.broken?.[x])continue;
          if(p.x+p.w<=x||p.x>=x+tw||oldY<by+24||p.y>by+24)continue;
          const bottom=by+24;
          // A head straddling two tiles only knocks out the one under its centre.
          if(bottom>ceiling||(bottom===ceiling&&cx>=x&&cx<=x+tw)){ceiling=bottom;brickX=x;brickY=by;brickW=tw;}
        }
      }
      const chest=s.chest;let hit=null,hitIndex=-1;
      if(chest&&p.x+p.w>chest.x&&p.x<chest.x+chest.w){
        const bottom=chest.y+chest.h;
        if(oldY>=bottom&&p.y<=bottom&&bottom>=ceiling){ceiling=bottom;hit=chest;}
      }
      for(let i=0;i<(s.items?.length??0);i++){
        const c=s.items[i],bottom=c.y+24;
        if(c.type==='chest'&&p.x+p.w>c.x&&p.x<c.x+34&&oldY>=bottom&&p.y<=bottom&&bottom>ceiling){ceiling=bottom;hit=c;hitIndex=i;}
      }
      if(hit){s.effects.push({x:hit.x+17,y:hit.y+12,life:27,kind:'chest'});
        if(hitIndex<0)s.chest=null;else s.items.splice(hitIndex,1);}
      // The chest wins when both are in reach; otherwise the brick above the head turns into a coin.
      if(!hit&&brickX!==null&&cx>=brickX&&cx<=brickX+brickW){
        s.broken=s.broken??{};
        if(!s.broken[brickX]){
          s.broken[brickX]=1;
          // Switching to the dynamic pickup list keeps every uncollected coin; the knocked-out brick
          // becomes a pickup coin at its own centre instead of simply vanishing.
          if(!s.pickups){
            const kept=[];
            for(let i=0;i<level.coins.length;i++)if(!(s.mask&(1<<i)))kept.push({id:'coin-'+(i+1),x:level.coins[i][0],y:level.coins[i][1]});
            s.pickups=kept;
          }
          s.pickups.push({id:'brick-'+brickX,x:brickX+brickW/2,y:brickY+12});
          s.effects.push({x:brickX+brickW/2,y:brickY+12,life:26,kind:'brick'});
        }
      }
      if(Number.isFinite(ceiling)){p.y=ceiling;p.vy=0;}
    }
    s.steps++;
    for(let i=s.effects.length-1;i>=0;i--) if(--s.effects[i].life<=0)s.effects.splice(i,1);
    if(p.y>488){s.phase='lost';s.reason='掉进了断崖';return;}
    // Monsters are 50% bigger: 39x36 instead of 26x24, feet still on the old footline.
    const foeW=39, foeH=36, foeTop=-12;

    for(let i=0;i<s.foes.length;i++){
      const foe=s.foes[i]; if(!foe.alive)continue;
      const patrol=level.patrols[i], minX=foe.minX??patrol[2], maxX=foe.maxX??patrol[3];foe.x+=foe.dir*1.23;
      if(foe.x<minX||foe.x>maxX){foe.x=Math.max(minX,Math.min(maxX,foe.x));foe.dir=-foe.dir;}
    }
    const shots=s.shots;
    if(shots) for(let i=0;i<shots.length;){
      const shot=shots[i], from=shot.x, to=from+shot.dir*12, radius=3;
      const left=Math.min(from,to)-radius, right=Math.max(from,to)+radius;
      let nearest=Infinity, target=null;
      // Sweep the whole segment; the first solid or foe in its path absorbs the shot.
      for(const [bx,by,bw] of level.bricks){
        for(let tx=0;tx<bw;tx+=24){
          const x=bx+tx, tw=Math.min(24,bw-tx);
          if(s.broken?.[x])continue;
          if(shot.y+radius<by||shot.y-radius>by+24||right<x||left>x+tw)continue;
          nearest=Math.min(nearest,Math.max(0,shot.dir>0?x-radius-from:from-(x+tw+radius)));
        }
      }
      if(shot.y+radius>=level.floor)for(const [x,w] of level.ground){
        if(right<x||left>x+w)continue;
        nearest=Math.min(nearest,Math.max(0,shot.dir>0?x-radius-from:from-(x+w+radius)));
      }
      for(const foe of s.foes){
        if(!foe.alive||shot.y+radius<foe.y+foeTop||shot.y-radius>foe.y+24||right<foe.x||left>foe.x+foeW)continue;
        const distance=Math.max(0,shot.dir>0?foe.x-radius-from:from-(foe.x+foeW+radius));
        if(distance<nearest){nearest=distance;target=foe;}
      }
      if(Number.isFinite(nearest)){
        if(target){target.alive=false;s.score+=150;}
        s.effects.push({x:from+shot.dir*nearest,y:shot.y,life:21,kind:'shot'});
        shots.splice(i,1);
      }else if(--shot.life<=0||to<0||to>level.width){shots.splice(i,1);}
      else{shot.x=to;i++;}
    }
    for(const foe of s.foes){
      if(foe.gone)continue;
      const top=foe.y+foeTop;
      const overlap=p.x<foe.x+foeW&&p.x+p.w>foe.x&&p.y<foe.y+24&&p.y+p.h>top;
      if(!foe.alive){
        // A corpse stays stompable: the second stomp bursts it away instead of hurting the player.
        if(overlap&&p.vy>0&&oldBottom<=top+2){
          foe.gone=true;p.y=top-p.h;p.vy=-9.4;s.grounded=false;
          s.effects.push({x:foe.x+foeW/2,y:top,life:26,kind:'corpse'});
        }
        continue;
      }
      if(!overlap)continue;
      if(p.vy>0&&oldBottom<=top+2){
        foe.alive=false;p.y=top-p.h;p.vy=-9.4;s.grounded=false;s.score+=150;
        s.effects.push({x:foe.x+foeW/2,y:top,life:21,kind:'stomp'});
      }else{s.phase='lost';s.reason='撞上了巡逻栗怪';return;}
    }
    // Round-local definitions: bounded declarative contact handlers. They never run author code in the live VM.
    for(let i=(s.items?.length??0)-1;i>=0;i--){
      const item=s.items[i];if(item.type==='chest')continue;
      let def=null;for(const t of s.types)if(t.name===item.type){def=t;break;}
      if(!def||def.trigger==='none')continue;
      const horizontal=p.x+p.w>item.x&&p.x<item.x+def.w;
      const contact=def.trigger==='land'?horizontal&&p.vy>=0&&oldBottom<=item.y&&p.y+p.h>=item.y:
        horizontal&&p.y+p.h>item.y&&p.y<item.y+def.h;
      if(contact&&!item.inside){
        for(const a of def.actions){
          if(a.op==='bounce'){p.y=item.y-p.h;p.vy=-a.speed;s.grounded=false;s.coyote=0;}
          else if(a.op==='score')s.score+=a.points;
          else if(a.op==='consume')s.items.splice(i,1);
        }
      }
      item.inside=contact;
    }
    if(s.pickups){
      for(let i=s.pickups.length-1;i>=0;i--){const c=s.pickups[i];
        if(p.x<c.x+9&&p.x+p.w>c.x-9&&p.y<c.y+12&&p.y+p.h>c.y-12){s.coins++;s.score+=100;
          s.effects.push({x:c.x,y:c.y,life:21,kind:'coin'});s.pickups.splice(i,1);}}
    }else for(let i=0;i<level.coins.length;i++){
      const bit=1<<i;if(s.mask&bit)continue;
      const [x,y]=level.coins[i];
      if(p.x<x+9&&p.x+p.w>x-9&&p.y<y+12&&p.y+p.h>y-12){
        s.mask|=bit;s.coins++;s.score+=100;s.effects.push({x,y,life:21,kind:'coin'});
      }
    }
    if(p.x+p.w/2>=level.finish&&p.y<level.floor){s.phase='won';s.reason='抵达终点旗杆';}
  }

  function view() {
    const p=body[0], s=state;
    let chest=s.chest;
    // Keep view pure for the shadow preflight. Preview at the same position tick will anchor.
    if(chest===undefined&&s.phase!=='lost'&&s.phase!=='won'){
      const w=34,h=24,x=Math.max(0,Math.min(level.width-w,p.x+(p.w-w)/2));
      let y=p.y-64;
      for(const [bx,by,bw] of level.bricks)
        if(bx<x+w&&bx+bw>x&&by<p.y&&by+24>y)y=Math.max(y,by+26);
      chest={x,y:Math.min(y,p.y-h),w,h};
    }
    return {frameSchema:'platformer/flag-run@1', label, level, player:p, phase:s.phase, reason:s.reason,
      steps:s.steps, round:s.round, score:s.score, coins:s.coins, mask:s.mask, foes:s.foes,
      effects:s.effects, grounded:s.grounded, shots:s.shots??[], chest:chest??null,
      items:s.items??[],types:s.types??[],pickups:s.pickups??null,broken:s.broken??{},editor:{version:1,epoch:s.editEpoch??0,serial:s.editSerial??0}};
  }

  input('restart');
  return {tick,input,view,body,collisionBody};
}
