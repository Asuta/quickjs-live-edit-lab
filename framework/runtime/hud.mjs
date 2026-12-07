// The VM sends a complete list for one frame. Validation never touches the visible HUD.
export function validateHud(items) {
  if (items === undefined) return;
  if (!Array.isArray(items)) throw Error('hud 需要组件数组');
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id))
      throw Error('HUD 组件需要唯一的非空字符串 id');
    ids.add(item.id);
    if (typeof item.label !== 'string') throw Error(`HUD ${item.id} 缺少文本 label`);
    switch (item.type) {
      case 'text':
        if (item.value !== undefined && typeof item.value !== 'string' && !Number.isFinite(item.value))
          throw Error(`HUD ${item.id} 的文本值需要字符串或有限数值`);
        break;
      case 'progress':
        if (!Number.isFinite(item.max) || item.max <= 0 || !Number.isFinite(item.value))
          throw Error(`HUD ${item.id} 的进度需要正数 max 和有限数值 value`);
        break;
      case 'button': break;
      default: throw Error(`HUD ${item.id} 的组件类型无效`);
    }
  }
}

function createRow(doc, {type, id}) {
  const node = doc.createElement(type === 'button' ? 'button' : type === 'progress' ? 'label' : 'span');
  node.dataset.hudId = id;
  const label = doc.createTextNode('');
  node.append(label);
  let value;
  if (type === 'button') {
    node.type = 'button';
    node.dataset.hold = id;
  } else {
    value = doc.createElement(type === 'progress' ? 'progress' : 'b');
    node.append(value);
  }
  return {type, node, label, value};
}

// Called only for a presented frame. Reuse the same buttons across value updates so
// keyboard focus, held pointers and native accessibility identities survive each tick.
export function createHud(root) {
  const rows = new Map();
  return function present(items = [], pressed = []) {
    const retiredButtons = [];
    const keep = new Set();
    for (const item of items) {
      let row = rows.get(item.id);
      if (row && row.type !== item.type) {
        if (row.type === 'button') retiredButtons.push(item.id);
        row.node.remove();
        row = undefined;
      }
      if (!row) {
        row = createRow(root.ownerDocument, item);
        rows.set(item.id, row);
      }
      keep.add(item.id);
      if (row.label.data !== item.label) row.label.data = item.label;
      switch (item.type) {
        case 'text': {
          const text = item.value === undefined ? '' : String(item.value);
          if (row.value.textContent !== text) row.value.textContent = text;
          break;
        }
        case 'progress': {
          if (row.value.max !== item.max) row.value.max = item.max;
          const value = Math.max(0, Math.min(item.value, item.max));
          if (!row.value.hasAttribute('value') || row.value.value !== value) row.value.value = value;
          break;
        }
        case 'button': row.node.classList.toggle('pressed', pressed.includes(item.id)); break;
      }
    }
    for (const [id, row] of rows) {
      if (keep.has(id)) continue;
      if (row.type === 'button') retiredButtons.push(id);
      row.node.remove();
      rows.delete(id);
    }
    let next = root.firstChild;
    for (const {id} of items) {
      const node = rows.get(id).node;
      if (node !== next) {
        if (node.parentNode === root && root.moveBefore) root.moveBefore(node, next);
        else root.insertBefore(node, next);
      }
      next = node.nextSibling;
    }
    for (const id of retiredButtons) root.dispatchEvent(new CustomEvent('hudcontrolremoved', {detail:id}));
  };
}
