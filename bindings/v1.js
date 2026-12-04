// Uninstrumented author source. 'starts' is only an observable mount counter.
export function startGame(label) {
  globalThis.starts = (globalThis.starts ?? 0) + 1;
  let score = 0;
  function tick() { score++; }
  function view() { return { score }; }
  return { tick, view };
}
