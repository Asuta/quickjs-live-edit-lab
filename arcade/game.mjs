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
    if (action === 'fire') {
      if (phase !== 'playing') return;
      // Upgrade the retained cell lazily. Old rounds contain a scalar or an apple list.
      if (!food?.shots) food = { apples:Array.isArray(food) ? food : food < 0 ? [] : [food], shots:[] };
      if (food.shots.length < 24) food.shots.push({cell:body[0], dir:direction, life:9});
      return;
    }
    if (action === 'key:n') {
      // Reuse the existing food cell so no new captured variable or helper function is needed.
      if (!food || Array.isArray(food) || typeof food !== 'object') food = { apples:Array.isArray(food) ? food : food < 0 ? [] : [food], shots:[] };
      if (typeof food.palette !== 'number') food.palette = 0;
      food.palette = (food.palette + 1) % 3;
      return;
    }
    if (action === 'key:i' || action === 'key:p') {
      if (phase !== 'playing' || body.length < 2) return;
      // The new head must move away from its own neck, even on a bend or across a board seam.
      const tail = body[body.length - 1], neck = body[body.length - 2];
      const tx = tail % width, ty = Math.floor(tail / width);
      const nx = neck % width, ny = Math.floor(neck / width);
      const dx = (tx - nx + width) % width, dy = (ty - ny + height) % height;
      const reverse = ty === ny && dx === 1 ? 1 : ty === ny && dx === width - 1 ? 3
        : tx === nx && dy === 1 ? 2 : tx === nx && dy === height - 1 ? 0 : -1;
      if (reverse === -1) return;
      body.reverse(); // Keep the shared snake-body array, just swap its two ends.
      direction = reverse;
      turns.length = 0; // Turns queued for the old head no longer apply.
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
    // Hit-stop: the host schedules the next tick from view().speed, so a short 16ms window
    // turns the eat burst into ~10 real frames instead of one per normal move.
    if (food?.bang > 0) { food.bang--; return; }
    if (food?.shots?.length) {
      for (let i=food.shots.length-1;i>=0;i--) {
        const shot=food.shots[i];
        if (typeof shot.life !== 'number') shot.life = 10; // In-flight shots from the old rule get a fresh, explicit lifetime.
        shot.life--;
        if (shot.life <= 0) { food.shots.splice(i,1); continue; }
        const sx = (shot.cell % width + 2 * [0,1,0,-1][shot.dir] + width) % width;
        const sy = (Math.floor(shot.cell / width) + 2 * [-1,0,1,0][shot.dir] + height) % height;
        shot.cell = sy * width + sx;
      }
    }
    if (turns.length) direction = turns.shift();
    const head = body[0];
    let x = head % width + [0, 1, 0, -1][direction];
    let y = Math.floor(head / width) + [-1, 0, 1, 0][direction];
    const wrapWalls = true; // 上下、左右边缘分别相通。
    if (wrapWalls) {
      x = (x + width) % width;
      y = (y + height) % height;
    }
    if (x < 0 || y < 0 || x >= width || y >= height) { phase = 'lost'; reason = '撞到了围栏'; return; }
    const cell = y * width + x;
    // Old live rounds store their single apple as a cell number. Keep its exact position until eaten.
    const apples = food?.apples ?? (Array.isArray(food) ? food : [food]);
    const at = apples.indexOf(cell), growing = at >= 0, occupied = collisionBody.indexOf(cell);
    if (occupied >= 0 && (growing || occupied !== body.length - 1)) { phase = 'lost'; reason = '碰到了自己'; return; }
    body.unshift(cell); steps++;
    if (!growing) { body.pop(); return; }
    points += 10; // 现场实验 2：改奖励，只影响下一颗果实。
    eaten++;
    apples.splice(at, 1);
    if (!food || Array.isArray(food) || typeof food !== 'object') food = { apples, shots: [] };
    food.bang = 8; food.bangAt = cell; // 8 short ticks (~0.28s at the host's 35ms floor) of smooth burst.
    food.bangStyle = Math.floor(Math.random() * 4); // The game picks the burst variant; the painter only draws it.
    if (body.length === width * height) { phase = 'won'; reason = '收集了整个果园'; return; }
    if (apples.length > 0) return; // 这一批果子还没吃完，留在原地，不补货。
    const occupiedCells = new Set(body), empty = [];
    for (let i = 0; i < width * height; i++) if (!occupiedCells.has(i)) empty.push(i);
    for (let n = 0; n < 3 && empty.length; n++) {
      const pick = Math.floor(Math.random() * empty.length);
      apples.push(empty[pick]); empty[pick] = empty[empty.length - 1]; empty.pop();
    }
  }
  function view() {
    const foods = food?.apples ?? (Array.isArray(food) ? food : food < 0 ? [] : [food]);
    return { shots:food?.shots ?? [], palette:food?.palette ?? 0, bang:food?.bang ?? 0, bangStyle:typeof food?.bangStyle==='number' ? food.bangStyle : 0, bangAt:typeof food?.bangAt==='number' ? food.bangAt : -1, frameSchema:'orchard/foods@1', label, width, height, body, direction, turns, food:foods[0] ?? -1, foods, score:points, eaten, steps, phase, reason, round,
      speed: food?.bang > 0 ? 35 : Math.max(95, 260 - Math.floor(eaten / 3) * 18) };
  }
  return { tick, input, view, body, collisionBody };
}
