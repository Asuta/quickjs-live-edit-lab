export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  let score = 0;
  let energy = 3;
  function tick() { energy--; score++; }
  function view() { return { score, energy }; }
  return { tick, view };
}
