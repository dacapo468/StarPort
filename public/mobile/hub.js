const LIST_KEY = 'starport-mobile-computers';
const DEVICE_KEY = 'starport-mobile-device';
const select = id => document.getElementById(id);
let language;
try { language = localStorage.getItem('starport-mobile-language-override') || localStorage.getItem('starport-language'); } catch {}
const chinese = /^zh\b/i.test(language || navigator.language);
export const text = (english,zh) => chinese ? zh : english;
if (chinese) {
  document.documentElement.lang = 'zh-CN';
  document.querySelectorAll('[data-zh]').forEach(node => { node.textContent = node.dataset.zh; });
}

export function encode(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
export function decode(payload) {
  if (!/^[\w-]{1,32000}$/.test(payload || '')) return null;
  try {
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0))));
  } catch { return null; }
}

export function address(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error(text('Enter a valid computer address.','请输入有效的电脑地址。'));
  return url.origin;
}
function origins(values) {
  if (!Array.isArray(values)) return [];
  const accepted = [];
  for (const value of values.slice(0,5)) {
    try { accepted.push(address(value)); } catch {}
  }
  return [...new Set(accepted)];
}
function row(data) {
  if (!data || !/^[a-z0-9-]{1,64}$/i.test(data.id) || typeof data.name !== 'string' || !Number.isFinite(data.changed)) return null;
  const urls = origins(data.urls);
  if (!urls.length && !data.deleted) return null;
  return {id:data.id,name:data.name.slice(0,96),urls,changed:data.changed,deleted:data.deleted === true};
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key,value) {
  try { localStorage.setItem(key,JSON.stringify(value)); } catch {}
}

export function mergeList(list = []) {
  const saved = read(LIST_KEY);
  const entries = new Map();
  for (const raw of [...(Array.isArray(saved)?saved:[]),...(Array.isArray(list)?list:[])]) {
    const item = row(raw);
    if (item && (!entries.has(item.id) || item.changed > entries.get(item.id).changed)) entries.set(item.id,item);
  }
  const merged = [...entries.values()].sort((a,b) => b.changed-a.changed).slice(0,24);
  save(LIST_KEY,merged);
  return merged;
}
export function remember(result,urls) {
  save(DEVICE_KEY,{id:result.computerId,token:result.deviceToken});
  return mergeList([{id:result.computerId,name:result.computerName,urls:[location.origin,...urls],changed:Date.now()}]);
}

export function pairUrl(origin, params, list) {
  return origin+'/mobile/pair#'+new URLSearchParams({...params,hub:encode(list)});
}
function hubUrl(origin,list,id) {
  return origin+'/mobile/hub/#'+new URLSearchParams({hub:encode(list),...(id?{open:id}:{})});
}

export function fromScan(value) {
  const url = new URL(value);
  const origin = address(url);
  const payload = new URLSearchParams(url.hash.slice(1)).get('d');
  const data = decode(payload);
  if (url.pathname !== '/mobile/pair' || data?.v !== 1 || !/^[\w-]{32}$/.test(data.s || '') ||
      !/^[a-z0-9-]{1,64}$/i.test(data.id || '') || !origins(data.u).includes(origin)) {
    throw Error(text('This is not a Starport pairing link.','这不是星港配对链接。'));
  }
  return {origin,payload,data};
}

export async function request(path,options) {
  const response = await fetch('/api/mobile/'+path,{cache:'no-store',signal:AbortSignal.timeout(5000),...options});
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error),{code:data.code});
  return data;
}

function checkIcon(origin) {
  if (location.protocol === 'https:' && origin.startsWith('http:')) return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    const timer = setTimeout(() => done(false),1800);
    function done(online) {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      image.removeAttribute('src');
      resolve(online);
    }
    image.onload = () => done(true);
    image.onerror = () => done(false);
    image.src = origin+'/mobile/icon-192.png';
  });
}

