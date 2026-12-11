const phases = new Map(Object.entries({
  ready: '待开始', playing: '进行中', paused: '已暂停', won: '已完成', lost: '已结束',
  holding: '切换中', hidden: '页面不可见', fault: '运行异常',
}));

const rootClass = 'qjs-performance-panel';
const css = `
.${rootClass} {
  position: absolute; left: 6px; bottom: 6px; z-index: 1; pointer-events: none; user-select: none;
  box-sizing: border-box; width: max-content; max-width: calc(100% - 12px); max-height: calc(100% - 12px);
  overflow: hidden; padding: 4px 8px; border: 1px solid #78929a66; border-radius: 5px;
  background: rgb(9 21 31 / 76%); color: #edf3fa; font: 11px/1.4 system-ui, sans-serif;
  font-variant-numeric: tabular-nums; text-align: left;
}
.${rootClass}[hidden] { display: none !important; }
.${rootClass} .perf-state { color: #abeee3; }
.${rootClass} .perf-row { display: flex; flex-wrap: wrap; column-gap: .8em; }
.${rootClass} .perf-row > span { white-space: nowrap; }
.${rootClass} .perf-row > span:empty { display: none; }
@media (max-width: 540px) {
  .${rootClass} { left: 3px; bottom: 3px; max-width: calc(100% - 6px); padding: 3px 5px; }
}`;

const valid = value => Number.isFinite(value) && value >= 0;
const duration = (value, digits) => valid(value) ? `${value.toFixed(digits)} ms` : '—';

export function createPerformancePanel(board) {
  const wrapper = board?.parentElement;
  const doc = board?.ownerDocument;
  if (!wrapper?.append || !doc?.createElement || wrapper === doc.body || wrapper === doc.documentElement) {
    return {show() {}, close() {}};
  }

  function element(tag, className, parent) {
    const node = doc.createElement(tag);
    node.className = className;
    parent?.append(node);
    return node;
  }

  const panel = element('div', rootClass);
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', '性能监测');
  panel.hidden = true;
  const style = doc.createElement('style');
  style.textContent = css;
  (doc.head || wrapper).append(style);
  const anchorClass = 'qjs-performance-anchor';
  if (doc.defaultView?.getComputedStyle?.(wrapper).position === 'static' || wrapper.classList?.contains(anchorClass)) {
    wrapper.classList.add(anchorClass);
    style.textContent += `\n.${anchorClass}:has(> .${rootClass}) { position: relative; }`;
  }
  wrapper.append(panel);

  const state = element('div', 'perf-state', panel);
  const timings = element('div', 'perf-row', panel);
  const frame = element('span', '', timings);
  const cpu = element('span', '', timings);
  const gpu = element('span', '', timings);
  cpu.title = '每个成功呈现帧的平均宿主工作耗时';
  gpu.title = '独立异步采样的 GPU 用时';
  const details = element('div', 'perf-row', panel);
  element('span', '', details).textContent = 'CPU 明细 (ms)';
  const stages = [['input','输入'], ['game','玩法'], ['physics','物理'], ['update','更新'], ['submit','提交'], ['hud','HUD']];
  const cells = stages.map(([key,label]) => ({key,label,node:element('span', '', details)}));
  const geometry = element('div', 'perf-row', panel);
  const triangles = element('span', '', geometry);
  const instances = element('span', '', geometry);

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  let closed = false;
  return {
    show(sample) {
      if (closed) return;
      const {phase, frameMs, cpuMs, gpuMs, gpuStatus} = sample;
      if (panel.dataset.phase !== phase) panel.dataset.phase = phase;
      const retained = phase !== 'playing' && (valid(frameMs) || valid(cpuMs));
      setText(state, `${phases.get(phase) ?? '性能'}${retained ? ' · 上次采样' : ''}`);
      setText(frame, `帧间隔 ${duration(frameMs, 1)}`);
      setText(cpu, `CPU ${duration(cpuMs, 2)}`);
      const gpuTime = gpuStatus === 'ready' && valid(gpuMs) ? duration(gpuMs, 2) : gpuStatus === 'pending' ? '采样中' : '不可用';
      setText(gpu, `GPU ${gpuTime}`);
      for (const {key,label,node} of cells) {
        const ms = sample.cpuStages?.[key];
        setText(node, `${label} ${valid(ms) ? ms.toFixed(2) : '—'}`);
      }
      setText(triangles, valid(sample.triangles) ? `三角面 ${sample.triangles}` : '');
      setText(instances, valid(sample.instances) ? `网格实例 ${sample.instances}` : '');
      panel.hidden = false;
    },
    close() {
      if (closed) return;
      closed = true;
      panel.remove();
      style.remove();
      if (wrapper.classList?.contains(anchorClass) && !wrapper.querySelector(`:scope > .${rootClass}`)) {
        wrapper.classList.remove(anchorClass);
      }
    },
  };
}
