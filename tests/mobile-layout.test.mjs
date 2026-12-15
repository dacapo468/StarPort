import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');

class Element {
  dataset = {};
  attrs = new Map();
  children = [];
  hidden = false;
  style = {};
  classes = new Set();
  classList = {
    contains: name => this.classes.has(name),
    remove: name => this.classes.delete(name),
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name)
  };
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  prepend(node) { this.children.unshift(node); }
  setAttribute(key, value) { this.attrs.set(key, value); }
  getAttribute(key) { return this.attrs.get(key); }
  removeAttribute(key) { this.attrs.delete(key); }
  toggleAttribute(key, on) { if (on) this.setAttribute(key, ''); else this.removeAttribute(key); }
  events = {};
  addEventListener(type, fn) { this.events[type] = fn; }
  dispatch(type) { this.events[type]?.({ preventDefault() {} }); }
  querySelectorAll() { return this.children; }
  querySelector() { return this.child ||= new Element(); }
  scrollIntoView(options) { this.scrollOptions = options; }
  cloneNode() { return new Element(); }
  contains(node) { return this === node || this.children.includes(node); }
  click() { return this.onclick?.({currentTarget:this}); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatch('close'); }
  focus() { this.focused = true; }
}

function load(name, globals = {}) {
  const nodes = new Map();
  function $(id) {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  }
  const document = { getElementById: id => $('#' + id), querySelector: () => null, hidden:false,
    events:{}, addEventListener(type, fn) { this.events[type] = fn; }
  };
  const context = { $, document, t: (text, params) => context.StarportI18n.t(text, params), ...globals };
  runInNewContext(read('i18n.js'), context);
  return { $, context, document, run: () => runInNewContext(read(name), context) };
}

for (const [language, bridge] of [['zh', true], ['en', false]]) {
  test('mobile sidebar connects through ' + (bridge ? 'the native bridge' : 'the web hub'), () => {
    const destinations = [];
    const { $, context, document, run } = load('mobile-connect.js', {
      window: bridge ? { StarportMobileHost: { openComputers: () => destinations.push('native') } } : {},
      location: { assign: url => destinations.push(url) }
    });
    document.querySelector = selector => ({ content: selector.includes('channel') ? '1' : 'sample_user' });
    context.StarportI18n.setLanguage(language);
    const button = $('#mobile-connect'), label = new Element(), svg = new Element();
    button.querySelector = selector => selector === 'b' ? label : svg;
    button.hidden = true;
    button.setAttribute('aria-haspopup', 'dialog');
    $('#sidebar').classes.add('open');
    run();
    assert.equal(button.hidden, false);
    assert.equal(label.dataset.i18n, '连接');
    assert.equal(label.textContent, language === 'zh' ? '连接' : 'Connect');
    assert.equal(button.title, language === 'zh' ? '切换电脑' : 'Switch computers');
    assert.equal(button.getAttribute('aria-haspopup'), undefined);
    assert.match(svg.innerHTML, /width="18" height="13".*M12 17v3m-4 0h8/);
    assert.equal($('#mobile-connect-dot').hidden, true);
    button.click();
    assert.equal($('#sidebar').classes.has('open'), false);
    $('#mobile-computers').click();
    const expected = bridge ? 'native' : '/mobile/hub/';
    assert.deepEqual(destinations, [expected, expected]);
  });
}

test('the desktop connection keeps the phone label, icon and dialog affordance', () => {
  const { $, run } = load('mobile-connect.js', { setInterval() {}, api: async () => { throw Error('offline'); } });
  const button = $('#mobile-connect');
  button.hidden = true;
  button.setAttribute('aria-haspopup', 'dialog');
  run();
  assert.equal(button.hidden, false);
  assert.equal(button.getAttribute('aria-haspopup'), 'dialog');
  const html = read('index.html').match(/<button id="mobile-connect"[\s\S]+?<\/button>/)[0];
  assert.match(html, /width="11" height="19"/);
  assert.match(html, /data-i18n="手机连接">手机连接/);
});

