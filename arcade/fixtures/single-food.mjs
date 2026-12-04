// 果园蛇巡 / 普通 QuickJS 游戏模块。编辑 tick、input、view 的函数体后保存即可试验。
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  const width = 18, height = 18, initial = 9 * width + 5;
  const body = [initial, initial - 1, initial - 2], collisionBody = body, turns = [];
  let direction = 1, food = initial + 2, points = 0, eaten = 0, steps = 0, round = 1;
  let phase = 'ready', reason = '';
  function input(action) {
    if (action === 'restart' && (phase === 'lost' || phase === 'won' || phase === 'paused')) {
      body.splice(0, body.length, initial, initial - 1, initial - 2); turns.length = 0;
      direction = 1; food = initial + 2; points = eaten = steps = 0; reason = ''; round++; phase = 'ready'; return;
    }
    if (action === 'toggle') {
      if (phase === 'ready' || phase === 'paused') phase = 'playing';
      else if (phase === 'playing') phase = 'paused';
      return;
    }
    if (phase !== 'playing' && phase !== 'ready') return;
    const next = ['up', 'right', 'down', 'left'].indexOf(action);
    if (next === -1) return;
    const last = turns.length ? turns[turns.length - 1] : direction;
    if (next === (last + 2) % 4) return;
    if (phase === 'ready') phase = 'playing';
    if (next !== last && turns.length < 2) turns.push(next);
  }
  function tick() {
    if (phase !== 'playing') return;
    if (turns.length) direction = turns.shift();
    const head = body[0];
    let x = head % width + [0, 1, 0, -1][direction];
    let y = Math.floor(head / width) + [-1, 0, 1, 0][direction];
    const wrapWalls = true; // 上下互通；左右始终是实体围栏。
    if (wrapWalls) y = (y + height) % height;
    if (x < 0 || y < 0 || x >= width || y >= height) { phase = 'lost'; reason = '撞到了围栏'; return; }
    const cell = y * width + x, growing = cell === food, occupied = collisionBody.indexOf(cell);
    if (occupied >= 0 && (growing || occupied !== body.length - 1)) { phase = 'lost'; reason = '碰到了自己'; return; }
    body.unshift(cell); steps++;
    if (!growing) { body.pop(); return; }
    points += 10; // 现场实验 2：改奖励，只影响下一颗果实。
    eaten++;
    const free = width * height - body.length;
    if (free === 0) { food = -1; phase = 'won'; reason = '收集了整个果园'; return; }
    let pick = Math.floor(Math.random() * free);
    for (let i = 0; i < width * height; i++) if (!body.includes(i) && pick-- === 0) { food = i; break; }
  }
  function view() {
    return { frameSchema:'orchard/food@1', label, width, height, body, direction, turns, food, score:points, eaten, steps, phase, reason, round,
      speed: Math.max(95, 260 - Math.floor(eaten / 3) * 18) };
  }
  return { tick, input, view, body, collisionBody };
}
