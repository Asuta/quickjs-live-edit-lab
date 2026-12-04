async function createEngine(wasm, modules) {
  let ex;
  const dv = () => new DataView(ex.memory.buffer);
  const wasi = {
    clock_time_get(clock, precision, p) {
      dv().setBigUint64(
        p,
        BigInt(Math.trunc((clock === 0 ? Date.now() : performance.now()) * 1e6)),
        true,
      );
      return 0;
    },
    random_get(p, n) {
      for (let i = 0; i < n; i += 65536)
        crypto.getRandomValues(new Uint8Array(ex.memory.buffer, p + i, Math.min(65536, n - i)));
      return 0;
    },
    fd_write(fd, v, n, out) {
      let len = 0;
      for (let i = 0; i < n; i++) len += dv().getUint32(v + i * 8 + 4, true);
      dv().setUint32(out, len, true);
      return 0;
    },
    fd_close() {
      return 8;
    },
    fd_seek() {
      return 8;
    },
    fd_fdstat_get() {
      return 8;
    },
  };
  ex = (await WebAssembly.instantiate(wasm, { wasi_snapshot_preview1: wasi })).instance.exports;
  ex._initialize();
  const enc = new TextEncoder(),
    dec = new TextDecoder();
  function text(p) {
    const bytes = new Uint8Array(ex.memory.buffer);
    return dec.decode(bytes.subarray(p, bytes.indexOf(0, p)));
  }
  function string(s, call) {
    const bytes = enc.encode(s + '\0'),
      p = ex.malloc(bytes.length);
    if (!p) throw Error('WASM allocation');
    try {
      new Uint8Array(ex.memory.buffer, p, bytes.length).set(bytes);
      return call(p);
    } finally {
      ex.free(p);
    }
  }
  const check = (rc) => {
    if (rc < 0) throw Error(text(ex.binding_error()));
    return rc;
  };
  check(ex.studio_init());
  for (const m of modules)
    check(
      string(m.file, (f) =>
        string(m.source, (s) => ex.studio_module(f, s, m.plainGame ? 3 : m.game ? 1 : 0, m.coordinates ? 1 : 0)),
      ),
    );
  check(ex.studio_start(0));
  let serial = 0;
  return {
    candidate(source) {
      return check(
        string('author-' + ++serial + '.mjs', (f) =>
          string(source, (s) => ex.studio_module(f, s, 2, 0)),
        ),
      );
    },
    newPainter(source) {
      const id=check(string(source,ex.arcade_paint_open));let disposed=false;
      return {draw(frame,surface){if(disposed)throw Error('renderer disposed');return string(JSON.stringify({frame,surface}),p=>{const out=ex.arcade_paint_draw(id,p);if(!out)throw Error(text(ex.binding_error()));return JSON.parse(text(out))})},close(){if(!disposed){ex.arcade_paint_drop(id);disposed=true}}};
    },
    preparedViewData(id){const n=check(ex.arcade_export_view(id));return new Uint8Array(ex.memory.buffer,ex.arcade_copy_buffer(),n).slice()},
    projectView(id,bytes){if(bytes.length>65536)throw Error('capture limit');new Uint8Array(ex.memory.buffer,ex.arcade_copy_buffer(),bytes.length).set(bytes);check(ex.arcade_import_shadow_view(id,bytes.length));const f=JSON.parse(text(ex.held_snapshot(id)));if(!f)throw Error(text(ex.binding_error()));return f},
    open: (label) => check(string(label, ex.studio_open)),
    frame: (id) => JSON.parse(text(ex.held_snapshot(id))),
    same: (id) => !!ex.identities(id),
    rootIdentity: (id) => !!ex.studio_root_identity(id),
    compatible: (target) => !!ex.studio_direct_compatible(target),
    starts: ex.mount_count,
    functions: () => JSON.parse(text(ex.studio_functions())),
    spawns: ex.studio_spawns,
    revision: ex.binding_revision,
    tick: (id) => check(ex.advance(id)),
    key: (id, k) => check(string(k, (p) => ex.held_key(id, p))),
    gc: ex.binding_gc,
    prepare(expected, target, rows) {
      check(string(JSON.stringify(rows), (s) => ex.studio_prepare(expected, target, s)));
      return text(ex.binding_error());
    },
    commit: (v) => check(ex.studio_commit(v)),
    abort: ex.studio_abort,
    pin: (v) => check(ex.studio_pin_helper(v === 'classMethod' ? 2 : v ? 1 : 0)),
    close: ex.studio_close,
  };
}