const lanUrl = 'http://192.168.1.10:3211';
const tailUrl = 'http://100.110.12.5:3211';
const funnelUrl = 'https://pc.example.ts.net:8443';
const customUrl = 'https://starport.example';
function desktopWizard({running = true, publicUrl = null, pairPrefix = 'pair'} = {}) {
  const calls = [], copied = [], notifications = [], intervals = new Map();
  let state = {
    running, publicUrl, devices:[],
    tailscale:{state:'running',installed:true},
    funnel:{active:false,phase:'off'},
    apk:{available:true,fileName:'StarPort-Mobile.apk',sizeBytes:342444}
  };
  const cancelledRequests = new Set();
  let nextTimer = 0, nextPairId = 0, funnelRequestError, pendingPost, pairFailure, deleteError;
  let serverPair, offline = false, losePairResponse = false, now = Date.now();
  const nowDate = class extends Date { static now() { return now; } };
  const view = () => ({
    ...state, lanUrl, tailscaleUrl:tailUrl, funnelUrl:state.funnel?.url,
    urls:[lanUrl,tailUrl,state.funnel?.url,state.publicUrl].filter(Boolean)
  });
  const fixture = load('mobile-connect.js',{
    URL, URLSearchParams, Date:nowDate, crypto:webcrypto,
    clearTimeout(id) { intervals.delete(id); },
    setTimeout(fn,ms) { const id=++nextTimer; intervals.set(id,{fn:()=>{intervals.delete(id);fn();},ms}); return id; },
    clearInterval(id) { intervals.delete(id); },
    setInterval(fn,ms) { intervals.set(++nextTimer,{fn,ms}); return nextTimer; },
    matchMedia: () => ({matches:true}),
    i18n:{locale:'en-US'},
    navigator:{clipboard:{writeText:async value => { copied.push(value); }}},
    toast:message => { notifications.push(message); },
    el:(_tag,attrs) => Object.assign(new Element(),attrs),
    api:async (path,method,data) => {
      calls.push([path,method,data]);
      if (path.startsWith('/mobile/config')) {
        if (method === 'PATCH') state = {...state,...data,running:data.enabled ?? state.running};
        return view();
      }
      if (path === '/mobile/tailscale/open-funnel-auth' || path === '/mobile/tailscale/open-download') {
        return {opened:true};
      }
      if (path === '/mobile/tailscale/funnel') {
        if (funnelRequestError) {
          const error = funnelRequestError;
          funnelRequestError = null;
          throw Error(error);
        }
        state = {...state,running:true,funnel:data.enabled
          ? {phase:'waiting-funnel-auth',active:false,busy:true,
             authUrl:'https://login.tailscale.com/f/funnel?node=fixture',
             message:'已在浏览器打开 Tailscale 授权页，请点击「Enable Funnel」，完成后将自动继续。'}
          : {phase:'off',active:false}};
        return view();
      }
      if (method === 'DELETE') {
        assert.match(path,/^\/mobile\/pair-code\?/);
        if (offline) throw Error('network unavailable');
        const query = new URL(path,customUrl).searchParams;
        const requestId = query.get('requestId'), id = query.get('id');
        const matchesRequest = requestId === serverPair?.requestId;
        if (deleteError && (!deleteError.id || deleteError.id === id)) throw Error(deleteError.message);
        const revoked = matchesRequest || id === serverPair?.id;
        if (revoked) serverPair = null;
        if (!matchesRequest) cancelledRequests.add(requestId);
        return {ok:true,revoked,cancelled:!matchesRequest};
      }
      assert.equal(path,'/mobile/pair-code');
      assert.equal(method,'POST');
      assert.match(data.requestId,/^[0-9a-f-]{36}$/);
      if (offline) throw Error('network unavailable');
      const pair = {id:pairPrefix+'-'+ ++nextPairId,code:'ABCD-EFGH',expiresAt:new Date(now+60000).toISOString(),
        urls:view().urls,link:(state.pairOrigin || state.funnel?.url || state.publicUrl || lanUrl)+'/mobile/pair',svg:'<svg/>'};
      const pending = pendingPost;
      pendingPost = null;
      if (pending) await pending;
      if (pairFailure) {
        const code = pairFailure;
        pairFailure = null;
        throw Object.assign(Error('Pairing request rejected'),{code,status:409});
      }
      if (cancelledRequests.has(data.requestId)) throw Object.assign(Error('Pairing canceled'),{code:'PAIR_CANCELLED'});
      if (data.previousId && data.previousId !== serverPair?.id) {
        throw Object.assign(Error('Pairing superseded'),{code:'PAIR_SUPERSEDED'});
      }
      serverPair = {id:pair.id,requestId:data.requestId};
      if (losePairResponse) {
        losePairResponse = false;
        throw Error('network unavailable');
      }
      return pair;
    }
  });
  fixture.run();
  return {
    ...fixture, calls, copied, notifications, intervals,
    set(changes) { state = {...state,...changes}; },
    failNextFunnel(message) { funnelRequestError = message; },
    holdNextPost() { let release; pendingPost = new Promise(resolve => { release = resolve; }); return release; },
    failNextPost(code) { pairFailure = code; },
    failDeletes(message,id) { deleteError = message && {message,id}; },
    setOffline(value) { offline = value; },
    loseNextPairResponse() { losePairResponse = true; },
    consumePair() { const {id} = serverPair; serverPair = null; return id; },
    advance(ms) { now += ms; for (const {fn} of [...intervals.values()]) fn(); },
    get posts() { return calls.filter(([path,method]) => path === '/mobile/pair-code' && method === 'POST'); },
    get requests() { return this.posts.length; },
    get serverPair() { return serverPair; },
    get revocations() { return calls.filter(([path,method]) => path.startsWith('/mobile/pair-code?') && method === 'DELETE'); },
    open:() => fixture.$('#mobile-connect').onclick(),
    show:() => fixture.$('#mobile-pair-reveal').click(),
    confirm:() => fixture.$('#mobile-pair-warning-confirm').click(),
    changeLanguage(language) {
      fixture.context.StarportI18n.setLanguage(language);
      fixture.context.StarportMobileConnect.languageChanged();
    }
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('Android and Harmony share a single Release link when the local APK is absent', async () => {
  const f = desktopWizard();
  const release = 'https://github.com/dacapo468/StarPort/releases/latest';
  f.set({ apk: { available: false, releaseUrl: release } });
  await f.open();
  const link = f.$('#mobile-apk-download');
  assert.equal(link.getAttribute('href'), release);
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noreferrer');
  assert.equal(link.getAttribute('download'), undefined);
  f.$('#mobile-tab-harmony').click();
  assert.equal(f.$('#mobile-apk').hidden, false);
  assert.equal(link.getAttribute('href'), release);
  f.$('#mobile-tab-iphone').click();
  assert.equal(f.$('#mobile-apk').hidden, true);
});

test('the desktop wizard gates pairing on a cross-network route and promotes the approval action', async () => {
  const f = desktopWizard(), {$,context,calls,copied,notifications} = f;
  const html = read('index.html').match(/<dialog id="mobile-connect-dialog"[\s\S]+?<\/dialog>/)[0];
  for (const id of ['mobile-start','mobile-ready','mobile-firewall','mobile-tail-guide','mobile-lan']) {
    assert.doesNotMatch(html,new RegExp('id="'+id+'"'));
  }
  assert.match(html,/id="mobile-funnel-finish"[^>]*class="primary-button"/);
  assert.match(html,/id="mobile-funnel-off"[^>]*class="secondary-button"/);
  assert.match(html,/受项目经费所限，星港目前不提供公共中继服务。/);
  assert.match(html,/<summary data-i18n="高级网络设置">高级网络设置<\/summary>/);
  assert.doesNotMatch(html,/\bVPN\b|MeshArc|微信|\bQQ\b/i);
  await f.open();
  assert.equal($('#mobile-pair-disabled').hidden,false);
  assert.equal($('#mobile-pair-qr').hidden,true);
  assert.equal(f.requests,0);
  $('#mobile-pair-back').onclick();
  assert.equal($('#mobile-funnel-toggle').focused,true);
  assert.equal($('#mobile-tail-step').scrollOptions.block,'start');
  assert.equal($('#mobile-progress-1').getAttribute('aria-current'),'step');
  await $('#mobile-funnel-toggle').onclick();
  assert.equal(calls.some(([path,method,data]) => path === '/mobile/tailscale/funnel' && method === 'POST' && data.enabled),true);
  assert.equal($('#mobile-funnel-auth').hidden,false);
  assert.equal($('#mobile-funnel-actions').hidden,true);
  assert.match($('#mobile-funnel-message').textContent,/Enable Funnel/);
  assert.equal(f.requests,0);
  await $('#mobile-funnel-reopen').onclick();
  assert.equal(calls.at(-1)[0],'/mobile/tailscale/open-funnel-auth');
  f.set({funnel:{phase:'active',active:true,url:funnelUrl}});
  await $('#mobile-funnel-finish').onclick();
  await flush();
  assert.equal($('#mobile-funnel-auth').hidden,true);
  assert.equal($('#mobile-remote-setup').hidden,true);
  assert.equal($('#mobile-tail-step').dataset.stepState,'done');
  assert.equal($('#mobile-funnel-status').textContent,'On · Tailscale');
  assert.equal($('#mobile-progress-2').getAttribute('aria-current'),'step');
  assert.equal($('#mobile-funnel-url').textContent,funnelUrl);
  assert.equal($('#mobile-pair-qr').hidden,true);
  assert.equal(f.requests,0);
  f.advance(3000);
  await flush();
  f.show();
  assert.equal($('#mobile-pair-warning-dialog').open,true);
  assert.equal($('#mobile-pair-warning-cancel').focused,true);
  assert.equal(f.requests,0);
  f.changeLanguage('zh');
  assert.equal($('#mobile-pair-warning-dialog').open,true);
  assert.equal(f.requests,0);
  $('#mobile-pair-warning-cancel').click();
  assert.equal($('#mobile-pair-warning-dialog').open,false);
  assert.equal($('#mobile-pair-reveal').focused,true);
  f.changeLanguage('en');
  assert.equal(f.requests,0);
  assert.equal(f.revocations.length,0);
  f.show();
  await f.confirm();
  assert.equal($('#mobile-code-hide').focused,true);
  assert.equal($('#mobile-manual').open,false);
  assert.equal($('#mobile-pair-qr').hidden,false);
  assert.equal(f.requests,1);
  assert.equal($('#mobile-origins').children.length,1);
  assert.equal($('#mobile-origins').children[0].title,funnelUrl);
  assert.equal($('#mobile-origins').children[0].dataset.online,'true');

  assert.equal($('#mobile-tab-android').getAttribute('aria-selected'),'true');
  const apk = $('#mobile-apk-download');
  assert.equal(apk.classes.has('primary-button'),true);
  assert.equal(apk.getAttribute('href'),'/api/mobile/apk');
  assert.equal(apk.getAttribute('download'),'StarPort-Mobile.apk');
  assert.equal(apk.getAttribute('target'),undefined);
  assert.doesNotMatch(html,/mobile-apk-reveal/);
  assert.deepEqual([...html.matchAll(/id="mobile-tab-(\w+)"/g)].map(([,id])=>id),['android','iphone','harmony']);
  $('#mobile-tab-android').onkeydown({key:'ArrowRight',preventDefault(){}});
  assert.equal($('#mobile-tab-iphone').focused,true);
  $('#mobile-tab-iphone').onkeydown({key:'ArrowRight',preventDefault(){}});
  assert.equal($('#mobile-tab-harmony').focused,true);
  assert.equal($('#mobile-panel-android').hidden,true);
  assert.equal($('#mobile-panel-harmony').hidden,false);
  assert.equal($('#mobile-apk').hidden,false);
  $('#mobile-tab-iphone').click();
  assert.equal($('#mobile-tab-iphone').getAttribute('aria-selected'),'true');
  assert.equal($('#mobile-panel-iphone').hidden,false);
  assert.equal($('#mobile-apk').hidden,true);
  $('#mobile-install-next').onclick();
  assert.equal($('#mobile-progress-3').getAttribute('aria-current'),'step');
  assert.equal($('#mobile-scan-title').focused,true);
  assert.equal($('#mobile-code').textContent,'ABCD-EFGH');
  assert.equal($('#mobile-pair-address').textContent,funnelUrl);
  await $('#mobile-pair-copy').onclick();
  await $('#mobile-code-copy').onclick();
  assert.deepEqual(copied,[funnelUrl,'ABCD-EFGH']);
  assert.deepEqual(notifications,['URL copied','Pairing code copied']);
  context.StarportI18n.setLanguage('zh');
  context.StarportMobileConnect.languageChanged();
  assert.equal($('#mobile-origins').children[0].text,'跨网连接 · Tailscale');
  assert.equal($('#mobile-funnel-status').textContent,'已开启 · Tailscale');
  assert.match($('#mobile-count').textContent,/秒后自动刷新/);
  await $('#mobile-funnel-off').onclick();
  assert.equal($('#mobile-pair-disabled').hidden,false);
  assert.equal($('#mobile-pair-qr').hidden,true);
  assert.equal($('#mobile-origins').children.length,0);
  assert.equal(f.requests,1);
  assert.equal($('#mobile-tail-step').dataset.stepState,'current');
});

test('a custom HTTPS address enables pairing even with an older backend and skips Tailscale setup',async () => {
  const f = desktopWizard({running:false,publicUrl:customUrl}), {$} = f;
  f.set({funnel:undefined});
  await f.open();
  assert.equal($('#mobile-funnel-toggle').textContent,'Enable remote access for your phone');
  assert.equal(f.requests,0);
  await $('#mobile-funnel-toggle').onclick();
  await flush();
  assert.equal($('#mobile-tail-step').dataset.stepState,'done');
  assert.equal(f.requests,0);
  const manual = $('#mobile-manual');
  manual.open = true;
  assert.equal($('#mobile-code-copy').disabled,true);
  assert.equal($('#mobile-code').textContent,'');
  $('#mobile-manual-reveal').click();
  assert.equal($('#mobile-pair-warning-dialog').open,true);
  assert.equal(f.requests,0);
  $('#mobile-pair-warning-dialog').dispatch('cancel');
  assert.equal($('#mobile-connect-dialog').open,true);
  assert.equal($('#mobile-manual-reveal').focused,true);
  $('#mobile-manual-reveal').click();
  manual.open = false;
  await f.confirm();
  assert.equal(manual.open,true);
  assert.equal($('#mobile-pair-address').textContent,customUrl);
  assert.equal($('#mobile-origins').children[0].text,'Custom HTTPS');
  assert.equal($('#mobile-funnel-controls').hidden,true);
  assert.equal(f.requests,1);
});

test('a stale backend QR pointing to LAN stays hidden even if custom HTTPS is configured',async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  f.set({pairOrigin:lanUrl});
  await f.open();
  f.show();
  await f.confirm();
  assert.equal(f.requests,1);
  assert.equal($('#mobile-pair-qr').hidden,true);
  assert.equal($('#mobile-pair-address').textContent,'');
  assert.equal($('#mobile-pair-error').hidden,false);
  f.set({pairOrigin:customUrl});
  await $('#mobile-code-refresh').onclick();
  assert.equal(f.posts[1][2].previousId,'pair-1');
  assert.equal(f.revocations.length,0);
  assert.equal($('#mobile-pair-qr').hidden,false);
  assert.equal($('#mobile-pair-address').textContent,customUrl);
});

test('manual refresh replaces the known code without revoking it first', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  await f.open();
  f.show();
  await f.confirm();
  const previous = f.serverPair;
  await $('#mobile-code-refresh').onclick();
  assert.equal(f.posts[1][2].previousId,previous.id);
  assert.equal(f.revocations.length,0);
  assert.equal(f.serverPair.requestId,f.posts[1][2].requestId);
  assert.equal($('#mobile-pair-qr').hidden,false);
});

