// Author source: no HMR hooks, Proxy, evaluator, or mutable function slots.
export function startGame(label) {
  const state = { label, head: 1, tail: 0, score: 0, alive: true, passes: 0 };
  let steps = 0;
  let secretBudget = 2;
  function tick() {
    if (!state.alive) return;
    let next = state.head + 1;
    if (next === 6) { if (!(secretBudget-- > 0)) { state.alive = false; return; } state.passes--; next = 0; }
    state.tail = state.head;
    state.head = next;
    if (state.head === 3) state.score++;
    steps++;
  }
  function view() { return { ...state, steps }; }
  return { state, tick, view };
}
