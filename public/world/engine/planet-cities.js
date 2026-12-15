export const PLANET_CITIES = [
  ['北京', 'Beijing', 39.9, 116.4, 'Asia/Shanghai', 8],
  ['上海', 'Shanghai', 31.2, 121.5, 'Asia/Shanghai', 8],
  ['广州', 'Guangzhou', 23.1, 113.3, 'Asia/Shanghai', 8],
  ['成都', 'Chengdu', 30.7, 104.1, 'Asia/Shanghai', 8],
  ['杭州', 'Hangzhou', 30.3, 120.2, 'Asia/Shanghai', 8],
  ['台北', 'Taipei', 25.1, 121.5, 'Asia/Taipei', 8],
  ['香港', 'Hong Kong', 22.3, 114.2, 'Asia/Hong_Kong', 8],
  ['东京', 'Tokyo', 35.7, 139.7, 'Asia/Tokyo', 9],
  ['首尔', 'Seoul', 37.6, 127, 'Asia/Seoul', 9],
  ['新加坡', 'Singapore', 1.3, 103.8, 'Asia/Singapore', 8],
  ['新德里', 'New Delhi', 28.6, 77.2, 'Asia/Kolkata', 5.5],
  ['悉尼', 'Sydney', -33.9, 151.2, 'Australia/Sydney', 10],
  ['伦敦', 'London', 51.5, -0.1, 'Europe/London', 0],
  ['巴黎', 'Paris', 48.9, 2.4, 'Europe/Paris', 1],
  ['特罗姆瑟', 'Tromsø', 69.6, 19, 'Europe/Oslo', 1],
  ['纽约', 'New York', 40.7, -74, 'America/New_York', -5],
  ['旧金山', 'San Francisco', 37.8, -122.4, 'America/Los_Angeles', -8],
  ['温哥华', 'Vancouver', 49.3, -123.1, 'America/Vancouver', -8],
].map(([zh, en, lat, lon, timezone, offset]) => ({ zh, en, lat, lon, timezone, utcOffsetSeconds: offset * 3600 }));

// Common characters in place names. Keep this independent of the server-side city list.
const simplified = new Map(
  ('臺台 紐纽 約约 東东 倫伦 廣广 蘇苏 漢汉 慶庆 瀋沈 鄭郑 長长 廈厦 門门 灣湾 崗岗 橫横 濱滨 爾尔 溫温 ' +
  '舊旧 羅罗 圖图 灘滩 磯矶 頓顿 華华 蘭兰 喬乔 齊齐 龍龙 陽阳 陰阴 寧宁 遼辽 遠远 撫抚 順顺 錦锦 營营 ' +
  '鐵铁 島岛 馬马 鳥鸟 鶴鹤 雞鸡 雙双 鴨鸭 綏绥 連连 鹽盐 鎮镇 遷迁 揚扬 錫锡 紹绍 贛赣 饒饶 鷹鹰 萊莱 ' +
  '煙烟 濰潍 臨临 開开 頂顶 駐驻 濟济 岡冈 嶽岳 張张 懷怀 婁娄 關关 雲云 欽钦 貴贵 賀贺 來来 瀘泸 綿绵 ' +
  '樂乐 達达 廬庐 凱凯 銅铜 畢毕 麗丽 臘腊 滄沧 薩萨 壩坝 銀银 隴陇 蘆芦 烏乌 魯鲁 瑪玛 楊杨 薊蓟 蓮莲 ' +
  '義义 沖冲 繩绳 譚谭 邁迈 飯饭 賓宾 聖圣 裡里 裏里 魚鱼 際际 區区 別别 縣县 萬万 勞劳 韋韦 亞亚 諾诺 ' +
  '貝贝 費费 澤泽 燦灿 電电 劍剑 謝谢 覺觉 龐庞 莊庄 呂吕 晉晋 運运 蕪芜 鄉乡 餘余 棗枣 許许 荊荆 隨随 ' +
  '潛潜 榮荣 紀纪 紮扎 飛飞 資资 內内 紅红 維维 豐丰 箋笺 寬宽 應应 誼谊 園园 奧奥 愛爱 頭头 無无 興兴 ' +
  '納纳 兒儿 戶户 熱热 盧卢 徹彻 庫库 陸陆 靜静 館馆 寶宝 嶺岭 節节 峽峡 則则 吳吴 衛卫 瓊琼 鄲郸 巖岩 ' +
  '輔辅 麥麦 峴岘 葉叶 參参 黃黄 涼凉 滿满 鞏巩 陝陕 滬沪 粵粤 閩闽').split(' ').map(pair => [...pair]),
);

export function normalizeCityName(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').trim().toLowerCase()
    .replace(/\p{Script=Han}/gu, char => simplified.get(char) ?? char)
    .normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC')
    .replace(/\s+city$|(?:特别行政区|特别市|(?<=\p{Script=Han})市)$/u, '');
}

export function nearbyCityCoordinates(a, b) {
  return Math.abs(a.lat - b.lat) <= .15 + 1e-9 && Math.abs(a.lon - b.lon) <= .15 + 1e-9;
}