for (const action of ['old paired event','hide']) {
  for (const failedRevocation of [false,true]) {
    test('an offline refresh revokes both leases on '+action+(failedRevocation ? ' even if retry is needed' : ''), async () => {
      const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
      await f.open();
      f.show();
      await f.confirm();
      const previous = f.serverPair;
      f.setOffline(true);
      await $('#mobile-code-refresh').onclick();
      assert.equal(f.serverPair.id,previous.id);
      assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
      assert.equal($('#mobile-pair-error').hidden,false);

      f.setOffline(false);
      const before = f.revocations.length;
      if (failedRevocation) f.failDeletes('network unavailable',previous.id);
      if (action === 'old paired event') context.StarportMobileConnect.changed({paired:'older-pair'});
      else $('#mobile-code-hide').click();
      assert.doesNotMatch($('#mobile-pair-status').textContent,/expired/i);
      await flush();
      const queries = f.revocations.slice(before).map(([path])=>new URL(path,customUrl).searchParams);
      assert.deepEqual(new Map(queries.map(query=>[query.get('requestId'),query.get('id')])),new Map([
        [previous.requestId,previous.id], [f.posts[1][2].requestId,null]
      ]));
      assert.equal($('#mobile-pair-locked').hidden,false);
      if (failedRevocation) {
        assert.equal(f.serverPair.id,previous.id);
        assert.match($('#mobile-pair-status').textContent,/within 60 seconds/i);
        f.failDeletes(null);
        $('#mobile-connect-close').click();
        await flush();
        const retried = new URL(f.revocations.at(-1)[0],customUrl).searchParams;
        assert.equal(retried.get('id'),previous.id);
      }
      assert.equal(f.serverPair,null);
    });
  }
}

