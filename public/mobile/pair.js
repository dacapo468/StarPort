import { decode, mergeList, remember, request, text } from './hub.js';

const form = document.getElementById('pair-form');
const status = document.getElementById('pair-status');
const hash = new URLSearchParams(location.hash.slice(1));
if (location.hash) history.replaceState(null,'',location.pathname);
mergeList(decode(hash.get('hub')));

const device = /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' :
  /iPhone/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' : 'Web';
let busy = false;
async function pair(payload) {
  if (busy) return;
  busy = true;
  const button = form.querySelector('button');
  button.disabled = true;
  status.textContent = text('Pairing…','正在配对…');
  try {
    if (payload.id) {
      const identity = await request('ping');
      if (identity.computerId !== payload.id) throw Error(text('This QR code belongs to a different computer.','这个二维码属于另一台电脑。'));
    }
    const result = await request('pair',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...payload,name:device,platform:device})
    });
    remember(result,result.urls || []);
    if (result.language && !localStorage.getItem('starport-mobile-language-override'))
      localStorage.setItem('starport-language', result.language);
    location.replace('/');
  } catch (error) {
    const messages = {
      PAIR_INVALID:text('Incorrect pairing code.','配对码不正确。'),
      PAIR_EXPIRED:text('This pairing code has expired or was already used. Refresh it on your computer.','配对码已过期或已使用，请在电脑上刷新。'),
      PAIR_LOCKED:text('Too many attempts. Refresh the pairing code on your computer.','尝试次数过多，请在电脑上刷新配对码。'),
      PAIR_RATE_LIMIT:text('Too many attempts. Wait a minute, then try again.','尝试次数过多，请一分钟后再试。'),
      DEVICE_REVOKED:text('Access revoked for this device.','此设备的访问已撤销。'),
      DEVICE_AUTH_REQUIRED:text('Pairing required.','需要重新配对。')
    };
    const fallbackMessages = {
      '手机连接已关闭':text('Mobile connection is turned off.','手机连接已关闭'),
      '配对数据无效':text('Invalid pairing data.','配对数据无效'),
      '手机连接已断开':text('Mobile connection was disconnected.','手机连接已断开'),
      '请求需要设备令牌':text('Device authorization required.','请求需要设备令牌'),
      '此操作仅限电脑端':text('This action is only available on your computer.','此操作仅限电脑端')
    };
    status.textContent = messages[error.code] || fallbackMessages[error.message] || error.message;
  } finally {
    busy = false;
    button.disabled = false;
  }
}
form.onsubmit = event => {
  event.preventDefault();
  pair({code:document.getElementById('pair-code').value});
};
const payload = decode(hash.get('d'));
if (payload?.v === 1 && /^[\w-]{32}$/.test(payload.s || '') && /^[a-z0-9-]{1,64}$/i.test(payload.id || '')) {
  pair({qrSecret:payload.s,id:payload.id});
} else if (hash.has('code')) {
  document.getElementById('pair-code').value = hash.get('code').slice(0,12);
  pair({code:document.getElementById('pair-code').value});
} else if (hash.has('d')) status.textContent = text('Invalid pairing link.','配对链接无效。');
