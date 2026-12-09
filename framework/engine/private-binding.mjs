// Opt-in single-module adapter. Use private-binding.wasm, NOT the standard transaction engine.
export async function createPrivateBinding(wasm, source) {
  let ex, closed = false;
  const dv = () => new DataView(ex.memory.buffer);
  const wasi = {
    clock_time_get(clock, _, p) {
      dv().setBigUint64(p, BigInt(Math.trunc((clock === 0 ? Date.now() : performance.now()) * 1e6)), true);
      return 0;
    },
    random_get(p,n) {
      for (let i=0;i<n;i+=65536) crypto.getRandomValues(new Uint8Array(ex.memory.buffer,p+i,Math.min(65536,n-i)));
      return 0;
    },
    fd_write(fd, v, n, out) {
      let bytes=0; for(let i=0;i<n;i++) bytes+=dv().getUint32(v+i*8+4,true);
      dv().setUint32(out,bytes,true); return 0;
    },
    fd_close: () => 8, fd_seek: () => 8, fd_fdstat_get: () => 8,
  };
  const installed = await WebAssembly.instantiate(wasm, {wasi_snapshot_preview1:wasi});
  ex = (installed.instance ?? installed).exports;
  ex._initialize();
  const encoder=new TextEncoder(), decoder=new TextDecoder();
  function guard() { if(closed) throw Error('private binding realm closed'); }
  function text(p) {
    const bytes=new Uint8Array(ex.memory.buffer);
    return decoder.decode(bytes.subarray(p,bytes.indexOf(0,p)));
  }
  function pass(s,fn) {
    guard(); if(typeof s!=='string'||s.includes('\0')) throw Error('expected NUL-free string');
    const bytes=encoder.encode(s+'\0'), p=ex.malloc(bytes.length);
    if(!p) throw Error('WASM allocation');
    try { new Uint8Array(ex.memory.buffer,p,bytes.length).set(bytes); return fn(p); }
    finally { ex.free(p); }
  }
  function checked(n) { if(n<0) throw Error(text(ex.binding_error())); return n; }
  function receipt(code) {return {code,detail:text(ex.binding_error()),version:ex.binding_revision()};}
  function apply(op,next,script,name,expected) {
    return receipt(pass(next,s=>pass(name,n=>pass(script,m=>op(expected??ex.binding_revision(),s,n,m)))));
  }
  checked(pass(source,ex.binding_boot));
  return {
    open: label => checked(pass(label,ex.binding_open)),
    tick(i) { guard(); checked(ex.advance(i)); },
    view(i) {
      guard();
      const p=(ex.held_snapshot_checked ?? ex.held_snapshot)(i);
      if(!p) throw Error(text(ex.binding_error()));
      return JSON.parse(text(p));
    },
    key(i,key) { checked(pass(key,p=>ex.held_key(i,p))); },
    same(i) { guard(); return !!ex.identities(i); },
    starts() { guard(); return ex.mount_count(); },
    version() { guard(); return ex.binding_revision(); },
    gc() { guard(); ex.binding_gc(); },
    // Strict, layout-compatible live bytecode updates (does not evaluate candidate top-level code).
    patch(next,expected) { return receipt(pass(next,s=>ex.binding_patch(expected??ex.binding_revision(),s))); },
    // Add exactly one captured direct-body `let` to each exited factory activation.
    apply(next,script,name='energy',expected) { return apply(ex.migrate_binding,next,script,name,expected); },
    applyArray(next,script,name,expected) { return apply(ex.migrate_array_binding,next,script,name,expected); },
    // Compatibility adapter only: bounded CAS of state.passes, not general state migration.
    grant(i,expected,value) {
      guard();
      // Preserve the invalid-argument code rather than letting the WASM i32 ABI coerce inputs.
      if (!Number.isInteger(i) || i < 0 || i > 0x7fffffff ||
          !Number.isInteger(expected) || expected < -0x80000000 || expected > 0x7fffffff ||
          !Number.isInteger(value) || value < 0 || value > 99) return -1;
      return ex.grant(i,expected,value);
    },
    close() { if(!closed) { ex.binding_close(); closed=true; } },
  };
}