test('a matching paired event skips only the consumed code and retries older unresolved requests', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
  await f.open();
  f.show();
  await f.confirm();
  f.setOffline(true);
  await $('#mobile-code-refresh').onclick();
  const unresolved = f.posts[1][2].requestId;

  f.setOffline(false);
  f.failDeletes('network unavailable');
  await $('#mobile-code-refresh').onclick();
  assert.equal($('#mobile-pair-qr').hidden,false);
  await flush();
  f.failDeletes(null);
  context.StarportMobileConnect.changed({paired:f.consumePair()});
  await flush();
  assert.equal($('#mobile-pair-locked').hidden,false);
  const deletions = f.revocations.map(([path])=>new URL(path,customUrl).searchParams.get('requestId'));
  assert.deepEqual(deletions,[unresolved,unresolved]);
  assert.match($('#mobile-pair-status').textContent,/old QR code expired/i);
});

test('a lost refresh response is canceled when a later retry finds its predecessor superseded', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  await f.open();
  f.show();
  await f.confirm();
  const predecessorId = f.serverPair.id;
  f.loseNextPairResponse();
  await $('#mobile-code-refresh').onclick();
  const unconfirmed = f.serverPair;
  assert.notEqual(unconfirmed.id,predecessorId);
  await $('#mobile-code-refresh').onclick();
  await flush();
  assert.equal(f.posts[2][2].previousId,predecessorId);
  assert.equal($('#mobile-pair-locked').hidden,false);
  assert.equal($('#mobile-pair-error').hidden,true);
  assert.equal(f.serverPair,null);
  assert.equal(f.revocations.length,1);
  assert.equal(new URL(f.revocations[0][0],customUrl).searchParams.get('requestId'),unconfirmed.requestId);
});

