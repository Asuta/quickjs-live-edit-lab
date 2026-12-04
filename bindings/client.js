async function createLab(module, source) {
  let ex; const dv=()=>new DataView(ex.memory.buffer);
  const wasi={clock_time_get(c,_,p){dv().setBigUint64(p,BigInt(Math.floor((c===0?Date.now():performance.now())*1e6)),true);return 0},random_get(p,n){for(let i=0;i<n;i+=65536)crypto.getRandomValues(new Uint8Array(ex.memory.buffer,p+i,Math.min(65536,n-i)));return 0},fd_write(fd,iov,n,p){let len=0;for(let i=0;i<n;i++)len+=dv().getUint32(iov+i*8+4,true);dv().setUint32(p,len,true);return 0},fd_close(){return 8},fd_seek(){return 8},fd_fdstat_get(){return 8}};
  ex=(await WebAssembly.instantiate(module,{wasi_snapshot_preview1:wasi})).exports;ex._initialize();
  const enc=new TextEncoder(),dec=new TextDecoder();
  const read=p=>{const b=new Uint8Array(ex.memory.buffer);return dec.decode(b.subarray(p,b.indexOf(0,p)))};
  function pass(s,fn){if(s.includes('\0'))throw Error('NUL input');const b=enc.encode(s+'\0'),p=ex.malloc(b.length);if(!p)throw Error('out of memory');try{new Uint8Array(ex.memory.buffer,p,b.length).set(b);return fn(p)}finally{ex.free(p)}}
  if(pass(source,ex.binding_boot)!==0)throw Error('boot: '+read(ex.binding_error()));
  return {open(label){const i=pass(label,ex.binding_open);if(i<0)throw Error('open: '+read(ex.binding_error()));return i},tick(i){if(ex.advance(i)!==0)throw Error(read(ex.binding_error()))},view:i=>JSON.parse(read(ex.held_snapshot(i))),same:i=>!!ex.identities(i),starts:ex.mount_count,version:ex.binding_revision,gc:ex.binding_gc,close:ex.binding_close,
    key(i,k){const rc=pass(k,p=>ex.held_key(i,p));if(rc!==0)throw Error('held input '+rc+' '+read(ex.binding_error()))},
    applyArray(next,script,name,expected=ex.binding_revision()){const code=pass(next,s=>pass(name,n=>pass(script,m=>ex.migrate_array_binding(expected,s,n,m))));return {code,detail:read(ex.binding_error()),version:ex.binding_revision()}},
    apply(next,script,name='energy',expected=ex.binding_revision()){const code=pass(next,s=>pass(name,n=>pass(script,m=>ex.migrate_binding(expected,s,n,m))));return {code,detail:read(ex.binding_error()),version:ex.binding_revision()}}};
}
