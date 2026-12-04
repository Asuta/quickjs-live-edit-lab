// One-time bridge for an already open legacy 4388 page. Evaluate in the paused
// /player.js keydown handler's call frame, not in the global console context.
// To remove: document.querySelector('#board')[Symbol.for('orchard.legacy-key-i')]?.abort()
(() => {
  const board = document.getElementById('board');
  if (location.hostname !== '127.0.0.1' || !board || typeof window.orchard?.inspect !== 'function' || typeof command !== 'function') {
    throw new Error('请在果园蛇巡旧页 /player.js 的键盘处理函数断点内运行');
  }
  const marker = Symbol.for('orchard.legacy-key-i');
  const previous = board[marker];
  if (previous?.orchardBridgeVersion === 2 && !previous.signal.aborted) return 'I / P 键过渡监听已注册';
  const input = command;
  const controller = new AbortController();
  controller.orchardBridgeVersion = 2;
  const signal = controller.signal;
  document.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.isComposing || (key !== 'i' && key !== 'p')) return;
    if (event.target !== board && event.target !== document.body) return;
    event.preventDefault();
    event.stopImmediatePropagation(); // Prevent a duplicate action; unrelated keys still follow the old listener.
    input('key:' + key);
  }, {capture:true, signal});
  window.addEventListener('pagehide', () => controller.abort(), {once:true, signal});
  Object.defineProperty(board, marker, {value:controller, configurable:true});
  previous?.abort();
  return 'I / P 键过渡监听已注册；继续运行即可使用';
})();