test('an issued QR with a mismatched address is revoked when hidden', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  f.set({pairOrigin:lanUrl});
  await f.open();
  f.show();
  await f.confirm();
  const mismatch = f.serverPair;
  assert.equal($('#mobile-pair-error').hidden,false);
  $('#mobile-code-hide').click();
  await flush();
  assert.equal(f.serverPair,null);
  assert.equal(new URL(f.revocations[0][0],customUrl).searchParams.get('id'),mismatch.id);
});

for (const action of ['hide','close','background']) {
  test('a late QR response stays hidden after '+action, async () => {
    const f = desktopWizard({publicUrl:customUrl}), {$,document} = f;
    await f.open();
    const release = f.holdNextPost();
    f.show();
    const pending = f.confirm();
    const post = f.calls.at(-1);
    assert.equal(post[1],'POST');
    if (action === 'hide') $('#mobile-code-hide').click();
    else if (action === 'close') $('#mobile-connect-close').click();
    else {
      document.hidden = true;
      document.events.visibilitychange();
    }
    assert.equal(f.revocations.length,1);
    assert.equal(new URL(f.revocations[0][0],customUrl).searchParams.get('requestId'),post[2].requestId);
    release();
    await pending;
    if (action === 'close') await f.open();
    if (action === 'background') {
      document.hidden = false;
      document.events.visibilitychange();
    }
    f.advance(61000);
    await flush();
    assert.equal($('#mobile-pair-locked').hidden,false);
    assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
    assert.equal($('#mobile-code').textContent,'');
    assert.equal($('#mobile-code-copy').disabled,true);
    assert.equal(f.requests,1);
  });
}

test('only an already revealed pairing rotates at expiry and removes the old secret first', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  await f.open();
  f.show();
  await f.confirm();
  assert.ok($('#mobile-pair-qr').getAttribute('src'));
  const release = f.holdNextPost();
  f.advance(60000);
  assert.equal(f.requests,2);
  assert.equal(f.posts[1][2].previousId,'pair-1');
  assert.equal(f.revocations.length,0);
  assert.equal($('#mobile-pair-loading').hidden,false);
  assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
  assert.equal($('#mobile-code').textContent,'');
  release();
  await flush();
  assert.ok($('#mobile-pair-qr').getAttribute('src'));
});

