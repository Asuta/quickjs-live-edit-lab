// Authored resource setup. Only this browser boundary records resource ownership.
// The same declaration mounts new lanes and computes a diff for existing lanes.
function declareBase({ board, actions, clock }) {
  board.addEventListener('keydown', actions.press);
  clock.cooldown(500);
}
function declareRelease({ board, actions, clock, hud }) {
  board.addEventListener('keydown', actions.press);
  board.addEventListener('keyup', actions.release);
  clock.cooldown(200);
  hud.shield();
}
function declareWindow({ board, window, actions, clock, hud, mixer }) {
  board.addEventListener('keydown', actions.press);
  window.addEventListener('keyup', actions.release);
  clock.cooldown(200);
  hud.shield();
  mixer.gain();
}
function declareFinal({ board, actions, clock, hud }) {
  board.addEventListener('keydown', actions.press);
  clock.cooldown(200);
  hud.shield();
}
const recipes = [declareBase, declareBase, declareRelease, declareWindow, declareFinal];
function resourceSpec(edition) {
  const events = [],
    actions = { press: 'press', release: 'release' };
  const spec = { events, period: 0, shield: false, gain: false };
  const target = (name) => ({
    addEventListener(type, action) {
      if (
        !['keydown', 'keyup'].includes(type) ||
        !Object.values(actions).includes(action) ||
        events.some((e) => e.action === action)
      )
        throw Error('unsupported or duplicate registration');
      events.push({ target: name, type, action });
    },
  });
  recipes[edition]({
    board: target('board'),
    window: target('window'),
    actions,
    clock: { cooldown: (n) => (spec.period = n) },
    hud: { shield: () => (spec.shield = true) },
    mixer: { gain: () => (spec.gain = true) },
  });
  return spec;
}
