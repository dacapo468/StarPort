'use strict';
globalThis.StarportDownloads = (() => {
  const reasons = {
    network: '网络连接中断，请重试。',
    timeout: '下载超时，请重试。',
    tls: '无法验证下载站点的证书。',
    http: '下载源未返回有效文件。',
    integrity: '文件校验失败，请重新获取原包。',
    proxy_unreachable: '无法连接代理，请检查代理地址或 TUN 模式。',
    proxy_auth: '代理认证失败，请检查代理设置。',
    proxy_unsupported: '当前代理配置不受支持。请改用 HTTP 代理或离线安装。'
  };
  const proxies = {
    environment: '使用环境变量代理',
    windows: '使用 Windows 系统代理',
    direct: '未检测到代理',
    bypass: '按代理绕过规则直连',
    offline: '使用本机离线文件'
  };
  function detail(status, t) {
    return [Object.hasOwn(reasons, status?.reason) && t(reasons[status.reason]),
      Object.hasOwn(proxies, status?.proxy) && t(proxies[status.proxy])].filter(Boolean).join(' · ');
  }
  return { detail };
})();