for (const via of ['matching event','old event','event during issuance','old event after renewal','poll','poll during renewal','poll after renewal']) {
  test('a new phone detected via '+via+' collapses pairing and never rotates', async () => {
    const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
    await f.open();
    const pendingInitial = via === 'event during issuance' ? f.holdNextPost() : null;
    f.show();
    const initial = f.confirm();
    if (!pendingInitial) await initial;
    const pendingRenewal = via === 'poll during renewal' ? f.holdNextPost() : null;
    if (pendingRenewal || via.endsWith('after renewal')) {
      f.advance(60000);
      await flush();
      assert.equal(f.requests,2);
    }
    f.set({devices:[{id:'new-phone',name:'New phone',lastSeenAt:new Date().toISOString()}]});
    if (via.includes('event')) {
      context.StarportMobileConnect.changed({paired:via === 'old event' ? 'old-pair' : 'pair-1'});
    } else f.advance(pendingRenewal || via === 'poll after renewal' ? 15000 : 3000);
    pendingInitial?.();
    pendingRenewal?.();
    await initial;
    await flush();
    const before = f.requests;
    assert.equal($('#mobile-pair-locked').hidden,false);
    assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
    assert.match($('#mobile-pair-status').textContent,/new phone paired/i);
    assert.equal($('#mobile-devices').children.length,1);
    if (via === 'matching event') {
      assert.equal(f.revocations.length,0);
    } else {
      assert.equal(f.revocations.length,pendingRenewal ? 2 : 1);
      const revoked = new URL(f.revocations.at(-1)[0],customUrl).searchParams;
      assert.equal(revoked.get('requestId'),f.posts.at(-1)[2].requestId);
      assert.equal(revoked.get('id'),pendingInitial || pendingRenewal ? null : 'pair-'+before);
      if (pendingRenewal) {
        const previous = new URL(f.revocations[0][0],customUrl).searchParams;
        assert.equal(previous.get('requestId'),f.posts[0][2].requestId);
        assert.equal(previous.get('id'),'pair-1');
      }
    }
    f.advance(61000);
    await flush();
    assert.equal(f.requests,before);
  });
}

test('a superseded automatic renewal quietly closes and synchronizes devices', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  await f.open();
  f.show();
  await f.confirm();
  const syncs = f.calls.filter(([path]) => path === '/mobile/config').length;
  f.failNextPost('PAIR_SUPERSEDED');
  f.advance(60000);
  await flush();
  assert.equal(f.posts[1][2].previousId,'pair-1');
  assert.equal($('#mobile-pair-locked').hidden,false);
  assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
  assert.equal($('#mobile-pair-error').hidden,true);
  assert.equal(f.calls.filter(([path]) => path === '/mobile/config').length,syncs+1);
  assert.deepEqual(f.notifications,[]);
  assert.equal(f.revocations.length,0);
});

test('a duplicate delayed pairing event cannot claim expiry if revocation fails', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
  await f.open();
  f.show();
  await f.confirm();
  f.failDeletes('network unavailable');
  const event = {paired:'older-pair'};
  context.StarportMobileConnect.changed(event);
  context.StarportMobileConnect.changed(event);
  assert.match($('#mobile-pair-status').textContent,/new phone paired/i);
  assert.doesNotMatch($('#mobile-pair-status').textContent,/expired/i);
  await flush();
  assert.match($('#mobile-pair-status').textContent,/within 60 seconds/i);
  assert.equal(f.revocations.length,1);
});

for (const timing of ['shown','response pending']) {
  test('replacement only hides the window holding the replaced ID, including when '+timing, async () => {
    const old = desktopWizard({publicUrl:customUrl});
    const current = desktopWizard({publicUrl:customUrl,pairPrefix:'current'});
    await old.open();
    await current.open();
    const release = timing === 'response pending' ? old.holdNextPost() : null;
    old.show();
    const oldPost = old.confirm();
    if (!release) await oldPost;
    current.show();
    await current.confirm();
    const event = {pairingReplaced:'pair-1'};
    old.context.StarportMobileConnect.changed(event);
    current.context.StarportMobileConnect.changed(event);
    release?.();
    await oldPost;
    await flush();
    assert.match(old.$('#mobile-pair-status').textContent,/another window/i);
    assert.equal(old.$('#mobile-pair-qr').hidden,true);
    assert.equal(old.revocations.length,0);
    assert.equal(current.$('#mobile-pair-qr').hidden,false);
    assert.equal(current.revocations.length,0);
    old.advance(61000);
    await flush();
    assert.equal(old.requests,1);
  });
}

