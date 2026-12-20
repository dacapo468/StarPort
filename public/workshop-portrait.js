'use strict';

globalThis.StarportWorkshopPortrait = (() => {
  const tr = (key, values) => globalThis.StarportI18n.t(key, values);
  const size = bytes => bytes > 0 ? new Intl.NumberFormat(globalThis.StarportI18n.locale, {
    minimumFractionDigits: 1, maximumFractionDigits: 1
  }).format(bytes / 1048576) + ' MiB' : '';
  const local = () => ['127.0.0.1', 'localhost'].includes(location.hostname) &&
    document.querySelector('meta[name="starport-mobile-channel"]')?.content !== '1';
  const operations = new Set();
  const removedPreviews = new Set();

  async function operate(id, task) {
    if (!local() || (id && operations.has(id))) throw new Error(tr('立绘操作暂不可用，请稍后重试。'));
    if (id) operations.add(id);
    try { return await task(); }
    finally { operations.delete(id); }
  }

  function viewer() {
    let key, timer, request, objectUrl, image, status, label, onReady;
    function reset() {
      clearTimeout(timer);
      request?.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      key = request = objectUrl = image = status = label = onReady = undefined;
    }
    function display() {
      if (objectUrl && image && image.getAttribute('src') !== objectUrl) {
        image.src = objectUrl;
        onReady?.();
        image.animate?.([{ opacity: 0.65 }, { opacity: 1 }], { duration: 140 });
      }
      if (status) {
        status.hidden = !label;
        status.textContent = label ? tr(label) : '';
      }
    }
    function show(item, target, message, ready) {
      const id = item?.packageId;
      const eligible = local() && id && !removedPreviews.has(id) && !item.src && !item.installed && !item.included && !item.local;
      const next = eligible ? id + ':' + (item.sha256 || '') : null;
      if (next !== key) {
        reset();
        key = next;
        if (next) {
          const controller = request = new AbortController();
          label = '正在加载高清预览…';
          timer = setTimeout(async () => {
            let url;
            try {
              const blob = await api('/workshop/' + encodeURIComponent(id) + '/preview', 'POST',
                item.sha256 ? { sha256: item.sha256 } : {}, false, { signal: controller.signal, binary: true });
              if (controller.signal.aborted || request !== controller) return;
              url = URL.createObjectURL(blob);
              const decoded = new Image();
              decoded.src = url;
              await decoded.decode();
              if (controller.signal.aborted || request !== controller) return;
              objectUrl = url;
              label = undefined;
            } catch {
              if (controller.signal.aborted || request !== controller) return;
              label = '联网后可查看高清预览并下载。';
            } finally {
              if (url && url !== objectUrl) URL.revokeObjectURL(url);
              if (request === controller) display();
            }
          }, 200);
        }
      }
      image = target;
      status = message;
      onReady = ready;
      display();
    }
    return { show, reset };
  }

  return {
    size, local, operate, viewer,
    suppressPreview: id => removedPreviews.add(id),
    restorePreview: id => removedPreviews.delete(id),
    downloadLabel(bytes) {
      const value = size(bytes);
      return value ? tr('下载并设为立绘（{size}）', { size: value }) : tr('下载并设为立绘');
    },
    busy: id => operations.has(id),
  };
})();
