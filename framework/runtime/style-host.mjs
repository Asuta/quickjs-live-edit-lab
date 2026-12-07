// Only manage the project's primary stylesheet. Loading a candidate must not change the cascade.
export function createStyleHost(report) {
  let active = [...document.querySelectorAll('link[rel~="stylesheet"][href]')].find(link => {
    const url = new URL(link.href);
    return url.origin === location.origin && url.pathname === '/style.css';
  });
  function loadedHash(link) {
    if (!link?.sheet) return null;
    const url = new URL(link.href);
    const pinned = url.searchParams.get('__style_snapshot');
    if (pinned !== null) return pinned;
    // Custom pages may still use /style.css or an author-supplied cache buster.
    url.hash = '';
    const requests = performance.getEntriesByName(url.href, 'resource').filter(entry => entry.initiatorType === 'link');
    if (requests.length === 1) return requests[0].serverTiming?.find(metric => metric.name === 'style-snapshot')?.description ?? null;
    return null;
  }
  let activeHash = loadedHash(active);
  let pending, closed = false;

  function update({hash, error}) {
    if (closed || (pending?.hash === hash && !error)) return;
    pending?.discard();
    const notify = (kind, stage, detail) => report({channel:'style', kind, stage, detail,
      styleHash:hash, activeStyleHash:activeHash});
    if (error || !/^[0-9a-f]{16}$/.test(hash)) {
      notify('retained', 'style.publish', error || '无效的样式版本');
      return;
    }
    if (!active?.isConnected) {
      notify('retained', 'style.load', '找不到页面的 /style.css 样式表');
      return;
    }
    if (activeHash === hash) {
      notify('synced', 'style.synced', '当前页面样式已同步');
      return;
    }

    const candidate = active.cloneNode(false);
    // Preserve author-supplied media and the sheet's position among other author sheets.
    const media = active.getAttribute('media');
    const id = active.getAttribute('id');
    candidate.removeAttribute('id');
    candidate.media = 'not all';
    candidate.href = `/style.css?__style_snapshot=${hash}`;
    function clean() {
      clearTimeout(timer);
      candidate.onload = candidate.onerror = null;
      pending = null;
    }
    function discard() { clean(); candidate.remove(); }
    function fail(reason) { discard(); notify('retained', 'style.load', reason); }
    const timer = setTimeout(() => fail('样式表加载超时'), 15000);
    pending = {hash, discard};
    candidate.onerror = () => fail('浏览器未能加载候选样式表');
    candidate.onload = () => {
      if (!candidate.sheet || !active.isConnected) { fail('候选样式表未就绪'); return; }
      clean();
      if (media === null) candidate.removeAttribute('media'); else candidate.media = media;
      active.remove();
      if (id !== null) candidate.id = id;
      active = candidate;
      activeHash = hash;
      notify('paint', 'style.applied', '已在当前页面切换样式表');
    };
    active.after(candidate);
  }

  return {update, close() { closed = true; pending?.discard(); }};
}