test('reopening clears prior notices and pairing events that arrived while closed', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
  await f.open();
  f.show();
  await f.confirm();
  context.StarportMobileConnect.changed({paired:'pair-1'});
  assert.match($('#mobile-pair-status').textContent,/new phone paired/i);
  $('#mobile-connect-close').click();
  context.StarportMobileConnect.changed({paired:'late-pair'});
  await f.open();
  assert.match($('#mobile-pair-status').textContent,/when you're ready/i);
  assert.equal(f.requests,1);
  assert.equal(f.revocations.length,0);
});

test('the device shortcut focuses the heading even without animation support', async () => {
  const f = desktopWizard({publicUrl:customUrl}), {$} = f;
  await f.open();
  $('#mobile-jump-devices').click();
  assert.equal($('#mobile-devices-title').focused,true);
  assert.equal($('#mobile-devices-section').scrollOptions.block,'start');
});

for (const error of ['404 Not Found','network unavailable']) {
  test('revocation failure keeps QR hidden and shows the expiry fallback: '+error, async () => {
    const f = desktopWizard({publicUrl:customUrl}), {$} = f;
    await f.open();
    f.show();
    await f.confirm();
    f.failDeletes(error);
    $('#mobile-code-hide').click();
    assert.equal($('#mobile-pair-qr').getAttribute('src'),undefined);
    await flush();
    assert.match($('#mobile-pair-status').textContent,/within 60 seconds/);
    assert.equal($('#mobile-pair-error').hidden,true);
    f.changeLanguage('zh');
    assert.match($('#mobile-pair-status').textContent,/60 秒失效/);
    $('#mobile-connect-close').click();
    assert.equal(f.revocations.length,2);
    assert.equal(new URL(f.revocations[0][0],customUrl).searchParams.get('id'),'pair-1');
    assert.equal(f.requests,1);
  });
}

for (const reason of ['route changed','route offline','closed','pairing changed']) {
  test('an open warning is canceled when '+reason, async () => {
    const f = desktopWizard({publicUrl:customUrl}), {$,context} = f;
    await f.open();
    f.show();
    if (reason === 'closed') $('#mobile-connect-close').click();
    else {
      if (reason === 'route changed') f.set({publicUrl:'https://different.example'});
      if (reason === 'route offline') f.set({running:false});
      context.StarportMobileConnect.changed({pairingChanged:reason === 'pairing changed'});
      await flush();
    }
    assert.equal($('#mobile-pair-warning-dialog').open,false);
    await f.confirm();
    assert.equal(f.requests,0);
    assert.equal(f.revocations.length,0);
  });
}

test('the wizard explains download, login, DNS approval, and error recovery',async () => {
  const f = desktopWizard(), {$,calls} = f;
  await f.open();
  const change = async changes => {
    f.set(changes);
    f.context.StarportMobileConnect.changed();
    await flush();
  };
  await change({funnel:{phase:'download'},tailscale:{state:'missing',installed:false}});
  assert.match($('#mobile-funnel-toggle').textContent,/installed it/);
  await $('#mobile-tail-download').onclick();
  assert.equal(calls.at(-1)[0],'/mobile/tailscale/open-download');
  await change({funnel:{phase:'waiting-login'},tailscale:{state:'needs_login',installed:true}});
  assert.equal($('#mobile-funnel-toggle').hidden,true);
  assert.equal($('#mobile-funnel-login-refresh').hidden,false);
  await change({funnel:{phase:'waiting-login'},tailscale:{state:'running',installed:true}});
  assert.equal($('#mobile-funnel-auth').hidden,false);
  await change({funnel:{phase:'waiting-funnel-auth',message:'请在 Tailscale DNS 设置中开启 MagicDNS 和 HTTPS Certificates。'}});
  assert.match($('#mobile-funnel-message').textContent,/MagicDNS and HTTPS Certificates/);
  await change({funnel:{phase:'error',command:'tailscale funnel --bg 3211',error:'外网直连配置失败，请检查 Tailscale 状态后重试。'}});
  assert.equal($('#mobile-funnel-toggle').textContent,'Retry');
  assert.equal($('#mobile-funnel-fallback').hidden,false);
  await $('#mobile-funnel-copy-command').onclick();
  assert.deepEqual(f.copied,['tailscale funnel --bg 3211']);
  await change({funnel:undefined});
  assert.equal($('#mobile-funnel-toggle').disabled,true);
  assert.match($('#mobile-funnel-message').textContent,/restart/i);
  assert.equal(f.requests,0);
});

test('reopening the wizard clears a previous setup request error', async () => {
  const f = desktopWizard(), {$} = f;
  await f.open();
  f.failNextFunnel('Enable request failed');
  await $('#mobile-funnel-toggle').onclick();
  const message = $('#mobile-funnel-message');
  assert.equal(message.textContent,'Enable request failed');
  $('#mobile-connect-close').onclick();
  const reopened = f.open();
  assert.equal(message.hidden,true);
  await reopened;
  assert.equal($('#mobile-funnel-toggle').textContent,'Enable remote access');
});

test('a background status update clears a setup error when remote access becomes ready', async () => {
  const f = desktopWizard(), {$,context} = f;
  await f.open();
  f.failNextFunnel('Enable request failed');
  await $('#mobile-funnel-toggle').onclick();
  const message = $('#mobile-funnel-message');
  assert.equal(message.textContent,'Enable request failed');
  f.set({funnel:{phase:'active',active:true,url:funnelUrl}});
  context.StarportMobileConnect.changed();
  await flush();
  assert.equal($('#mobile-tail-step').dataset.stepState,'done');
  assert.equal(message.hidden,true);
});

