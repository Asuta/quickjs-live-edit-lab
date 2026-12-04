import {createServer} from 'node:http';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';import {createHash} from 'node:crypto';
const base=path.dirname(fileURLToPath(import.meta.url)), uuid=/^[0-9a-f-]{36}$/i;
export async function serve({port=4387,gameFile=path.join(base,'game.js')}={}){
  const peers=new Map(), receipts=new Map();let timer,last;const assets={'/':['index.html','text/html; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/guest.js':['guest.js','text/javascript; charset=utf-8'],'/player.js':['player.js','text/javascript; charset=utf-8'],'/snake.wasm':['../build/snake.wasm','application/wasm']};
  function packet(){const source=fs.readFileSync(gameFile,'utf8');if(!source.trim()||Buffer.byteLength(source)>65536)throw Error('源码为空或过大');return {source,rev:createHash('sha256').update(source).digest('hex').slice(0,12)}}
  const emit=(res,p)=>res.write(`data: ${JSON.stringify(p)}\n\n`);
  function publish(){try{const next=packet();if(last.rev!==next.rev){last=next;for(const res of peers.values())emit(res,last);console.log('玩法版本',last.rev)}}catch(e){console.warn('未广播',e.message)}}
  last=packet();const watcher=fs.watch(path.dirname(gameFile),(_,file)=>{if(!file||file===path.basename(gameFile)){clearTimeout(timer);timer=setTimeout(publish,120)}});
  const themes=fs.watch(base,(_,file)=>{if(file==='style.css')for(const res of peers.values())res.write(`event: theme\ndata: ${Date.now()}\n\n`)});
  const heartbeat=setInterval(()=>{for(const res of peers.values())res.write(': keep-alive\n\n')},15000);heartbeat.unref();
  const server=createServer(async(req,res)=>{try{
    const host=req.headers.host,origin=`http://${host}`;if(!host||!['127.0.0.1:'+server.address().port,'localhost:'+server.address().port].includes(host)){res.writeHead(403).end();return}
    const u=new URL(req.url,origin);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method==='GET'&&Object.hasOwn(assets,u.pathname)){const [f,type]=assets[u.pathname];res.setHeader('Content-Type',type);res.end(fs.readFileSync(path.join(base,f)));return}
    if(req.method==='GET'&&u.pathname==='/events'){const id=u.searchParams.get('id');if(!uuid.test(id)||peers.size>=64){res.writeHead(400).end();return}res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});peers.get(id)?.end();peers.set(id,res);emit(res,last);res.on('close',()=>{if(peers.get(id)===res){peers.delete(id);receipts.delete(id)}});return}
    if(req.method==='POST'&&u.pathname==='/ack'){if(req.headers.origin!==origin||req.headers['content-type']!=='application/json'){res.writeHead(403).end();return}let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1500){res.writeHead(413).end();return}}const a=JSON.parse(raw);if(!peers.has(a.id)||!['loaded','applied','retained','unchanged','error'].includes(a.result)){res.writeHead(400).end();return}receipts.set(a.id,{id:a.id,offered:String(a.offered).slice(0,12),applied:String(a.applied).slice(0,12),result:a.result,detail:String(a.detail).slice(0,160),score:Number(a.score),steps:Number(a.steps),sameTick:a.sameTick===true,at:new Date().toISOString()});res.writeHead(204).end();return}
    if(req.method==='GET'&&u.pathname==='/status'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({sourceRevision:last.rev,connected:peers.size,receipts:[...receipts.values()]}));return}
    res.writeHead(404).end();
  }catch(e){if(!res.headersSent)res.writeHead(400);res.end()}});
  const cleanup=()=>{clearTimeout(timer);clearInterval(heartbeat);watcher.close();themes.close();for(const p of peers.values())p.end();peers.clear()};
  try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok)})}catch(e){cleanup();throw e}
  return {url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(ok=>{cleanup();server.close(ok);server.closeAllConnections()})};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const app=await serve();console.log('贪吃蛇现场试玩：'+app.url);process.once('SIGINT',()=>app.close());process.once('SIGTERM',()=>app.close())}
