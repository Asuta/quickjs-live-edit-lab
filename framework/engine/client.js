async function createEngine(wasm, modules, {shadow = false} = {}) {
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
  const installed = await WebAssembly.instantiate(wasm, { wasi_snapshot_preview1: wasi });
  ex = (installed.instance ?? installed).exports;
  ex._initialize();
  const enc = new TextEncoder(),
    dec = new TextDecoder();
  function text(p) {
    const bytes = new Uint8Array(ex.memory.buffer);
    return dec.decode(bytes.subarray(p, bytes.indexOf(0, p)));
  }
  function string(s, call) {
    if (typeof s !== 'string' || s.includes('\0')) throw Error('expected NUL-free string');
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
  if (shadow && (!ex.arcade_shadow_begin || !ex.arcade_shadow_exhausted))
    throw Error('WASM lacks bounded shadow execution');
  function run(hook, call) {
    if (!shadow) return call();
    check(ex.arcade_shadow_begin());
    let result;
    const exhausted = `shadow ${hook}: execution budget exhausted`;
    try { result = call(); }
    catch (error) {
      if (ex.arcade_shadow_exhausted()) throw Error(`${exhausted}\n${error.message}`);
      throw error;
    }
    if (ex.arcade_shadow_exhausted()) throw Error(exhausted);
    return result;
  }
  function painterHandle(result) {
    const id = check(result);
    let disposed = false;
    return {
      draw(frame, surface) {
        if (disposed) throw Error('renderer disposed');
        return string(JSON.stringify({frame, surface}), p => {
          const out = ex.arcade_paint_draw(id, p);
          if (!out) throw Error(text(ex.binding_error()));
          return JSON.parse(text(out));
        });
      },
      close() {
        if (!disposed) { ex.arcade_paint_drop(id); disposed = true; }
      },
    };
  }
  function snapshot(id) {
    const p=(ex.held_snapshot_checked ?? ex.held_snapshot)(id);
    if (!p) throw Error(text(ex.binding_error()));
    const f=JSON.parse(text(p));
    if (shadow && f===null) throw Error(text(ex.binding_error()) || 'shadow view returned null');
    return f;
  }
  check(ex.studio_init());
  let gameFile;
  try {
    for (const m of modules) {
      if (m.plainGame || m.game) gameFile ??= m.file;
      run('module',()=>check(string(m.file, (f) =>
        string(m.source, (s) => ex.studio_module(f, s, m.plainGame ? 3 : m.game ? 1 : 0, m.coordinates ? 1 : 0)))));
    }
    check(ex.studio_start(0));
  } catch (e) { ex.studio_close(); throw e; }
  let serial = 0;
  return {
    shadowBudgeted: !!shadow,
    migrationProtocol: ex.arcade_migration_protocol?.() ?? 0,
    candidate(source) {
      const file = `${gameFile}?revision=${++serial}`;
      return check(
        string(enc.encode(file).length <= 128 ? file : `author-${serial}.mjs`, (f) =>
          string(source, (s) => ex.studio_module(f, s, 2, 0)),
        ),
      );
    },
    newPainter(source) { return painterHandle(string(source, ex.arcade_paint_open)); },
    newMigrationPlanner: ex.arcade_migration_open && ((policy, file, adapter) => painterHandle(
      string(policy, p => string(file, f => string(adapter, a => ex.arcade_migration_open(p, f, a)))))),
    preparedViewData(id){const n=check(ex.arcade_export_view(id));return new Uint8Array(ex.memory.buffer,ex.arcade_copy_buffer(),n).slice()},
    projectView(id,bytes){
      if (!shadow) throw Error('projection requires a disposable bounded shadow');
      if (bytes.length>65536) throw Error('capture limit');
      return run('projected view',()=>{
        new Uint8Array(ex.memory.buffer,ex.arcade_copy_buffer(),bytes.length).set(bytes);
        check(ex.arcade_import_shadow_view(id,bytes.length));return snapshot(id);
      });
    },
    open: (label) => run('open',()=>check(string(label, ex.studio_open))),
    frame: (id) => run('view',()=>snapshot(id)),
    same: (id) => !!ex.identities(id),
    rootIdentity: (id) => !!ex.studio_root_identity(id),
    compatible: (target) => !!ex.studio_direct_compatible(target),
    starts: ex.mount_count,
    functions: () => JSON.parse(text(ex.studio_functions())),
    spawns: ex.studio_spawns,
    revision: ex.binding_revision,
    tick: (id) => run('tick',()=>check(ex.advance(id))),
    key: (id, k) => run('input',()=>check(string(k, (p) => ex.held_key(id, p)))),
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
