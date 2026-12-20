const safeFile = /^[a-z0-9_]+\.(?:png|webp|svg)$/;
const versioned = (file, version) => '/world/assets/' + file +
  (version ? '?v=' + encodeURIComponent(version) : '');

export function assetImageUrls(entry, webp = true) {
  const workshopUrl = globalThis.StarportWorldPlayerSkins?.workshopPlayerAssetUrl?.(entry);
  if (workshopUrl) return [workshopUrl];
  if (!safeFile.test(entry?.file || '')) return [];
  const fallback = versioned(entry.file, entry.pngVersion);
  return webp && safeFile.test(entry.webp || '') && entry.webp.endsWith('.webp')
    ? [versioned(entry.webp, entry.webpVersion), fallback] : [fallback];
}

function imageReady(image, url, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    let done = false;
    const timer = setTimeout(() => finish(new Error('图片请求超时')), 20_000);
    const abort = () => finish(signal.reason);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      image.onload = image.onerror = null;
      if (error) {
        image.removeAttribute('src');
        reject(error);
      } else resolve(image);
    }
    signal.addEventListener('abort', abort, { once: true });
    image.onerror = () => finish(new Error('无法加载 ' + url));
    image.onload = () => {
      if (image.decode) image.decode().then(() => finish(), finish);
      else finish();
    };
    image.src = url;
  });
}

let webpSupport;
export function supportsWebp() {
  return webpSupport ??= new Promise(resolve => {
    const image = new Image();
    const timer = setTimeout(() => finish(false), 300);
    function finish(supported) {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(supported);
    }
    image.onload = () => finish(image.width === 1);
    image.onerror = () => finish(false);
    // Lossless 1 × 1 WebP with a non-opaque alpha channel.
    image.src = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAEAdQtn6VtoCBiOh/AAA=';
  });
}

export async function loadAssetImage(entry, signal) {
  let error;
  for (const url of assetImageUrls(entry, await supportsWebp())) {
    if (signal.aborted) throw signal.reason;
    try { return await imageReady(new Image(), url, signal); }
    catch (failure) { error = failure; }
  }
  throw error || new Error('图片文件名无效');
}

export async function setAssetThumbnail(image, entry, signal) {
  const [primary, fallback] = assetImageUrls(entry, await supportsWebp());
  if (!primary || signal.aborted) return;
  if (fallback) image.addEventListener('error', () => { image.src = fallback; }, { once: true, signal });
  image.src = primary;
}
