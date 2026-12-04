// Author's plain ES module. Board positions are encoded as row * width + column.
export function startGame(label) {
  const side = 18;
  const state = { label, body: [], dir: 1, turns: [], food: -1, score: 0, steps: 0, status: 'ready', message: '' };

  function reset() {
    const head = 9 * side + 8;
    state.body = [head, head - 1, head - 2];
    state.dir = 1; state.turns.length = 0; state.food = head + 3;
    state.score = 0; state.steps = 0; state.status = 'ready'; state.message = ''; state.droppings = [];
  }
  function placeFood() {
    const empty = [];
    for (let i = 0; i < side * side; i++) if (state.body.indexOf(i) < 0) empty.push(i);
    return empty.length ? empty[Math.floor(Math.random() * empty.length)] : -1;
  }
  function input(action) {
    if (action === 'reset') { reset(); return; }
    if (action === 'pause') { if (state.status === 'running') state.status = 'paused'; return; }
    if (action === 'toggle') {
      if (state.status === 'running') state.status = 'paused';
      else if (state.status === 'ready' || state.status === 'paused') state.status = 'running';
      return;
    }
    if (action === 'key:o') {
      if (state.status === 'lost' || state.status === 'won') return;
      const piles = state.droppings ??= []; // Existing instances did not run the new reset().
      const tail = state.body[state.body.length - 1];
      if (!piles.includes(tail)) {
        if (piles.length === 32) piles.shift();
        piles.push(tail);
      }
      return;
    }
    const d = ['up', 'right', 'down', 'left'].indexOf(action);
    if (d < 0 || (state.status !== 'running' && state.status !== 'ready')) return;
    const previous = state.turns.length ? state.turns[state.turns.length - 1] : state.dir;
    if (d === (previous + 2) % 4 || state.turns.length >= 2) return;
    if (d !== previous) state.turns.push(d);
    state.status = 'running';
  }
  function tick() {
    if (state.status !== 'running') return;
    if (state.turns.length) state.dir = state.turns.shift();
    const head = state.body[0];
    const x = (head % side + [0, 1, 0, -1][state.dir] + side) % side;
    const y = (Math.floor(head / side) + [-1, 0, 1, 0][state.dir] + side) % side;
    const next = y * side + x, growing = next === state.food;
    const occupied = state.body.indexOf(next);
    if (occupied >= 0 && (growing || occupied !== state.body.length - 1)) {
      state.status = 'lost'; state.message = '撞到了蛇身'; return;
    }
    state.body.unshift(next); state.steps++;
    if (growing) {
      state.score += 1;
      state.food = placeFood();
      if (state.food === -1) { state.status = 'won'; state.message = '你填满了整块棋盘'; }
    } else state.body.pop();
  }
  function view() {
    return { side, body: state.body, dir: state.dir, food: state.food, score: state.score, steps: state.steps,
      decals: [{ glyph: '💩', cells: state.droppings ?? [] }],
      status: state.status, message: state.message, paceMs: 210, snakeColor: '#adf171', headColor: '#d7ffa1', fruitColor: '#ff8071' };
  }
  reset(); return { state, tick, input, view };
}
