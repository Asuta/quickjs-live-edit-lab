// Real browser resources, keyed per mounted lane. No recurring hook in ordinary game functions.
class LiveStudio {
  constructor(vm, onChange = () => {}) {
    this.vm = vm;
    this.onChange = onChange;
    this.edition = 0;
    this.epoch = 0;
    this.lanes = [];
    this.active = 0;
    this.sequence = 0;
    this.tickets = new Map();
    this.history = [];
    this.audio = null;
    this.specs = recipes.map((_, i) => resourceSpec(i));
    this.authored = new Map();
  }
  changed() {
    this.epoch++;
    this.onChange();
  }
  receipt(kind, detail) {
    const r = { kind, revision: this.vm.revision(), edition: this.edition, detail };
    this.history.push(r);
    if (this.history.length > 40) this.history.shift();
    this.onChange();
    return r;
  }
  open(canvas, hud) {
    if (this.lanes.length >= 16) throw Error('16 lane limit');
    const id = this.lanes.length,
      label = String.fromCharCode(65 + id);
    const lane = {
      id,
      label,
      canvas,
      hud,
      events: new Map(),
      shield: null,
      gain: null,
      timer: null,
      tasks: new Map(),
      stats: { accepted: 0, ignored: 0, cancelled: 0, press: 0, release: 0 },
    };
    lane.handlers = {
      press: (e) => this.dispatch(lane, e, 'press'),
      release: (e) => this.dispatch(lane, e, 'release'),
    };
    const spec = this.specs[this.edition];
    this.validateLane(lane, spec);
    const undo = [],
      after = [];
    try {
      this.reconcile(lane, spec, 'keep-fraction', undo, after);
      if (this.vm.open(label) !== id) throw Error('lane registration mismatch');
    } catch (e) {
      for (const fn of undo.reverse()) fn();
      throw e;
    }
    this.lanes.push(lane);
    for (const fn of after) fn();
    this.changed();
    return id;
  }
  dispatch(lane, e, role) {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (e.currentTarget === window && (lane.id !== this.active || e.target !== lane.canvas)) return;
    let action = null;
    if (e.code === 'Space') action = role === 'press' ? 'down' : 'up';
    else if (role === 'press' && e.key.toLowerCase() === 'o') action = 'o';
    if (action) {
      e.preventDefault();
      lane.stats[role]++;
      this.key(lane.id, action);
    }
  }
  tick(id) {
    this.vm.tick(id);
    this.changed();
  }
  key(id, key) {
    this.vm.key(id, key);
    this.changed();
  }
  async enableAudio() {
    if (!this.audio) {
      if (!window.AudioContext) throw Error('此浏览器无 Web Audio');
      this.audio = new AudioContext();
      this.changed();
    }
    return this.audio.state;
  }
  pin(yes) {
    this.vm.pin(yes);
    this.changed();
  }
  validateLane(lane, spec) {
    if (!lane.canvas.isConnected || !lane.hud.isConnected)
      throw Error(`棋盘 ${lane.label} 的现场节点已脱离页面`);
    if (spec.gain && (!this.audio || this.audio.state === 'closed'))
      throw Error('缺少已启用的 Web Audio 能力');
  }
  target(lane, name) {
    return name === 'board' ? lane.canvas : window;
  }
  arm(id) {
    const lane = this.lanes[id];
    this.setTimer(lane, this.specs[this.edition].period, this.specs[this.edition].period);
    this.changed();
  }
  setTimer(lane, period, remaining) {
    const prev = lane.timer;
    const timer = { period, deadline: performance.now() + remaining, id: null };
    timer.id = setTimeout(
      () => {
        if (lane.timer !== timer) return;
        lane.timer = null;
        this.key(lane.id, 'pulse');
      },
      Math.max(0, remaining),
    );
    lane.timer = timer;
    if (prev) clearTimeout(prev.id);
  }
  // Owned async delivery; the body may finish after its edition is retired. Only the guarded completion mutates a lane.
  startRoute(id, delay = null, value = 1) {
    const lane = this.lanes[id],
      controller = new AbortController(),
      task = { id: ++this.sequence, accept: this.vm.revision(), controller, done: false };
    let deliver;
    const work = new Promise((resolve) => (deliver = resolve));
    task.settle = (v) => {
      if (!task.done) {
        task.done = true;
        deliver(v);
      }
    };
    controller.signal.addEventListener('abort', () => task.settle(null), { once: true });
    if (delay !== null) task.handle = setTimeout(() => task.settle(value), delay);
    task.completed = (async () => {
      const result = await work;
      clearTimeout(task.handle);
      lane.tasks.delete(task.id);
      if (controller.signal.aborted) {
        lane.stats.cancelled++;
      } else if (task.accept !== this.vm.revision()) {
        lane.stats.ignored++;
      } else {
        lane.stats.accepted++;
        this.vm.key(id, 'route:' + result);
      }
      this.changed();
      return result;
    })();
    lane.tasks.set(task.id, task);
    this.changed();
    return task.id;
  }
  async finishRoute(id, taskId, value) {
    const t = this.lanes[id].tasks.get(taskId);
    if (!t) throw Error('没有对应的在途任务');
    t.settle(value);
    return t.completed;
  }
  inspect() {
    const now = performance.now();
    return {
      edition: this.edition,
      revision: this.vm.revision(),
      epoch: this.epoch,
      mounts: this.vm.starts(),
      constructors: this.vm.spawns(),
      functions: this.vm.functions(),
      capabilities: { board: true, clock: true, audio: !!this.audio && this.audio.state !== 'closed' },
      lanes: this.lanes.map((l) => ({
        label: l.label,
        frame: this.vm.frame(l.id),
        heldFunctions: this.vm.same(l.id),
        sameObjects: this.vm.rootIdentity(l.id),
        events: [...l.events.values()].map(({ key, ...v }) => v),
        shield: !!l.shield,
        gain: !!l.gain,
        cooldown: l.timer
          ? { period: l.timer.period, remaining: Math.max(0, l.timer.deadline - now) }
          : null,
        pending: [...l.tasks.values()].map((t) => ({ id: t.id, accept: t.accept })),
        stats: { ...l.stats },
      })),
    };
  }
  validatePlan(plan, scene) {
    if (
      !plan ||
      !Array.isArray(plan.lanes) ||
      plan.lanes.length !== scene.lanes.length ||
      !['keep-fraction', 'keep-remaining', 'restart'].includes(plan.cooldown) ||
      !['discard', 'finish', 'cancel'].includes(plan.pending)
    )
      throw Error('迁移计划不完整');
    plan.lanes.forEach((row, i) => {
      if (
        !row ||
        row.id !== scene.lanes[i].label ||
        !(row.points === null || Array.isArray(row.points)) ||
        !(row.shield === null || (row.shield && Number.isInteger(row.shield.hp)))
      )
        throw Error('计划缺少对应局或字段');
    });
  }
  reconcile(lane, spec, policy, undo, after) {
    // Synchronous, reversible actions only; new handlers cannot receive external input midway through this turn.
    for (const [key, old] of lane.events) {
      const desired = spec.events.find((e) => e.action === key);
      if (desired && desired.target === old.target && desired.type === old.type) continue;
      const target = this.target(lane, old.target),
        fn = lane.handlers[key];
      target.removeEventListener(old.type, fn);
      lane.events.delete(key);
      undo.push(() => {
        target.addEventListener(old.type, fn);
        lane.events.set(key, old);
      });
    }
    for (const desired of spec.events) {
      const key = desired.action;
      if (lane.events.has(key)) continue;
      const target = this.target(lane, desired.target),
        fn = lane.handlers[key];
      target.addEventListener(desired.type, fn);
      lane.events.set(key, desired);
      undo.push(() => {
        target.removeEventListener(desired.type, fn);
        lane.events.delete(key);
      });
    }
    if (spec.shield && !lane.shield) {
      const shield = document.createElement('span');
      shield.className = 'shield';
      shield.textContent = '护盾';
      lane.hud.append(shield);
      lane.shield = shield;
      undo.push(() => {
        shield.remove();
        lane.shield = null;
      });
    }
    if (!spec.shield && lane.shield) {
      const old = lane.shield;
      old.remove();
      lane.shield = null;
      undo.push(() => {
        lane.hud.append(old);
        lane.shield = old;
      });
    }
    if (spec.gain && !lane.gain) {
      const gain = this.audio.createGain();
      gain.gain.value = 0;
      gain.connect(this.audio.destination);
      lane.gain = gain;
      undo.push(() => {
        gain.disconnect();
        lane.gain = null;
      });
    }
    if (!spec.gain && lane.gain) {
      const old = lane.gain;
      lane.gain = null;
      undo.push(() => (lane.gain = old));
      after.push(() => old.disconnect());
    }
    const old = lane.timer;
    if (old && old.period !== spec.period) {
      const now = performance.now(),
        left = Math.max(0, old.deadline - now);
      const remaining =
        policy === 'restart'
          ? spec.period
          : policy === 'keep-remaining'
            ? left
            : spec.period * Math.min(1, left / old.period);
      // Keep old native timer alive until commit; rollback restores the original handle AND deadline.
      lane.timer = null;
      try {
        this.setTimer(lane, spec.period, remaining);
      } catch (e) {
        lane.timer = old;
        throw e;
      }
      const fresh = lane.timer;
      undo.push(() => {
        clearTimeout(fresh.id);
        lane.timer = old;
      });
      after.push(() => clearTimeout(old.id));
    }
  }
  async propose(source, agent) {
    try {
      if (!source || source.includes('\0') || source.length > 65536) throw Error('源码为空或超限');
      this.vm.candidate(source);
      const id = this.specs.length;
      this.specs.push(this.specs[this.edition]);
      this.authored.set(id, { from: this.edition, source });
      return await this.preview(id, agent);
    } catch (e) {
      return this.receipt('retained', e.message);
    }
  }
  async preview(target, source) {
    try {
      const authored = this.authored.get(target);
      if (
        !Number.isInteger(target) ||
        target <= this.edition ||
        target >= this.specs.length ||
        (authored
          ? authored.from !== this.edition
          : target > this.edition + 1 && !(this.edition === 0 && target === 2))
      )
        throw Error('没有支持的版本过渡');
      const scene = this.inspect(),
        spec = this.specs[target];
      for (const l of this.lanes) this.validateLane(l, spec);
      const direct = this.vm.compatible(target) && JSON.stringify(spec) === JSON.stringify(this.specs[this.edition]);
      const plan = direct
        ? {
            lanes: scene.lanes.map((l) => ({ id: l.label, points: null, shield: null })),
            cooldown: 'keep-fraction',
            pending: 'finish',
          }
        : await runAgent(source, scene, target);
      if (scene.epoch !== this.epoch || scene.revision !== this.vm.revision())
        throw Error('预检期间现场已变化，请重新取样');
      this.validatePlan(plan, scene);
      let detail;
      try {
        detail = this.vm.prepare(scene.revision, target, plan.lanes);
      } finally {
        this.vm.abort();
      }
      const ticket = ++this.sequence;
      this.tickets.clear();
      this.tickets.set(ticket, { target, scene, plan, spec, direct });
      const result = this.receipt('prepared', {
        ticket,
        expected: scene.revision,
        treatment: direct ? 'direct' : 'migration',
        native: detail,
        proposedResources: spec,
        policy: plan.pending,
        cooldown: plan.cooldown,
        rows: plan.lanes,
      });
      return { ...result, ticket };
    } catch (e) {
      return this.receipt('retained', String(e.message || e));
    }
  }
  commit(ticket, faultLane = -1) {
    const t = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!t) return this.receipt('retained', '票据不存在或已经提交');
    const undo = [],
      after = [];
    let committed = false;
    try {
      if (t.scene.revision !== this.vm.revision() || t.scene.epoch !== this.epoch)
        throw Error('现场或版本已变化，拒绝过期票据');
      for (const l of this.lanes) this.validateLane(l, t.spec);
      this.vm.prepare(t.scene.revision, t.target, t.plan.lanes);
      for (const l of this.lanes) {
        this.reconcile(l, t.spec, t.plan.cooldown, undo, after);
        if (l.id === faultLane) throw Error('注入失败：' + l.label + ' 的宿主资源安装后');
      }
      this.vm.commit(t.scene.revision);
      committed = true;
      this.edition = t.target;
      this.epoch++;
    } catch (e) {
      if (!committed) {
        for (const f of undo.reverse()) f();
        this.vm.abort();
      }
      return this.receipt('retained', String(e.message || e));
    }
    const rev = this.vm.revision();
    for (const fn of after) fn();
    for (const l of this.lanes)
      for (const task of l.tasks.values()) {
        if (task.accept !== t.scene.revision) continue;
        if (t.plan.pending === 'finish') task.accept = rev;
        else if (t.plan.pending === 'cancel') task.controller.abort();
      }
    return this.receipt(t.direct ? 'direct' : 'migrated', {
      ticket,
      lanes: this.lanes.length,
      policy: t.plan.pending,
    });
  }
  async upgrade(target, source) {
    const result = await this.preview(target, source);
    return result.kind === 'prepared' ? this.commit(result.ticket) : result;
  }
  async close() {
    for (const l of this.lanes) {
      for (const r of l.events.values())
        this.target(l, r.target).removeEventListener(r.type, l.handlers[r.action]);
      if (l.timer) clearTimeout(l.timer.id);
      l.gain?.disconnect();
      l.shield?.remove();
      const pending = [...l.tasks.values()];
      for (const t of pending) t.controller.abort();
      await Promise.all(pending.map((t) => t.completed));
    }
    this.vm.close();
    if (this.audio) await this.audio.close();
  }
}
async function runAgent(source, scene, target) {
  if (!source || source.length > 8192) throw Error('临时脚本为空或过大');
  // Trusted local author code; worker separates references and permits termination. This is not a hostile-code sandbox.
  const url = URL.createObjectURL(
    new Blob(
      [
        `const migrate=(\n${source}\n);onmessage=e=>{try{const plan=migrate(e.data.scene,e.data.target);postMessage({plan})}catch(err){postMessage({error:String(err.message||err)})}}`,
      ],
      { type: 'text/javascript' },
    ),
  );
  let worker, timer;
  try {
    return await new Promise((resolve, reject) => {
      worker = new Worker(url);
      worker.onmessage = (e) => (e.data.error ? reject(Error(e.data.error)) : resolve(e.data.plan));
      worker.onerror = (e) => reject(Error(e.message));
      timer = setTimeout(() => reject(Error('Agent 运行超时')), 2500);
      worker.postMessage({ scene, target });
    });
  } finally {
    clearTimeout(timer);
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
