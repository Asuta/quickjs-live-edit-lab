// Plain guest JS: the browser only forwards input and executes drawing primitives.
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  const width = 12, height = 10;
  let score = 0;
  let droppings = [];
  const body = [64, 63, 62];
  let dir = 1, queued = 1, steps = 0, food = 66, alive = true;
  function input(key) {
    if (!alive) return;
    if (key === 'o') {
      const tail = body[body.length - 1];
      if (!droppings.includes(tail)) droppings.push(tail);
      return;
    }
    const d = ['arrowup', 'arrowright', 'arrowdown', 'arrowleft'].indexOf(key);
    if (d >= 0 && !(body.length > 1 && d === (dir + 2) % 4)) queued = d;
  }
  function tick() {
    if (!alive) return;
    dir = queued;
    const h = body[0], x = (h % width + [0, 1, 0, -1][dir] + width) % width;
    const y = (Math.floor(h / width) + [-1, 0, 1, 0][dir] + height) % height;
    const dest = y * width + x, at = body.indexOf(dest), eats = dest === food;
    if (at !== -1 && (eats || at !== body.length - 1)) { alive = false; return; }
    body.unshift(dest); steps++;
    if (eats) {
      score++;
      const free = [];
      for (let i = 0; i < width * height; i++) if (!body.includes(i)) free.push(i);
      food = free.length ? free[Math.floor(free.length / 2)] : -1;
      if (food < 0) alive = false;
    } else body.pop();
  }
  function draw() {
    const tiles = [];
    for (let i = body.length - 1; i >= 0; i--) tiles.push([body[i], i ? '#95cd68' : '#c9f499']);
    if (food >= 0) tiles.push([food, '#ff8878']);
    for (let i = 0; i < droppings.length; i++) {
      const cell = droppings[i];
      if (cell !== food && (cell === body[body.length - 1] || !body.includes(cell))) tiles.push([cell, '#75482d', '💩']);
    }
    return { width, height, score, steps, alive, body, tiles };
  }
  return { tick, input, view: draw };
}