const presetAliases = {
  台北: ['Taibei'], 香港: ['Xianggang'], 东京: ['Dongjing'], 首尔: ['Shouer'],
  新加坡: ['Xinjiapo'], 新德里: ['Xindeli'], 悉尼: ['Xini'], 伦敦: ['Lundun'], 巴黎: ['Bali'],
  特罗姆瑟: ['Tromso', 'Teluomuse'], 纽约: ['Niuyue'], 旧金山: ['Jiujinshan'], 温哥华: ['Wengehua'],
};

export function cityNames(city) {
  const zh = normalizeCityName(city.zh);
  return [...new Set([zh, city.en, city.name, ...(presetAliases[zh] ?? [])].map(normalizeCityName).filter(Boolean))];
}

const inlandNames = new Set(['北京', 'beijing', '成都', 'chengdu', '新德里', 'new delhi', '伦敦', 'london',
  '巴黎', 'paris', '首尔', 'seoul']);
const coastalNames = new Set([
  ...PLANET_CITIES.filter(city => !inlandNames.has(city.en.toLowerCase())).flatMap(city => [city.zh, city.en.toLowerCase()]),
  ...'青岛|qingdao|厦门|xiamen|大连|dalian|三亚|sanya|深圳|shenzhen|珠海|zhuhai|宁波|ningbo|福州|fuzhou|天津|tianjin|烟台|yantai|威海|weihai|海口|haikou|北海|beihai|泉州|quanzhou|温州|wenzhou|汕头|shantou|澳门|macao|macau|釜山|busan|仁川|incheon|济州|jeju|横滨|yokohama|大阪|osaka|神户|kobe|福冈|fukuoka|那霸|naha|冲绳|okinawa|洛杉矶|los angeles|圣迭戈|san diego|西雅图|seattle|迈阿密|miami|波士顿|boston|檀香山|honolulu|墨尔本|melbourne|布里斯班|brisbane|奥克兰|auckland|里斯本|lisbon|巴塞罗那|barcelona|尼斯|nice|马赛|marseille|那不勒斯|naples|威尼斯|venice|雅典|athens|伊斯坦布尔|istanbul|孟买|mumbai|曼谷|bangkok|胡志明市|ho chi minh city|马尼拉|manila|雅加达|jakarta|迪拜|dubai|开普敦|cape town|里约热内卢|rio de janeiro|布宜诺斯艾利斯|buenos aires|利马|lima'.split('|'),
]);

// Short segments near common populated coasts. Keep the tolerance narrow so
// coordinates can recover a missing city name without classifying inland regions.
const coastalSegments = [
  [[21.9, 113.5], [22.5, 114.3]], [[23.3, 116.8], [24.5, 118.1]],
  [[30.8, 121.9], [31.3, 121.8]], [[35.9, 120.2], [36.2, 120.5]],
  [[35.3, 139.7], [35.6, 140.0]], [[34.6, 135.4], [34.7, 135.1]],
  [[47.4, -122.4], [47.7, -122.4]], [[37.5, -122.5], [37.8, -122.5]],
  [[32.7, -117.2], [34.0, -118.5]], [[40.5, -74.1], [40.7, -73.9]],
  [[41.3, 2.2], [41.5, 2.3]], [[43.5, 7.0], [43.7, 7.3]],
  [[-34.0, 151.2], [-33.7, 151.3]], [[-37.9, 144.9], [-38.1, 145.1]],
  [[-23.0, -43.4], [-22.9, -43.1]], [[-12.2, -77.0], [-12.0, -77.2]],
];

export function isCoastalCity(location) {
  const names = [location?.name, location?.zh, location?.en]
    .filter(value => typeof value === 'string')
    .map(value => value.normalize('NFKC').split(/[,，]/)[0].trim().toLowerCase().replace(/市$/, ''));
  if (names.some(name => inlandNames.has(name))) return false;
  if (names.some(name => coastalNames.has(name))) return true;
  const { lat, lon } = location ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (PLANET_CITIES.some(city => coastalNames.has(city.en.toLowerCase()) &&
    Math.hypot(lat - city.lat, (lon - city.lon) * Math.cos(lat * Math.PI / 180)) <= .16)) return true;
  return coastalSegments.some(([[lat1, lon1], [lat2, lon2]]) => {
    const scale = Math.cos(lat * Math.PI / 180);
    const dx = (lon2 - lon1) * scale, dy = lat2 - lat1;
    const x = (lon - lon1) * scale, y = lat - lat1;
    const u = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - dx * u, y - dy * u) <= .16;
  });
}

export function isRainyCoastalNight(environment) {
  return (environment?.clockMode ?? environment?.source) === 'real' &&
    environment.phase === 'night' && ['rain', 'storm'].includes(environment.weather) && isCoastalCity(environment.location);
}

export function coarseCoordinate(value, limit) {
  if (!Number.isFinite(value) || Math.abs(value) > limit) return null;
  return Math.round(value * 10) / 10 || 0;
}

export function offlineCities(q, lang) {
  const search = normalizeCityName(q);
  if (!search) return [];
  const exact = [], partial = [];
  for (const city of PLANET_CITIES) {
    const names = cityNames(city);
    if (names.includes(search)) exact.push(city);
    else if (names.some(name => name.includes(search))) partial.push(city);
  }
  return [...exact, ...partial].slice(0, 10).map(city => ({ ...city, name: city[lang] }));
}
