import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isTailscaleIp } from './mobile-tailscale.mjs';
export { isTailscaleIp, probeTailscale } from './mobile-tailscale.mjs';

const virtual = /mihomo|clash|vmware|vmnet|virtualbox|vethernet|hyper-v|docker|wsl|loopback|sing-box|teredo|isatap/i;
const physical = /wlan|wi-?fi|ethernet|以太网|无线|^en0$/i;
const privateIp = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

export function scanMobileNetwork(interfaces = networkInterfaces()) {
  const lan = [], tail = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (virtual.test(name)) continue;
    for (const {address,internal} of entries || []) {
      if (internal || isIP(address) !== 4 || /^(198\.(18|19)\.|169\.254\.)/.test(address)) continue;
      if (isTailscaleIp(address)) tail.push(address);
      else if (privateIp.test(address)) lan.push({name,ip:address});
    }
  }
  lan.sort((a,b) => Number(physical.test(b.name))-Number(physical.test(a.name)));
  return {lan:lan.filter(({ip},index) => lan.findIndex(x => x.ip === ip) === index),tailscaleIp:tail[0] || null,magicDns:null};
}

export function validatePublicUrl(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 253 || !/^https:\/\/[^/\\?#@\s]+\/?$/i.test(value)) {
    throw Object.assign(Error('请输入 HTTPS 地址，例如 https://starport.example.com'),{status:400});
  }
  try { return new URL(value).origin; }
  catch { throw Object.assign(Error('请输入 HTTPS 地址，例如 https://starport.example.com'),{status:400}); }
}

export function mobileAddresses(scan, port, {lanIp,publicUrl} = {}) {
  const lan = scan.lan.find(row => row.ip === lanIp) || scan.lan[0] || null;
  const direct = ip => ip && port ? 'http://'+ip+':'+port : null;
  const lanUrl = direct(lan?.ip);
  const tailscaleUrl = direct(scan.tailscaleIp) || direct(scan.magicDns);
  let funnelUrl=null;
  try { funnelUrl=validatePublicUrl(scan.funnelUrl); } catch {}
  return {
    lan, otherLanIps:scan.lan.filter(row => row !== lan), tailscaleIp:scan.tailscaleIp,
    magicDns:scan.magicDns, lanUrl, funnelUrl, tailscaleUrl, publicUrl:publicUrl || null,
    urls:[...new Set([lanUrl,funnelUrl,tailscaleUrl,publicUrl].filter(Boolean))]
  };
}
