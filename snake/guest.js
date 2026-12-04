export async function guest() {
  let ex;
  const dv=()=>new DataView(ex.memory.buffer);
  const wasi={
    clock_time_get(clock,prec,out){dv().setBigUint64(out,BigInt(Math.trunc((clock===0?Date.now():performance.now())*1e6)),true);return 0},
    random_get(ptr,n){const bytes=new Uint8Array(ex.memory.buffer,ptr,n);for(let i=0;i<n;i+=65536)crypto.getRandomValues(bytes.subarray(i,i+65536));return 0},
    fd_write(fd,iov,n,out){let len=0;for(let i=0;i<n;i++)len+=dv().getUint32(iov+i*8+4,true);dv().setUint32(out,len,true);return 0},fd_close(){return 8},fd_seek(){return 8},fd_fdstat_get(){return 8}
  };
  const response=await fetch('/snake.wasm'); if(!response.ok)throw Error('无法取得 WASM 引擎');
  ex=(await WebAssembly.instantiateStreaming(response,{wasi_snapshot_preview1:wasi})).instance.exports;ex._initialize();
  const enc=new TextEncoder(),dec=new TextDecoder();
  function send(s,fn){const b=enc.encode(s+'\0'),p=ex.malloc(b.length);if(!p)throw Error('内存不足');try{new Uint8Array(ex.memory.buffer,p,b.length).set(b);return fn(p)}finally{ex.free(p)}}
  function str(p){const b=new Uint8Array(ex.memory.buffer);return dec.decode(b.subarray(p,b.indexOf(0,p)))}
  function check(rc){if(rc<0)throw Error(str(ex.lab_error())||'引擎调用失败');return rc}
  let id;return {boot(src){check(send(src,ex.boot));id=check(send('snake',ex.open_game))},patch(src){return send(src,ex.patch_game)},error:()=>str(ex.lab_error()),tick(){check(ex.advance(id))},input(a){check(send(a,p=>ex.snake_input(id,p)))},view:()=>JSON.parse(str(ex.snapshot(id))),same:()=>!!ex.same_callback(id)};
}
