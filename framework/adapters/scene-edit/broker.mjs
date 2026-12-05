import {randomUUID,createHash} from 'node:crypto';
import {isUUID,operationId} from './uuid.mjs';

// Loopback-only, no persistence, no broadcast, no redelivery. After uncertain delivery
// the caller asks for the receipt by the SAME id; never issue an automatic second mutation.
export function createEditBroker(){
  const generation=randomUUID(), peers=new Map(), ledger=new Map(),stored=[];let payloadBytes=0;
  // Bound response bodies independently of dedup tombstones. An expired body is not a missing write.
  function save(r,receipt){r.status=receipt.status;r.receipt=receipt;r.final=true;
    const n=Buffer.byteLength(JSON.stringify(receipt));payloadBytes+=n;stored.push([r,n]);
    while(payloadBytes>8*1024*1024){const [old,bytes]=stored.shift();old.receipt={status:old.status,detail:'回执正文已过期；指令不会重发'};payloadBytes-=bytes;}}
  const send=(res,data)=>res.write(`data: ${JSON.stringify(data)}\n\n`);
  const reply=(res,status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
  async function body(req,max){let length=0;const b=[];for await(const chunk of req){if((length+=chunk.length)>max)throw Error('请求超限');b.push(chunk);}return JSON.parse(Buffer.concat(b).toString('utf8'));}
  function trim(){const now=Date.now();for(const [id,p] of peers)if(!p.res&&now-p.at>300000)peers.delete(id);
    for(const r of ledger.values())if(r.status==='sent'&&r.expires<now)r.status='unknown';}
  const pulse=setInterval(()=>{trim();for(const p of peers.values())if(p.res&&!p.res.destroyed)p.res.write(': keepalive\n\n');},12000);pulse.unref();
  return {generation,close(){clearInterval(pulse);for(const p of peers.values())p.res?.end();},async route(req,res,origin){
    const u=new URL(req.url,origin),path=u.pathname;
    if(!path.startsWith('/edit/'))return false;
    try{
      trim();
      if(req.headers['sec-fetch-site']==='cross-site'){reply(res,403,{error:'只接受本机同源请求'});return true;}
      if(path==='/edit/events'&&req.method==='GET'){
        const id=u.searchParams.get('session'),secret=u.searchParams.get('key');
        if(!isUUID(id)||!isUUID(secret))throw Error('页面身份无效');
        let p=peers.get(id);
        if(p&&p.secret!==secret)throw Error('页面身份不匹配');
        if(!p){if(peers.size>=48)throw Error('连接数已满');peers.set(id,p={secret,at:Date.now(),res:null});}
        p.res?.end();p.res=res;p.at=Date.now();res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});
        send(res,{kind:'hello',generation});res.once('close',()=>{if(p.res===res){p.res=null;p.at=Date.now();}});return true;
      }
      // For browsers this custom header forces preflight for cross-origin requests. No CORS opt-in.
      if(req.headers['x-scene-edit']!=='1'){reply(res,403,{error:'缺少本地现场通道标记'});return true;}
      if(req.method==='GET'&&path==='/edit/sessions'){
        reply(res,200,{generation,sessions:[...peers].filter(([,p])=>p.res).map(([session])=>({session}))});return true;
      }
      if(req.method==='GET'&&path==='/edit/result'){
        const r=ledger.get(operationId(u.searchParams.get('id')));
        if(u.searchParams.get('generation')!==generation){reply(res,409,{error:'服务已换代，旧回执不可用；不要重发'});return true;}
        reply(res,r?200:404,r?{id:r.id,session:r.session,status:r.status,receipt:r.receipt}: {error:'此代没有该指令'});return true;
      }
      if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')){reply(res,405,{error:'只接受 JSON POST'});return true;}
      if(path==='/edit/request'){
        const q=await body(req,16384);q.id=operationId(q.id);
        if(q.generation!==generation||!q.id||!isUUID(q.session))throw Error('服务代次或会话/指令 ID 不匹配');
        if(!['inspect','apply','preview'].includes(q.kind))throw Error('未知指令');
        if(q.kind!=='inspect'){
          if(!Number.isSafeInteger(q.round)||q.round<1||typeof q.bundle!=='string'||!/^\w{16}$/.test(q.bundle))throw Error('须显式指定现场 round 和 bundle');
          if((Array.isArray(q.ops)?1:0)+(typeof q.plan==='string'?1:0)!==1||typeof q.plan==='string'&&(Buffer.byteLength(q.plan)>8192||q.plan.includes('\0')))throw Error('提供 ops 或同步 plan 函数（二选一）');
        }
        const digest=createHash('sha256').update(JSON.stringify(q)).digest('hex');let r=ledger.get(q.id);
        if(r){if(r.digest!==digest)throw Error('指令 ID 已用于不同内容');reply(res,200,{id:r.id,status:r.status,receipt:r.receipt});return true;}
        const p=peers.get(q.session);if(!p?.res||p.res.destroyed)throw Error('目标页面未连接，不排队、不广播');
        // Keep id tombstones throughout this server generation. Fail closed rather than forgetting ids.
        if(ledger.size>=8192)throw Error('本代指令账本已满');if(p.res.writableLength>65536)throw Error('目标连接不畅，未发送');
        r={id:q.id,session:q.session,kind:q.kind,digest,status:'sent',expires:Date.now()+12000};ledger.set(q.id,r);
        send(p.res,{...q,expires:r.expires});reply(res,202,{id:r.id,status:r.status,expires:r.expires});return true;
      }
      if(path==='/edit/ack'){
        const a=await body(req,65536),r=ledger.get(operationId(a.id)),p=peers.get(a.session);
        if(!p||p.secret!==a.key||!r||a.generation!==generation||r.session!==a.session||!a.receipt)throw Error('回执身份不匹配');
        const k=a.receipt.status;if(!['inspected','previewed','applied','retained','unknown'].includes(k)||
          !['retained','unknown',({inspect:'inspected',apply:'applied',preview:'previewed'})[r.kind]].includes(k))throw Error('回执类型不匹配');
        if(!r.final)save(r,a.receipt);reply(res,200,{ok:true});return true;
      }
      reply(res,404,{error:'no such route'});
    }catch(e){if(!res.headersSent)reply(res,400,{error:e.message});else res.end();}return true;
  }};
}
