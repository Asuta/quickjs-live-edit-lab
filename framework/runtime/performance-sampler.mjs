// Read the host clock on demand. The sampler never schedules work of its own.
const WINDOW_MS = 500;

export function createPerformanceSampler(now = () => globalThis.performance.now()) {
  let phase, windowStart = 0, lastPresent = null;
  let frames = 0, intervals = 0, intervalMs = 0, workMs = 0;
  let pendingMs = 0, activeScope;
  let stageTotals = {}, pendingStages = {};
  let sample = {frameMs: null, cpuMs: null, cpuStages: {}};

  function measure(run, stage) {
    const parent = activeScope;
    if (phase !== 'playing' || (parent && (!stage || stage === parent.stage))) return run();
    const start = now(), scope = {stage, childMs: 0};
    activeScope = scope;
    try {
      return run();
    } finally {
      const elapsed = now() - start;
      activeScope = parent;
      if (parent) parent.childMs += elapsed;
      if (phase === 'playing') {
        if (!parent) pendingMs += elapsed;
        if (stage) pendingStages[stage] = (pendingStages[stage] ?? 0) + Math.max(0, elapsed - scope.childMs);
      }
    }
  }

  function finishWindow() {
    if (!frames) return;
    const cpuStages = {};
    for (const stage in stageTotals) cpuStages[stage] = stageTotals[stage] / frames;
    sample = {frameMs: intervals ? intervalMs / intervals : null, cpuMs: workMs / frames, cpuStages};
  }

  function resetWindow(time) {
    windowStart = time;
    frames = intervals = intervalMs = workMs = 0;
    stageTotals = {};
  }

  function update(next, {presented = false, refresh = false} = {}) {
    const time = now();
    const changed = next !== phase;
    if (changed) {
      if (phase === 'playing') finishWindow();
      phase = next;
      lastPresent = next === 'playing' && presented ? time : null;
      pendingMs = 0;
      pendingStages = {};
      resetWindow(time);
    } else if (next === 'playing' && presented) {
      if (lastPresent !== null) {
        intervalMs += time - lastPresent;
        intervals++;
      }
      lastPresent = time;
      frames++;
      // Include input and other work since the previous successful presentation.
      workMs += pendingMs;
      pendingMs = 0;
      for (const stage in pendingStages) {
        stageTotals[stage] = (stageTotals[stage] ?? 0) + pendingStages[stage];
        pendingStages[stage] = 0;
      }
    }

    const due = next === 'playing' && frames > 0 && time - windowStart >= WINDOW_MS;
    if (due) {
      finishWindow();
      resetWindow(time);
    }
    if (changed || due || refresh) return {phase, ...sample};
  }
  return {measure, update};
}