async function setupHub() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null,'',location.pathname);
  let list = mergeList(decode(params.get('hub')));
  const status = select('hub-status');
  let current = await request('ping').catch(() => null);
  const savedCurrent = read(DEVICE_KEY)?.id || list.find(item => item.urls.includes(location.origin))?.id;
  let details = null;
  let authError;
  let probing = false;
  async function probeCurrent() {
    details = null;
    authError = null;
    try {
      details = await request('status-probe');
    } catch (error) {
      authError = error.code;
      const saved = read(DEVICE_KEY);
      if (error.code !== 'DEVICE_AUTH_REQUIRED' || !saved || saved.id !== current?.computerId) return;
      try {
        await request('session',{method:'POST',headers:{'X-Starport-Device':saved.token}});
        details = await request('status-probe');
      } catch (sessionError) { authError = sessionError.code; }
    }
    if (details) {
      const saved = list.find(item => item.id === details.computerId);
      if (saved?.deleted) return;
      const urls = origins([...new Set([location.origin,...origins(details.urls),...saved?.urls || []])]);
      if (!saved || urls.join() !== saved.urls.join() || saved.name !== details.computerName) {
        list = mergeList([{id:details.computerId,name:details.computerName,urls,changed:Math.max(Date.now(),(saved?.changed || 0)+1)}]);
      }
    }
  }
  if (current) await probeCurrent();

  const selected = params.get('open');
  if (selected && selected === details?.computerId) {
    location.replace('/');
    return;
  }
  if (selected && current?.computerId !== selected) {
    status.textContent = text('This address does not match the saved computer.','这个地址与保存的电脑不匹配。');
  }
  const updateStatus = new Map();
  function render() {
    updateStatus.clear();
    const visible = list.filter(item => !item.deleted);
    select('computer-empty').hidden = !!visible.length;
    select('computer-list').replaceChildren(...visible.map(item => {
      const entry = document.createElement('li');
      const entryName = document.createElement('strong');
      const remove = document.createElement('button');
      const state = document.createElement('div');
      const links = document.createElement('div');
      const here = item.id === (current?.computerId || savedCurrent);
      entryName.textContent = here ? current?.computerName || item.name : item.name;
      remove.textContent = text('Remove','移除');
      state.className = 'computer-state';
      links.className = 'computer-addresses';
      const update = () => {
        if (here) {
          const active = details?.activeTasks || 0;
          state.textContent = details
            ? text('Online · '+active+' running · '+details.awaitingApproval+(details.awaitingApproval === 1 ? ' approval' : ' approvals')+' · '+details.asking+(details.asking === 1 ? ' question' : ' questions'),
                '在线 · '+active+' 个任务 · '+details.awaitingApproval+' 项待批准 · '+details.asking+' 个提问')
            : authError === 'DEVICE_REVOKED' ? text('Access revoked','已撤销')
              : authError === 'DEVICE_AUTH_REQUIRED' ? text('Pairing required','需要配对') : text('Offline','离线');
          const link = links.querySelector('[data-current-computer]');
          if (link) {
            const needsPair = ['DEVICE_REVOKED','DEVICE_AUTH_REQUIRED'].includes(authError);
            link.textContent = needsPair ? text('Pair again','重新配对') : text('Open workspace','打开工作台');
            link.href = needsPair ? pairUrl(location.origin,{},list) : '/';
          }
        } else Promise.all(item.urls.map(checkIcon)).then(results => {
          state.textContent = results.includes(true) ? text('Reachable','可访问') :
            results.includes(null) ? text('Open to check connection','打开后检测连接') :
              text('Unreachable from this browser','此浏览器无法访问');
        });
      };
      updateStatus.set(item.id,update);
      remove.onclick = () => {
        list = mergeList([{...item,deleted:true,changed:Math.max(item.changed+1,Date.now())}]);
        if (here) {
          try { localStorage.removeItem(DEVICE_KEY); } catch {}
          try { indexedDB.deleteDatabase('starport-mobile-' + item.id); } catch {}
        }
        render();
      };
      for (const origin of item.urls) {
        const anchor = document.createElement('a');
        if (origin === location.origin && here) {
          anchor.dataset.currentComputer = '1';
        } else {
          anchor.href = hubUrl(origin,list,item.id);
          anchor.textContent = origin;
        }
        links.append(anchor);
      }
      entry.append(entryName,remove,state,links);
      update();
      return entry;
    }));
  }
  render();
  async function updateStatuses() {
    if (document.hidden || probing) return;
    probing = true;
    try {
      if (!current) current = await request('ping').catch(() => null);
      if (current) await probeCurrent();
      for (const update of updateStatus.values()) update();
    } finally { probing = false; }
  }
  setInterval(updateStatuses,20000);
  window.addEventListener('online',updateStatuses);

  async function followScan(value) {
    try {
      const {origin,payload,data} = fromScan(value);
      const urls = origins(data.u);
      const checks = await Promise.all(urls.map(checkIcon));
      const target = checks.includes(true) ? urls[checks.indexOf(true)] : origin;
      location.assign(pairUrl(target,{d:payload},list));
    } catch (error) { status.textContent = error.message; }
  }
  select('paste-form').onsubmit = event => {
    event.preventDefault();
    followScan(select('paste-link').value.trim());
  };
  select('manual-form').onsubmit = event => {
    event.preventDefault();
    try {
      const originText = select('manual-address').value.trim();
      const origin = address(originText.includes('://') ? originText : 'http://'+originText);
      const code = select('manual-code').value.trim();
      location.assign(pairUrl(origin,{code},list));
    } catch (error) { status.textContent = error.message; }
  };
  const scan = select('scan-qr');
  if (isSecureContext && globalThis.BarcodeDetector && navigator.mediaDevices?.getUserMedia) {
    scan.hidden = false;
    scan.onclick = async () => {
      const video = select('scan-video');
      let stream;
      scan.disabled = true;
      try {
        const detector = new BarcodeDetector({formats:['qr_code']});
        stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});
        const stop = () => stream.getTracks().forEach(track => track.stop());
        addEventListener('pagehide',stop,{once:true});
        video.srcObject = stream;
        video.hidden = false;
        await video.play();
        while (stream.active) {
          const [result] = await detector.detect(video);
          if (result) { stop(); await followScan(result.rawValue); break; }
          await new Promise(resolve => setTimeout(resolve,200));
        }
      } catch {
        status.textContent = text('Camera scanning is unavailable. Paste a pairing link or enter a pairing code.','无法用相机扫码。请粘贴配对链接或输入配对码。');
      } finally {
        stream?.getTracks().forEach(track => track.stop());
        video.hidden = true;
        scan.disabled = false;
      }
    };
  }
}

const auth = document.querySelector('meta[name="starport-device-code"]')?.content;
if (auth) {
  if (auth === 'DEVICE_REVOKED') select('auth-title').textContent = text('Access revoked','连接已断开');
  window.StarportMobileHost?.onAuthRequired?.(auth);
}
if (select('computers')) setupHub().catch(() => {
  select('hub-status').textContent = text('Could not load computers.','无法加载电脑列表。');
});