test('a failed close stays visible when still ready and clears on manual refresh', async () => {
  const f = desktopWizard(), {$,context,calls} = f;
  f.set({funnel:{phase:'active',active:true,url:funnelUrl}});
  await f.open();
  f.failNextFunnel('Close request failed');
  await $('#mobile-funnel-off').onclick();
  context.StarportMobileConnect.changed();
  await flush();
  const message = $('#mobile-funnel-message');
  assert.equal($('#mobile-tail-step').dataset.stepState,'done');
  assert.equal(message.hidden,false);
  assert.equal(message.textContent,'Close request failed');
  await $('#mobile-funnel-refresh').onclick();
  assert.equal(calls.at(-1)[0],'/mobile/config?refresh=1');
  assert.equal(message.hidden,true);
});

test('manual refresh while waiting for login restores the login guide after a request error', async () => {
  const f = desktopWizard(), {$,context,calls} = f;
  await f.open();
  f.failNextFunnel('Enable request failed');
  await $('#mobile-funnel-toggle').onclick();
  f.set({funnel:{phase:'waiting-login'},tailscale:{state:'needs_login',installed:true}});
  context.StarportMobileConnect.changed();
  await flush();
  const message = $('#mobile-funnel-message');
  assert.equal(message.textContent,'Enable request failed');
  assert.equal($('#mobile-funnel-login-refresh').hidden,false);
  await $('#mobile-funnel-login-refresh').onclick();
  assert.equal(calls.at(-1)[0],'/mobile/config?refresh=1');
  assert.match(message.textContent,/sign in to Tailscale/);
});

test('mobile overflow delegates actions, follows source state, and dismisses on layout changes', () => {
  const mobile = { matches: true, addEventListener: (_type, callback) => { mobile.change = callback; } };
  let observe;
  const { $, document, run } = load('mobile-topbar.js', {
    matchMedia: () => mobile,
    MutationObserver: class { constructor(callback) { observe = callback; } observe() {} },
    el: (_tag, attrs, children) => {
      const node = new Element();
      node.hidden = Boolean(attrs.hidden);
      node.textContent = attrs.text;
      if (children) node.append(...children);
      return node;
    }
  });
  const events = {};
  document.addEventListener = (type, callback) => { events[type] = callback; };
  const more = $('#mobile-topbar-more'), menu = $('#mobile-topbar-menu');
  const notify = $('#notify-toggle'), music = $('#music-player-top-btn'), latex = $('#latex-toggle');
  const exportChat = $('#export-chat');
  let delegated = 0;
  exportChat.onclick = () => { assert.equal(menu.hidden, true); delegated++; };
  notify.append(new Element(), new Element());
  latex.hidden = true;
  menu.hidden = true;
  run();
  const [musicItem, notifyItem, exportItem, latexItem] = menu.children;
  assert.equal(latexItem.hidden, true);
  more.click();
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  assert.equal(musicItem.focused, true);
  assert.equal(notifyItem.children.at(-1).textContent, 'Off');
  music.classes.add('is-playing');
  notify.setAttribute('aria-pressed', 'true');
  observe();
  assert.equal(more.classes.has('has-active-action'), true);
  assert.equal(notifyItem.getAttribute('aria-checked'), 'true');
  assert.equal(notifyItem.children.at(-1).textContent, 'On');
  assert.equal(musicItem.children.at(-1).textContent, 'Playing');
  exportItem.click();
  assert.equal(delegated, 1);
  assert.equal(more.focused, true);
  more.click();
  events.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(menu.hidden, true);
  more.click();
  events.click({ target: new Element() });
  assert.equal(menu.hidden, true);
  more.click();
  $('#features').classes.add('open');
  observe();
  assert.equal(menu.hidden, true);
  $('#features').classes.delete('open');
  more.click();
  mobile.matches = false;
  mobile.change();
  assert.equal(menu.hidden, true);
  assert.equal(more.hidden, true);
});

test('sidebar indicators follow live devices, expiry checks and unopened pairings', async () => {
  const f=desktopWizard();
  await flush();
  const visible=()=>['#mobile-connect-dot','#sidebar-mobile-dot'].map(id=>!f.$(id).hidden);
  const update=async devices=>{f.set({devices});f.context.StarportMobileConnect.changed();await flush();};
  await update([{id:'old',online:false}]);
  await f.open();f.$('#mobile-connect-close').click();
  assert.deepEqual(visible(),[false,false]);
  await update([{id:'old',online:true,lastSeenAt:new Date().toISOString()}]);
  assert.deepEqual(visible(),[true,true]);
  f.set({devices:[{id:'old',online:false}]});f.advance(91000);await flush();
  assert.deepEqual(visible(),[false,false]);
  f.context.StarportMobileConnect.changed({paired:'new'});await flush();
  assert.deepEqual(visible(),[true,true]);
  await f.open();
  assert.deepEqual(visible(),[false,false]);
});
