import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import { isIP } from 'node:net';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { qrSvg } from './qr.mjs';
import { mobileAddresses, scanMobileNetwork, validatePublicUrl } from './mobile-network.mjs';
import { createMobileTailscale, offFunnel, TAILSCALE_DOWNLOAD } from './mobile-tailscale.mjs';
import { createMobileFirewall } from './mobile-firewall.mjs';

const SETTINGS = 'mobile.link';
const FUNNEL_SETTINGS = 'mobile.funnel';
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const PAIR_MILLIS = 60000;
const PAIR_CANCEL_MILLIS = 120000;
const PAIR_CANCEL_LIMIT = 64;
const DEVICE_COOKIE = 'starport_device';
const APK_NAME = 'StarPort-Mobile.apk';
const APK_RELEASE_URL = 'https://github.com/dacapo468/StarPort/releases/latest';
const apkRelease = value => /^https:\/\/github\.com\/dacapo468\/StarPort\/releases\/(?:latest|tag\/[\w.-]+)$/.test(value || '') ? value : APK_RELEASE_URL;
const TAILSCALE_QR = qrSvg(TAILSCALE_DOWNLOAD);
const rawToken = /^sp_dev_[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const secretMatches = (a,b) => typeof a === 'string' && a.length <= 128 &&
  timingSafeEqual(Buffer.from(digest(a),'hex'),Buffer.from(digest(b),'hex'));
const fail = (message,status = 400,code) => Object.assign(Error(message),{status,code});
const validatePairRequestId = id => {
  if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
    throw fail('配对请求编号无效');
  }
};
const validatePairId = id => {
  if (id !== undefined && (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    throw fail('配对编号无效');
  }
};

const publicFiles = new Map([
  ['/mobile/pair','/mobile/pair.html'],
  ['/mobile/hub','/mobile/hub.html'],
  ['/mobile/hub/','/mobile/hub.html']
]);
const publicAsset = /^\/mobile\/(?:pair\.js|hub\.js|mobile-pages\.css|direct\.webmanifest|icon(?:-\d+|-maskable-512)?\.png|icon\.svg)$/;
export const mobilePublicPath = path => publicFiles.get(path) || (publicAsset.test(path) ? path : null);
export const mobileAdminPath = path => /^\/api\/mobile\/(?:config|pair-code|devices\/[^/]+|apk|tailscale\/(?:setup|open-download|funnel|open-funnel-auth)|firewall)$/.test(path);

export function mobileCredential(req) {
  const header = req.headers['x-starport-device'] ?? req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  const cookie = /(?:^|;\s*)starport_device=([^;]*)/.exec(req.headers.cookie || '')?.[1];
  return {value:header ?? cookie,header:header != null};
}

export function deviceCookie(token,{secure}) {
  return DEVICE_COOKIE+'='+token+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000'+(secure?'; Secure':'');
}

export class MobileLink {
  constructor({store,server,port,clients,onChange,root,openUrl,now=Date.now,scan=scanMobileNetwork,probe,
    tailscaleOptions,firewallOptions,apkPaths}) {
    Object.assign(this,{store,server,port,clients,onChange,now,scan});
    let savedFunnel=store.setting(FUNNEL_SETTINGS);
    this.tailscale=createMobileTailscale({...tailscaleOptions,openUrl,
      readFunnel:port=>savedFunnel?.port===port ? savedFunnel.funnel : null,
      saveFunnel:(port,funnel)=>{
        if (funnel.active) {
          const next={port,funnel};
          if (JSON.stringify(next)===JSON.stringify(savedFunnel)) return;
          store.setSetting(FUNNEL_SETTINGS,next);
          savedFunnel=next;
        } else if (savedFunnel?.port===port) {
          store.setSetting(FUNNEL_SETTINGS,null);
          savedFunnel=null;
        }
      }});
    this.firewall=createMobileFirewall({now,...firewallOptions});
    this.probe=probe||this.tailscale.probe;
    this.apkPaths=apkPaths||[
      join(root,'apps','mobile','dist',APK_NAME),
      join(root,'apps','mobile','android','app','build','outputs','apk','debug','app-debug.apk')
    ];
    this.tailSetup=null;
    this.tailProgress={phase:null,message:null,error:null};
    this.funnelProgress={};
    this.queue = Promise.resolve();
    this.rates = new Map();
    this.cancelledPairRequests = new Map();
    this.activePairRequests = new Map();
    this.pairGeneration = 0;
    this.tail = {};
    this.tailRefresh = null;
    this.tailChecked = -Infinity;
    this.config = store.setting(SETTINGS) || {};
    if (!this.config.computerId) {
      this.config = {enabled:false,computerId:randomUUID(),computerName:hostname().slice(0,80) || 'Starport',lanIp:null,publicUrl:null};
      store.setSetting(SETTINGS,this.config);
    }
    store.db.exec(`CREATE TABLE IF NOT EXISTS mobile_devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
      last_ip TEXT, revoked_at TEXT
    )`);
  }

  identity() {
    const {computerId,computerName} = this.config;
    return {computerId,computerName};
  }

  get currentPort() { return this.server.address()?.port ?? this.port; }

  network() {
    const scan = this.scan();
    return {...scan,tailscaleIp:scan.tailscaleIp || this.tail.tailscaleIp || null,magicDns:this.tail.magicDns || scan.magicDns || null,
      funnelUrl:this.tail.funnel?.active ? this.tail.funnel.url : null};
  }

  currentUrls() { return mobileAddresses(this.network(),this.currentPort,this.config).urls; }

  async discover({force=false}={}) {
    if (this.tailRefresh) return this.tailRefresh;
    if (!force&&this.now()-this.tailChecked < 60000) return;
    this.tailChecked = this.now();
    this.tailRefresh = Promise.resolve().then(() => this.probe({port:this.currentPort}))
      .then(tail => { this.tail = tail; },() => { this.tail = {}; })
      .finally(() => { this.tailRefresh = null; });
    return this.tailRefresh;
  }

  async apk() {
    for (const path of this.apkPaths) {
      const info=await stat(path).catch(() => null);
      if (info?.isFile()&&info.size>0) return {available:true,fileName:APK_NAME,path,sizeBytes:info.size,updatedAt:info.mtime.toISOString()};
    }
    return {available:false,fileName:APK_NAME,path:null,sizeBytes:0,updatedAt:null,releaseUrl:apkRelease(process.env.STARPORT_APK_RELEASE_URL)};
  }

  configureFunnel(enabled) {
    if (this.closing) throw fail('手机连接已关闭',409);
    if (this.funnelSetup) {
      if (this.funnelSetup.enabled===enabled) return this.funnelSetup.promise;
      throw fail('正在配置外网直连，请稍后重试。',409);
    }
    if (this.tailSetup) throw fail('正在配置 Tailscale，请稍后重试。',409);
    const refresh=async ()=>{
      if (this.tailRefresh) await this.tailRefresh;
      await this.discover({force:true});
      return this.tail;
    };
    const report=(phase,message)=>{ this.funnelProgress={phase,message}; };
    let completed=false;
    const complete=result=>{
      completed=true;
      this.funnelProgress=result;
      this.clearPairing();
      this.onChange({pairingChanged:true});
    };
    report('checking','正在检测 Tailscale…');
    const promise=(async ()=>{
      if (enabled && !this.config.enabled) await this.update({enabled:true});
      if (this.closing || enabled && !this.server.listening) throw fail('手机连接已关闭',409);
      const options={port:this.currentPort,refresh,report,onStateChange:complete};
      const result=await this.tailscale[enabled?'enableFunnel':'disableFunnel'](options);
      if (!completed) complete(result);
      return result;
    })().catch(error=>{
      complete({phase:'error',error:error.message});
      throw error;
    }).finally(()=>{ this.funnelSetup=null; });
    this.funnelSetup={enabled,promise};
    return promise;
  }

  setupTailscale(action='auto') {
    if (!['auto','install','login'].includes(action)) throw fail('Tailscale 操作无效');
    if (this.tailSetup) return this.tailSetup;
    if (this.funnelSetup || this.tailscale.funnelWatching) throw fail('正在配置外网直连，请稍后重试。',409);
    const refresh=async () => { await this.discover({force:true}); return this.tail; };
    this.tailProgress={phase:'checking',message:'正在检测 Tailscale…',error:null};
    this.tailSetup=this.tailscale.setup({action,refresh,report:(phase,message) => { this.tailProgress={phase,message,error:null}; }})
      .then(result => { this.tailProgress={...result,error:null}; return result; })
      .catch(() => {
        const error='Tailscale 自动配置未完成，请打开官网下载页。';
        this.tailProgress={phase:'error',message:null,error};
        throw fail(error,409);
      }).finally(() => { this.tailSetup=null; });
    return this.tailSetup;
  }

  devices() {
    const seen = this.now()-90000;
    const connected = new Set([...this.clients].map(client => client.deviceId));
    return this.store.db.prepare(`SELECT id,name,platform,created_at AS createdAt,
      last_seen_at AS lastSeenAt,last_ip AS lastIp FROM mobile_devices WHERE revoked_at IS NULL
      ORDER BY last_seen_at DESC`).all().map(device => ({
        ...device, connected:connected.has(device.id), online:this.server.listening && (connected.has(device.id) || Date.parse(device.lastSeenAt) >= seen)
      }));
  }

  async status({force=false}={}) {
    const port=this.currentPort;
    const [,apk,firewall]=await Promise.all([this.discover({force}),this.apk(),this.firewall.status(port)]);
    const devices = this.devices();
    const network=this.network();
    const state=this.tail.state||(network.tailscaleIp?'running':'not_installed');
    const tailscale={installed:this.tail.installed??state==='running',state,ip:network.tailscaleIp,magicDns:network.magicDns,
      authUrl:this.tail.authUrl||null,hostName:this.tail.hostName||null,busy:!!this.tailSetup,...this.tailProgress,
      ...state==='running'&&!this.tailSetup?{phase:'running',message:null,error:null}:{},canAutoInstall:!!this.tail.canAutoInstall,
      downloadUrl:this.tailscale.downloadUrl,mobileDownloadUrl:TAILSCALE_DOWNLOAD,mobileQrSvg:TAILSCALE_QR};
    const funnel={...offFunnel(),...this.tail.funnel,busy:!!this.funnelSetup||this.tailscale.funnelWatching,
      phase:null,message:null,error:null,authUrl:null,command:null,
      ...this.funnelProgress};
    if (funnel.active && (!funnel.busy || funnel.phase==='waiting-funnel-auth') && !funnel.error) {
      Object.assign(funnel,{phase:'active',authUrl:null});
    } else if (!funnel.active && funnel.phase==='active') {
      Object.assign(funnel,{phase:null,message:null});
    }
    return {...this.config,running:this.server.listening,...mobileAddresses(network,port,this.config),port,devices,apk,tailscale,firewall,funnel};
  }

  requestChannel(req) {
    const host = req.headers.host;
    if (!host || !/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)) return null;
    const lowerHost = host.toLowerCase();
    const [name,port] = lowerHost.split(':');
    const publicHost = this.config.publicUrl && new URL(this.config.publicUrl).host;
    const funnelHost = this.tail.funnel?.active && this.tail.funnel.url && new URL(this.tail.funnel.url).host;
    const isFunnelHost = funnelHost && (lowerHost===funnelHost || lowerHost===funnelHost+':443');
    const configuredHost = isFunnelHost || lowerHost===publicHost;
    const secure = configuredHost || req.headers['x-forwarded-proto'] === 'https';
    const localHost = ['127.0.0.1','localhost','10.0.2.2'].includes(name);
    const socketIp = req.socket.localAddress?.replace(/^::ffff:/,'');
    let allowed = configuredHost || localHost || (isIP(name) === 4 && name === socketIp);
    if (!allowed) {
      const network = this.network();
      allowed = network.lan.some(item => item.ip === name) || name === network.tailscaleIp || name === network.magicDns;
    }
    if (!allowed || (!configuredHost && !secure && Number(port || 80) !== this.currentPort)) return null;
    const origin = req.headers.origin;
    if (origin && (isFunnelHost
      ? origin!=='https://'+funnelHost
      : origin!=='http://'+host && !(secure && origin==='https://'+host))) return null;
    return {base:(secure?'https://':'http://')+(isFunnelHost?funnelHost:host),secure};
  }

  serialize(operation) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }

  start() {
    if (this.server.listening) return;
    return new Promise((resolve,reject) => {
      const failed = error => reject(fail('无法开启手机连接：'+error.code,409));
      this.server.once('error',failed);
      this.server.listen(this.port,'0.0.0.0',() => {
        this.server.off('error',failed);
        resolve();
      });
    });
  }

  stop() {
    void this.tailscale.cancelFunnelWatcher();
    this.clearPairing();
    if (!this.server.listening) return;
    return new Promise(resolve => {
      this.server.close(resolve);
      this.server.closeAllConnections();
    });
  }

  resume() {
    return this.serialize(async () => {
      if (this.config.enabled) {
        await this.start();
        void this.discover();
      }
    });
  }

  async close() {
    this.closing=true;
    await this.tailscale.cancelFunnelWatcher();
    await this.funnelSetup?.promise.catch(()=>{});
    return this.serialize(() => this.stop());
  }

  update(data) {
    return this.serialize(async () => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('手机连接配置无效');
      const next = {...this.config};
      if (Object.hasOwn(data,'enabled')) {
        if (typeof data.enabled !== 'boolean') throw fail('手机连接配置无效');
        next.enabled = data.enabled;
      }
      if (Object.hasOwn(data,'computerName')) {
        if (typeof data.computerName !== 'string' || !data.computerName.trim() || Array.from(data.computerName.trim()).length > 48) {
          throw fail('电脑名称应为 1–48 个字符');
        }
        next.computerName = data.computerName.trim();
      }
      if (Object.hasOwn(data,'publicUrl')) next.publicUrl = validatePublicUrl(data.publicUrl);
      if (Object.hasOwn(data,'lanIp')) {
        if (data.lanIp !== null && !this.network().lan.some(row => row.ip === data.lanIp)) throw fail('局域网地址已变化');
        next.lanIp = data.lanIp;
      }
      const wasRunning = this.server.listening;
      if (next.enabled) await this.start();
      try { this.store.setSetting(SETTINGS,next); }
      catch (error) {
        if (!wasRunning) await this.stop();
        throw error;
      }
      this.config = next;
      this.clearPairing();
      if (!next.enabled) await this.stop();
      this.onChange({pairingChanged:true});
      return this.status();
    });
  }

  clearPairing() {
    this.pairing = null;
    this.pairGeneration++;
  }

  pruneCancelledPairRequests(now) {
    for (const [id,expiresAt] of this.cancelledPairRequests) {
      if (expiresAt <= now) this.cancelledPairRequests.delete(id);
    }
  }

  revokePairing({id,requestId} = {}) {
    validatePairId(id);
    validatePairRequestId(requestId);
    if (id === undefined && requestId === undefined) throw fail('缺少配对编号或请求编号');
    const matchesRequest = Boolean(requestId && this.pairing?.requestId === requestId);
    const revoked = matchesRequest || Boolean(id && this.pairing?.id === id);
    const active = this.activePairRequests.get(requestId);
    if (active) active.cancelled = true;
    const cancelled = Boolean(requestId && (active || !matchesRequest));
    if (revoked) this.pairing = null;
    if (cancelled) {
      const now = this.now();
      this.pruneCancelledPairRequests(now);
      this.cancelledPairRequests.delete(requestId);
      if (this.cancelledPairRequests.size >= PAIR_CANCEL_LIMIT) {
        this.cancelledPairRequests.delete(this.cancelledPairRequests.keys().next().value);
      }
      this.cancelledPairRequests.set(requestId,now+PAIR_CANCEL_MILLIS);
    }
    return {ok:true,revoked,cancelled};
  }

  async issuePairing({requestId,previousId} = {}) {
    validatePairRequestId(requestId);
    validatePairId(previousId);
    const generation = this.pairGeneration;
    const handle = {cancelled:false};
    const checkRequest = () => {
      this.pruneCancelledPairRequests(this.now());
      if (previousId && this.pairing?.id !== previousId) {
        throw fail('原配对码已失效，请重新查看二维码。',409,'PAIR_SUPERSEDED');
      }
      if (handle.cancelled || this.cancelledPairRequests.has(requestId) || this.pairGeneration !== generation) {
        throw fail('配对请求已取消，请重新查看二维码。',409,'PAIR_CANCELLED');
      }
    };
    checkRequest();
    if (this.activePairRequests.has(requestId)) throw fail('配对请求正在处理中，请稍后重试。',409);
    if (requestId) this.activePairRequests.set(requestId,handle);
    try {
      await this.discover();
      checkRequest();
    } finally {
      if (requestId) this.activePairRequests.delete(requestId);
    }
    if (!this.config.enabled || !this.server.listening) throw fail('请先开启手机连接',409);
    const {urls,funnelUrl,publicUrl} = mobileAddresses(this.network(),this.currentPort,this.config);
    if (!urls.length) throw fail('未找到可用网络地址',409);
    const characters = Array.from({length:8},() => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const record = {
      id:randomUUID(), code:characters.slice(0,4)+'-'+characters.slice(4),
      qrSecret:randomBytes(24).toString('base64url'),
      expiresAt:new Date(this.now()+PAIR_MILLIS).toISOString()
    };
    const {computerId:id,computerName:n} = this.identity();
    const payload = Buffer.from(JSON.stringify({v:1,id,n,s:record.qrSecret,u:urls})).toString('base64url');
    const primary = funnelUrl || publicUrl || urls[0];
    const link = primary+'/mobile/pair#d='+payload;
    let svg;
    try { svg = qrSvg(link); }
    catch { svg = qrSvg(link,{level:'L'}); }
    const replacedId = this.pairing?.id;
    this.pairing = {...record,characters,attempts:0,requestId};
    if (replacedId) this.onChange({pairingReplaced:replacedId});
    return {...record,urls,link,svg};
  }

  pair(data,ip) {
    if (!this.config.enabled || !this.server.listening) throw fail('手机连接已关闭',403);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('配对数据无效');
    const now = this.now();
    const pairing = this.pairing;
    const limit = this.rates.get(ip);
    if (limit?.until > now && limit.attempts >= 12) throw fail('尝试次数过多，请稍后再试',429,'PAIR_RATE_LIMIT');
    if (!pairing || Date.parse(pairing.expiresAt) <= now) throw fail('配对码已过期或已使用',410,'PAIR_EXPIRED');
    const normalized = typeof data.code === 'string' ? data.code.replaceAll('-','').trim().toUpperCase() : '';
    const secret = data.qrSecret ?? data.s ?? data.secret;
    if (!secretMatches(secret, pairing.qrSecret) && !(secret == null && secretMatches(normalized,pairing.characters))) {
      for (const [key,value] of this.rates) if (value.until <= now) this.rates.delete(key);
      if (this.rates.size >= 2048 && !this.rates.has(ip)) this.rates.delete(this.rates.keys().next().value);
      const rate = this.rates.get(ip) || {attempts:0,until:now+PAIR_MILLIS};
      rate.attempts++;
      this.rates.set(ip,rate);
      const locked = ++pairing.attempts >= 5;
      if (locked) this.pairing = null;
      throw fail(locked ? '配对码已锁定，请刷新二维码' : '配对码不正确',locked?410:401,locked?'PAIR_LOCKED':'PAIR_INVALID');
    }
    const suppliedName = data.name ?? data.deviceName;
    const name = typeof suppliedName === 'string' ? suppliedName.trim().slice(0,80) : '';
    const platform = typeof data.platform === 'string' ? data.platform.trim().slice(0,32) : '';
    const token = 'sp_dev_'+randomBytes(32).toString('base64url'), id = randomUUID(), date = new Date(now).toISOString();
    this.store.db.prepare(`INSERT INTO mobile_devices
      (id,name,platform,token_hash,created_at,last_seen_at,last_ip) VALUES (?,?,?,?,?,?,?)`)
      .run(id,name || 'Mobile device',platform || 'Web',digest(token),date,date,ip);
    this.clearPairing();
    this.onChange({paired:pairing.id});
    return {ok:true,...this.identity(),deviceId:id,deviceToken:token,urls:mobileAddresses(this.network(),this.currentPort,this.config).urls};
  }

  authorize(token,ip) {
    const row = rawToken.test(token || '') && this.store.db.prepare(
      'SELECT id, revoked_at, last_seen_at, last_ip FROM mobile_devices WHERE token_hash=?'
    ).get(digest(token));
    if (!row || row.revoked_at) return {code:row ? 'DEVICE_REVOKED' : 'DEVICE_AUTH_REQUIRED'};
    const now = this.now();
    if (row.last_ip !== ip || now-Date.parse(row.last_seen_at) >= 30000) {
      this.store.db.prepare('UPDATE mobile_devices SET last_seen_at=?,last_ip=? WHERE id=?')
        .run(new Date(now).toISOString(),ip,row.id);
    }
    return {deviceId:row.id};
  }

  revoke(id) {
    const result = this.store.db.prepare('UPDATE mobile_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
      .run(new Date(this.now()).toISOString(),id);
    if (!result.changes) throw fail('设备不存在',404);
    for (const client of this.clients) if (client.deviceId === id) {
      client.write('event: mobile-auth\ndata: {"code":"DEVICE_REVOKED"}\n\n');
      client.end();
      client.socket?.destroySoon();
      this.clients.delete(client);
    }
    this.onChange();
    return {ok:true};
  }
}
