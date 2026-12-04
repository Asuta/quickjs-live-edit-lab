// Author source: no HMR hooks, Proxy, evaluator, or mutable function slots.
export function startGame(label) {
  const state = { label, head: 1, tail: 0, score: 0, alive: true };
  let steps = 0;
  function tick() {
    if (!state.alive) return;
    const next = state.head + 1;
    if (next === 6) { state.alive = false; return; }
    state.tail = state.head;
    state.head = next;
    if (state.head === 3) state.score++;
    steps++;
  }
  function view() { return { ...state, steps }; }
  return { state, tick, view };
}
