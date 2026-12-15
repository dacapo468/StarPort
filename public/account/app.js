'use strict';

(() => {
  const $ = id => document.getElementById(id);
  let savedLang;
  try { savedLang = localStorage.getItem('starport-language'); } catch {}
  const isEn = savedLang ? savedLang === 'en' : Boolean(navigator.language && !/^zh\b/i.test(navigator.language));
  const EN = {
    '群聊登录地址无效，请从星港重新打开。': 'Invalid group sign-in link. Reopen it from Starport.',
    '账号中心暂时不可用': 'Account Center is temporarily unavailable.',
    '账号中心暂时不可用，请稍后重试': 'Account Center is temporarily unavailable. Try again shortly.',
    '账号使用 3–64 位字母、数字、点、下划线或短横线': 'Username must be 3–64 letters, digits, dots, underscores, or hyphens.',
    '密码需要 12–256 个字符': 'Password must be 12–256 characters.',
    '显示名称无效': 'Invalid display name.',
    '这个账号已被使用': 'This username is already taken.',
    '账号或密码错误': 'Incorrect username or password.',
    '这个服务器账号已停用': 'This account has been disabled.',
    '请登录星港账号': 'Sign in to your Starport account.',
    '登录操作过于频繁，请稍后再试': 'Too many sign-in attempts. Try again later.',
    '账号中心已关闭新账号注册': 'New account registration is closed.',
    '请求已失效，请刷新后重试': 'Session expired. Refresh and try again.',
    '登录验证无效': 'Invalid sign-in verification.',
    '最多连接 100 个群聊服务器': 'You can connect up to 100 group servers.',
    '请求内容过长': 'Request is too large.',
    '请求格式无效': 'Invalid request format.',
    '账号中心地址不匹配': 'Account Center address mismatch.',
    '账号请求来源无效': 'Invalid request origin.',
    '登录请求需要同源来源': 'Sign-in requests must come from the same origin.',
    '账号操作需要同源来源': 'Account requests must come from the same origin.',
    '创建账号': 'Create account',
    '登录': 'Sign in'
  };
  const tr = zh => (isEn && Object.hasOwn(EN, zh) ? EN[zh] : zh);
  if (isEn) {
    document.documentElement.lang = 'en';
    document.title = 'Starport Account Center';
    const set = (selector, text) => { const el = document.querySelector(selector); if (el) el.textContent = text; };
    const setLabel = (inputId, text) => { const el = $(inputId)?.parentElement?.firstChild; if (el?.nodeType === 3) el.nodeValue = text; };
    set('header strong', 'Starport');
    set('header span', 'Account Center');
    set('.eyebrow', 'One account for all your group chats');
    set('main h1', 'Sign in to Starport');
    set('main > p.muted', 'Accounts are verified here. Group servers only receive your account identity when you join.');
    set('#continue', 'Continue to group chat');
    set('#logout', 'Sign out');
    set('#login', 'Sign in');
    set('#register', 'Create account');
    set('#submit', 'Sign in');
    set('.footnote', 'Already have a Starport account? Sign in directly. Model accounts and keys stay on your own computer.');
    setLabel('name', 'Display name');
    setLabel('username', 'Starport username');
    setLabel('password', 'Password');
  }
  let mode = 'login';
  let csrf = '';
  let user = null;

  const params = new URL(location.href).searchParams;
  let audience = params.get('server');
  let nonce = params.get('nonce');

  try {
    if (audience) {
      const url = new URL(audience);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash ||
        (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) ||
        !/^[A-Za-z0-9_-]{43}$/.test(nonce || '')
      ) {
        throw Error();
      }
      audience = url.origin;
    }
  } catch {
    audience = null;
    nonce = null;
    $('error').textContent = tr('群聊登录地址无效，请从星港重新打开。');
  }

  async function api(action, method = 'GET', body) {
    const response = await fetch('/account/api/' + action, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(csrf ? { 'X-Starport-CSRF': csrf } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json();
    if (!response.ok) throw Error(tr(data.error || '账号中心暂时不可用'));
    return data;
  }

  function show(auth) {
    user = auth.user;
    csrf = auth.csrf;
    $('auth').hidden = true;
    $('signed').hidden = false;
    $('identity').textContent = isEn ? user.name + ' (' + user.username + ')' : user.name + '（' + user.username + '）';
    $('destination').textContent = audience
      ? (isEn ? 'Signing in to group server: ' : '将以此账号进入群聊服务器：') + audience
      : isEn ? 'Signed in to your Starport account. You can return to Starport to join a group chat.' : '已登录星港账号。你可以回到星港加入群聊。';
    $('continue').hidden = !audience;
    $('password').value = '';
    $('error').textContent = '';
  }

  function switchMode(next) {
    mode = next;
    $('name-field').hidden = mode !== 'register';
    $('name').required = mode === 'register';
    $('password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    $('password').value = '';
    $('submit').textContent = tr(mode === 'register' ? '创建账号' : '登录');
    $('login').setAttribute('aria-pressed', String(mode === 'login'));
    $('register').setAttribute('aria-pressed', String(mode === 'register'));
  }

  $('login').onclick = () => switchMode('login');
  $('register').onclick = () => switchMode('register');

  $('form').onsubmit = async event => {
    event.preventDefault();
    $('submit').disabled = true;
    $('error').textContent = '';
    try {
      show(
        await api(mode, 'POST', {
          username: $('username').value,
          password: $('password').value,
          name: $('name').value
        })
      );
    } catch (e) {
      $('error').textContent = e.message;
    } finally {
      $('password').value = '';
      $('submit').disabled = false;
    }
  };

  $('continue').onclick = async () => {
    if (!audience) return;
    $('continue').disabled = true;
    try {
      const result = await api('grant', 'POST', { audience, nonce });
      location.replace(audience + '/#accountGrant=' + encodeURIComponent(result.grant));
    } catch (e) {
      $('error').textContent = e.message;
      $('continue').disabled = false;
    }
  };

  $('logout').onclick = async () => {
    try {
      await api('logout', 'POST', {});
      user = null;
      csrf = '';
      $('signed').hidden = true;
      $('auth').hidden = false;
    } catch (e) {
      $('error').textContent = e.message;
    }
  };

  api('session')
    .then(show)
    .catch(() => {});
})();
