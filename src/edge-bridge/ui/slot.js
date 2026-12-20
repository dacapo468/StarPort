import {
  findVideoReferences, VIDEO_CAPTION_PREFIX, isVideoTranscriptFile, videoTranscriptFilePrefix
} from './video-reference.mjs';

const CAPTION_BUDGET = 512 * 1024;
const webCaption = row => row.kind === 'web' && row.name.startsWith(VIDEO_CAPTION_PREFIX);
const inlineSize = row => webCaption(row) ? row.size : isVideoTranscriptFile(row) ? Math.min(row.size, 180000) : 0;
const cancelled = () => Object.assign(new Error(), { cancelled: true });

export function mount(_target, host) {
  const { api, composer, el, t, toast, notice } = host;
  const { draftKey, readAttachments, attach, withBusy } = composer;
  let active = true, dialog, content;
  const isOpen = () => active && dialog?.open && dialog.contains(content);
  host.onDispose(() => {
    if (isOpen()) dialog.close();
    active = false;
  });
  host.addStyle(`
    .edge-tabs { max-height: 42vh; overflow: auto; }
    .edge-tabs > button { margin: 6px 8px 6px 0; }
    .edge-instructions { padding-inline-start: 21px; font-size: 12px; line-height: 1.9; color: var(--muted); }
    .edge-instructions code { display: block; overflow-wrap: anywhere; font-size: 11px; }
    .edge-tabs .pair-code { width: 100%; font-family: monospace; }
    @media (max-width: 650px) {
      .edge-dialog .dialog-footer { flex-wrap: wrap; }
    }
  `);

  function button(label, action, primary = false) {
    return el('button', {
      type: 'button', class: primary ? 'primary-button' : 'secondary-button', text: t(label), onclick: action
    });
  }

  function open(title, body, actions) {
    content = el('div', {}, body);
    dialog = composer.openDialog(title, [content], actions);
    dialog.classList.add('edge-dialog');
    const opened = dialog;
    const cleanup = () => { if (!opened.open) opened.classList.remove('edge-dialog'); };
    opened.addEventListener('close', cleanup, { once: true });
    return opened;
  }

  function connectionHelp(info) {
    if (info.updateRequired) return [el('p', { class: 'muted',
      text: t('请在创意工坊更新「Microsoft Edge 与视频字幕」，下载浏览器扩展。') })];
    const code = el('input', { class: 'pair-code', 'aria-label': t('配对码'), readonly: '', hidden: true });
    const pair = button('连接 Edge', async () => {
      pair.disabled = true;
      try {
        const result = await api('/edge/pair', 'POST', {});
        code.value = result.code;
        code.hidden = false;
        code.select();
      } catch (error) {
        if (active) toast(error.message);
      } finally { pair.disabled = false; }
    });
    return [
      el('ol', { class: 'edge-instructions' }, [
        el('li', { text: t('在 Edge 打开 edge://extensions，开启开发人员模式，选择「加载解压缩的扩展」。') }),
        el('li', {}, [t('选择此文件夹：'), el('code', { text: info.extensionPath })]),
        el('li', { text: t('点击「连接 Edge」，将配对码粘贴到扩展中并连接。') })
      ]),
      button('复制扩展文件夹路径', async () => {
        try { await navigator.clipboard.writeText(info.extensionPath); if (active) toast('已复制'); }
        catch { if (active) toast(info.extensionPath); }
      }),
      pair, code
    ];
  }

  function openEdge() {
    const key = draftKey();
    const list = el('div', { class: 'edge-tabs' });
    const status = el('p', { class: 'muted', role: 'status' });
    const reload = button('刷新列表', load);
    open('附加 Microsoft Edge', [status, list], [reload]);
    async function load() {
      reload.disabled = true;
      list.replaceChildren();
      status.textContent = t('正在连接 Edge…');
      try {
        const info = await api('/edge/status');
        if (!isOpen()) return;
        if (!info.connected) {
          status.textContent = t('首次连接需要在 Edge 加载星港扩展。连接后可在这里选择标签页。');
          list.append(...connectionHelp(info));
          return;
        }
        const { tabs } = await api('/edge/tabs');
        if (!isOpen()) return;
        status.textContent = t(tabs.length ? '选择要附加的网页；预览后随消息发送。' : '没有可附加的网页，请在 Edge 打开一个网页。');
        for (const tab of tabs) {
          const choice = el('button', { type: 'button', class: 'project-choice' }, [
            el('strong', { text: tab.title || tab.url }), el('small', { text: tab.url })
          ]);
          choice.onclick = () => withBusy(async () => {
            choice.disabled = true;
            try {
              const row = await api('/edge/attach', 'POST', { tabId: tab.id });
              if (active) attach(row, key);
              if (isOpen() && dialog.contains(choice)) dialog.close();
            } catch (error) {
              if (active) toast(error.message);
            } finally { choice.disabled = false; }
          });
          list.append(choice);
        }
      } catch (error) {
        status.textContent = notice(error.message);
      } finally { reload.disabled = false; }
    }
    void load();
  }

  function openVideo() {
    const key = draftKey();
    const input = el('input', {
      id: 'video-reference', type: 'text', maxlength: '4000', placeholder: t('B 站视频链接或 BV 号')
    });
    const status = el('p', { class: 'muted', role: 'status',
      text: t('字幕会作为附件发送。直接在消息中输入 BV 号或视频链接也会自动读取。') });
    const connect = button('连接 Edge', () => { dialog.close(); openEdge(); });
    const read = button('读取并附加', () => withBusy(async () => {
      read.disabled = true;
      status.textContent = t('正在通过已登录的 Edge 读取字幕…');
      try {
        if (readAttachments(key).length >= 16) throw new Error(t('每条消息最多添加 16 个附件'));
        const { attachment } = await api('/videos/read', 'POST', { reference: input.value });
        if (!active) return;
        attach(attachment, key);
        if (isOpen() && dialog.contains(input)) dialog.close();
        toast('字幕已附加，可点击附件预览');
      } catch (error) {
        status.textContent = notice(error.message);
      } finally { read.disabled = false; }
    }), true);
    read.id = 'video-read';
    open('读取视频字幕', [el('label', {}, [t('B 站视频链接或 BV 号'), input]), status], [connect, read]);
    input.focus();
  }

  function waitForConnection(info) {
    return new Promise((resolve, reject) => {
      const status = el('p', { role: 'status', text: t('Edge 尚未连接。你可以连接后读取字幕，或直接发送原链接。') });
      let choice;
      const skip = button('跳过读字幕，直接发送原链接', () => { choice = 'skip'; dialog.close(); }, true);
      const retry = button('重新检查并读取', async () => {
        retry.disabled = true;
        try {
          const next = await api('/edge/status');
          if (!isOpen() || !dialog.contains(status)) return;
          if (next.connected) { choice = 'read'; dialog.close(); }
          else status.textContent = t('Edge 尚未连接，请在扩展中连接后重试。');
        } catch (error) { status.textContent = notice(error.message); }
        finally { retry.disabled = false; }
      });
      const opened = open('读取视频字幕', [
        status, el('div', { class: 'edge-tabs' }, connectionHelp(info))
      ], [retry, skip]);
      opened.addEventListener('close', () => {
        if (!active || !choice) reject(cancelled());
        else resolve(choice === 'read');
      }, { once: true });
    });
  }

  async function beforeSend(text) {
    const key = draftKey();
    const rows = readAttachments(key);
    const references = findVideoReferences(text).filter(ref => !rows.some(row =>
      (webCaption(row) && row.path === ref.url) ||
      (isVideoTranscriptFile(row) && row.name.startsWith(videoTranscriptFilePrefix(ref)))));
    if (!references.length) return;
    return withBusy(async () => {
      let info;
      try { info = await api('/edge/status'); }
      catch (error) {
        if (!active) throw cancelled();
        toast('{notes}，只发送了链接', { notes: notice(error.message) });
        return;
      }
      if (!active) throw cancelled();
      if (!info.connected && !await waitForConnection(info)) return;
      let used = readAttachments(key).reduce((sum, row) => sum + (inlineSize(row) || 0), 0);
      let attached = 0;
      const notes = [], failed = [];
      for (const [index, reference] of references.entries()) {
        if (!active) throw cancelled();
        const full = readAttachments(key).length >= 16;
        if (full || used >= CAPTION_BUDGET) {
          notes.push(t(full ? '{count} 个视频超过每条消息 16 个附件的上限' : '{count} 个视频超过单条消息的字幕总长度上限',
            { count: references.length - index }));
          break;
        }
        toast(references.length > 1 ? '正在通过已登录的 Edge 读取字幕 {done}/{total}…' : '正在通过已登录的 Edge 读取字幕…',
          { done: index + 1, total: references.length });
        try {
          const { attachment } = await api('/videos/read', 'POST', { reference: reference.url });
          if (!active) throw cancelled();
          const size = inlineSize(attachment) || 0;
          if (used + size > CAPTION_BUDGET) {
            notes.push(t('{count} 个视频超过单条消息的字幕总长度上限', { count: 1 }));
            continue;
          }
          if (!attach(attachment, key)) continue;
          used += size;
          attached++;
        } catch (error) {
          if (!active) throw cancelled();
          failed.push(notice(error.message));
        }
      }
      if (failed.length) notes.push(t('{count} 个视频没读到字幕（{reason}）', { count: failed.length, reason: failed[0] }));
      if (notes.length) toast(attached ? '已附加 {count} 个视频的字幕；另有 {notes}，只发送了链接' : '{notes}，只发送了链接',
        { count: attached, notes: notes.join(t('；')) });
    });
  }

  if (host.slot === 'composer-menu') {
    host.registerMenuItem({
      id: 'edge', label: '附加 Microsoft Edge', description: '选择浏览器标签页',
      iconPaths: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z', 'M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z'],
      onClick: openEdge, allowDuringRun: true, order: 30
    });
    host.registerMenuItem({
      id: 'video', label: '读取视频字幕', description: '使用 Edge 的 B 站登录',
      iconPaths: ['M3 5h18v14H3ZM10 9l5 3-5 3Z'],
      onClick: openVideo, allowDuringRun: false, order: 35
    });
  } else if (host.slot === 'before-send') host.registerBeforeSend(beforeSend);
}
