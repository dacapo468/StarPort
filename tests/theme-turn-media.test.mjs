import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { lstat, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { createHub } from '../src/server.mjs';
import { engine } from '../src/themes/engine.mjs';
import { coverSize } from '../src/themes/ingest.mjs';
import { inboxMode, openInbox, readInbox, scanInbox, removeInbox } from '../src/themes/inbox.mjs';
import { importThemePack } from '../src/themes/pack.mjs';
import { finishTheme, imageCompanions, themeGrant, themeRequest, themeViewport, themeStreamPreview, themeText, themeFailure } from '../src/themes/turn.mjs';

const fence = '\x60\x60\x60';
const block = (theme, sources) => '主题设计完成。\n' + fence + 'starport-theme\n' +
  JSON.stringify(sources ? { theme, sources } : theme) + '\n' + fence;
const viewport = { cssW: 1600, cssH: 1000, dpr: 1.5,
  layout: { composer: { x: 400, y: 820, width: 700, height: 140 } } };
const layer = (id, asset, fit = 'cover') => ({ id, asset, fit, x: 50, y: 50, opacity: 1, blur: 0 });
const motion = duration => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
  '<circle cx="5" cy="10" r="4" fill="#ffffff"><animate attributeName="cx" values="5;15;5" dur="' +
  duration + 's" repeatCount="indefinite"/></circle></svg>');
const still = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="4"/></svg>');
const draft = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
  scene: { home: { layers: [layer('sky', 'sky.webp')] },
    chat: { layers: [layer('sky', 'sky.webp'), { ...layer('fish', 'fish.svg', 'contain'), still: 'still.svg' }] } },
  mascot: { anchor: 'composer', align: 'right', x: 0, y: 0, size: { width: 100, maxRatio: .2 },
    states: { idle: 'seal.png', working: 'seal.png' }, still: 'seal.png' } };
const registry = {
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }),
  models: async () => ({ models: [{ id: 'fixture-model' }] }),
  list: async () => [],
  record() {}
};
async function temp(t, close) {
  const path = await mkdtemp(join(tmpdir(), 'starport-theme-turn-'));
  t.after(async () => { await close?.(); await rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  return path;
}
function codex(hub, workspace) {
  return hub.store.newChat({ provider: 'codex', workspace, options: { codex: { model: 'fixture-model', permissionMode: 'ask', sandbox: 'workspace-write' } } });
}
const themeLine = (prompt, prefix) => prompt.split('\n').find(line => line.startsWith(prefix));
const callGuard = "Follow the user's latest clear instruction for each authorized partner.";
const confirmCall = 'say you have not contacted the partner and ask for one direct confirmation';
const themeInquiryCases = [
  ['让猫猫画，是否合适？', []], ['让猫猫画，可以吗？', []], ['让猫猫画，会不会好一些', []], ['让猫猫画，行吗？', []],
  ['你觉得呢，让猫猫画', []], ['让猫猫画。合适吗', []], ['让猫猫画。可以吗？', []],
  ['让猫猫画。你觉得呢', []], ['让猫猫画。算了', []], ['让猫猫画。还是不用了', []],
  ['让猫猫画。先别画', []], ['让猫猫画，算了', []], ['让猫猫画。。！？\n🫧……，可以吗？', []],
  ['让猫猫画。\n！！🫧。\n先别画', []], ['如果合适，让猫猫画一张', []],
  ['让猫猫画一张：深海风——配色柔和……是否合适', []], ['让猫猫画、叫 Sol 画鱼，深一点？', []],
  ['ask 猫猫 to draw one, would that work?', []], ['ask 猫猫 to draw one. Would that work', []],
  ['ask 猫猫 to draw one. Never mind.', []], ['if that works, ask 猫猫 to draw one', []],
  ['让猫猫画一张深海壁纸。鱼能不能慢一点？', []], ['让猫猫画一张，其他都别动', ['猫猫']],
  ['让猫猫画一张，别加什么文字', ['猫猫']], ['让猫猫画一张，不要那么亮', ['猫猫']],
  ['让猫猫画一张，深蓝或者墨绿都行', ['猫猫']], ['让猫猫画一张，构图更合适一点', ['猫猫']],
  ['让猫猫画海，叫 Sol 画鱼', ['猫猫', 'Sol']], ['ask 猫猫 to draw one, keep everything else', ['猫猫']],
  ['ask 猫猫 to draw one. Can the fish move more slowly?', []],
  ['请调用 ChatGPT 的 GPT-5.6 画一张。构图简洁', ['GPT-5.6']], ['让猫猫 3.5 画一张', ['3.5']]
];

test('theme scope requires a direct named request even with an automatic grant', () => {
  const grant = { mode: 'auto', explicit: false, canRunCollaboration: true,
    callees: [{ id: 'cat', name: '猫猫', gears: [] }, { id: 'sol', name: 'Sol', gears: [] }] };
  for (const mode of ['explicit', 'auto']) {
    for (const [text, id] of [['让猫猫画吧', 'cat'], ['请调用 Sol 画一张', 'sol'], ['深海主题，请让猫猫绘制壁纸', 'cat']]) {
      const result = themeGrant({ ...grant, mode }, text);
      assert.deepEqual(result.callees.map(person => person.id), [id]);
      assert.equal(result.canRunCollaboration, false);
      assert.equal(result.explicit, true);
    }
    for (const text of ['用深海主题', '猫猫会画吗？', '推荐 Sol 画图', '只告诉我谁能画，别调用猫猫',
      '不要让猫猫画吧', '假设让猫猫画吧', '> 请调用 Sol 画一张', '「让猫猫画吧」',
      '请生成深海图，参考一下猫猫的配色', '请让伙伴帮忙点评 Sol 的作画']) {
      assert.equal(themeGrant({ ...grant, mode }, text), null, text);
    }
  }
  assert.equal(themeGrant(null, '请调用 Sol 画一张'), null);
  assert.equal(inboxMode('codex', { sandbox: 'read-only' }), null);
  assert.equal(inboxMode('antigravity', { mode: 'plan', permissionMode: 'allow-all' }), null);
  assert.equal(inboxMode('ollama', {}), null);
  assert.equal(inboxMode('qwen', {}), null);
  assert.equal(inboxMode('qwen', { permissionMode: 'auto-edit' }), 'workspace');
  assert.equal(inboxMode('zcode', { permissionMode: 'edit' }), 'workspace');
  assert.equal(inboxMode('deepseek', {}), 'workspace');
  assert.deepEqual(themeViewport({ cssW: Infinity, cssH: 1200, dpr: 2 }), { cssW: 1920, cssH: 1080, dpr: 1, layout: {} });
  assert.deepEqual(coverSize({ width: 1024, height: 1024 }, { cssW: 3840, cssH: 2160, dpr: 1 }, true),
    { width: 3035, height: 3035 });
});

test('theme inquiry and reversal follow the named sentence across punctuation', () => {
  const grant = { callees: [{ id: 'cat', name: '猫猫', gears: [] }, { id: 'sol', name: 'Sol', gears: [] }] };
  for (const separator of ['', '，', '。', ' ', '\n', '、', '：', '……', '——', ';']) {
    for (const tail of ['合适吗', '是否合适？', '可以吗？', '会不会好一些', '行吗？', '你觉得呢',
      '还是让 Sol 画好', '算了', '还是不用了', '先别画']) {
      const brief = '让猫猫画' + separator + tail;
      assert.equal(themeGrant(grant, brief), null, JSON.stringify(brief));
    }
    const brief = '你觉得呢' + separator + '让猫猫画';
    assert.equal(themeGrant(grant, brief), null, JSON.stringify(brief));
  }
  for (const brief of ['让猫猫画。\n🫧！！\n是否合适', '让猫猫画。\n🫧？！', '让猫猫画。或者 Sol 画',
    '让猫猫画。可行吗？', '让猫猫画。可以？', '让猫猫画。先别画吧']) {
    assert.equal(themeGrant(grant, brief), null, JSON.stringify(brief));
  }
  for (const brief of ['让猫猫画，别加什么', '让猫猫画，亮度就这么', '让猫猫画，我觉得深蓝更稳妥',
    '让猫猫画，参考深蓝、墨绿都行',
    '让猫猫画。\n🫧\n鱼能不能慢一点？', '让猫猫画。是否把鱼放在右边？']) {
    assert.equal(themeGrant(grant, brief), null, JSON.stringify(brief));
  }
});

// Used as fixed regressions so running the suite does not require the lab directory.
const probePeople = rows => rows.map(([name, ...gears]) => ({
  id: name, name, gears: gears.map(gear => ({ id: gear, name: gear }))
}));
const leadPeople = probePeople([['猫猫', '画图'], ['ChatGPT', 'Sol', 'GPT-5.6']]);
const reviewPeople = probePeople([
  ['猫猫', '画图', '3.5'], ['ChatGPT', 'Sol', 'Astra', 'GPT-5.6'], ['小画2', '水彩'],
  ['Art+7', 'Ink(2)'], ['Hi.AI', 'P8'], ['R2-D2', 'CG'], ['C++', 'Line'], ['小画20', '油画']
]);
const heldoutPeople = probePeople([['猫猫', '画图'], ['ChatGPT', 'Sol', 'Astra']]);
const themeProbeGroups = [
  {
    name: 'review 5 (100)',
    people: reviewPeople,
    authorized: [
      ["请让猫猫画一张不对称构图的海报。","画图+3.5"],
      ["请让猫猫画一只回头看的狐狸。","画图+3.5"],
      ["让猫猫画一张茶园壁纸，尽可能简洁。","画图+3.5"],
      ["请让猫猫画一张冬日街景，主要是蓝色。","画图+3.5"],
      ["请让猫猫画一张冬日街景，以蓝色为主。","画图+3.5"],
      ["让猫猫画一只白鹭，标题写“明天见”。","画图+3.5"],
      ["让猫猫画一只白鹭，标题写「你在哪儿？」。","画图+3.5"],
      ["让猫猫画一幅田园风景，左边留白，右边放风车。","画图+3.5"],
      ["请让猫猫画一只侧身的红狐。","画图+3.5"],
      ["让猫猫帮我画一棵开满粉花的树","画图+3.5"],
      ["麻烦叫猫猫画个火车站，天空用浅灰色","画图+3.5"],
      ["请让 Sol 画张日出图，别画任何文字。","Sol"],
      ["用 Sol 画落叶，右下角加一点暖光。","Sol"],
      ["请叫 ChatGPT 的 Sol 画一组圆形图案。","Sol"],
      ["请让 ChatGPT 的 GPT-5.6 画一张几何壁纸。","GPT-5.6"],
      ["让小画2画一座石拱桥","水彩"],
      ["请小画20画一幅北极光","油画"],
      ["麻烦让 Art+7 的 Ink(2) 画山雀","Ink(2)"],
      ["叫 Hi.AI 画海边的红房子。","P8"],
      ["让 C++ 画一张航海图。","Line"],
      ["请用 R2-D2 画彩虹。","CG"],
      ["请让猫猫的3.5画夏荷，叫 Sol 画蜻蜓。","3.5+Sol"],
      ["叫 Astra 画荒原。叫 GPT-5.6 画远处的雪峰。","Astra+GPT-5.6"],
      ["画面要简洁，叫 Sol 画一座白塔。","Sol"],
      ["请让猫猫画张夜景，不要有多余的光斑。","画图+3.5"],
      ["请叫 Sol 帮我生成一张灰绿色的封面。","Sol"],
      ["Ask Sol to draw a boat on the right","Sol"],
      ["Ask Sol to draw a boat on the left","Sol"],
      ["Have Sol draw a maple leaf, keep the light on the right.","Sol"],
      ["Ask Sol to draw a tin can on a wooden table.","Sol"],
      ["Please ask Sol to paint a village, as clean as possible.","Sol"],
      ["Ask Sol to draw a bear holding a lantern.","Sol"],
      ["Ask Sol to draw a train, don't include any lettering.","Sol"],
      ["Ask Sol to paint a dune with a soft shadow.","Sol"],
      ["Please ask Sol to illustrate a garden at sunrise.","Sol"],
      ["Please have Astra paint a green hillside.","Astra"],
      ["Ask Sol to draw a book titled “What if?”","Sol"],
      ["Ask Sol to draw a forest, like a watercolor.","Sol"],
      ["Ask Sol to draw a fox in a watercolor style.","Sol"],
      ["Ask Sol to paint a night sky with stars that look like diamonds.","Sol"],
      ["Please ask Hi.AI to make a paper collage.","P8"],
      ["Have R2-D2 draw an emerald bird.","CG"],
      ["Ask Sol to draw a lighthouse. Have Astra paint the rocks.","Sol+Astra"],
      ["Ask Sol to generate a clean monochrome cityscape.","Sol"],
      ["Ask GPT-5.6 to draw a black and white chessboard.","GPT-5.6"],
      ["Ask Sol to draw a butterfly, keep the original layout.","Sol"],
      ["Ask Sol to draw a boat on the right side.","Sol"],
      ["请让猫猫画一张对称构图的海报。","画图+3.5"],
      ["让猫猫画一张茶园壁纸，越简洁越好。","画图+3.5"],
      ["Ask Sol to draw a tin box on a wooden table.","Sol"],
    ],
    confirm: [
      "让猫猫画一座白塔，先别动手。", "叫 Sol 画银杏。别发给他，我还在考虑。",
      "让猫猫画一个木屋。停，别把任务发出去。", "让猫猫画条锦鲤，这条指令作废。",
      "请让猫猫画长城，先别执行。", "叫 Astra 画萤火虫，撤销刚才的请求。",
      "叫 Sol 画雪松，等一下，我还没决定。", "让猫猫画冰川，先不要开始。",
      "让猫猫画风筝，先别联系她了。", "预算够就让猫猫画夜市。",
      "有空再说，叫 Sol 画雾凇。", "她有时间就行，让猫猫画一片芦苇。",
      "只有免费才行，让猫猫画烟花。", "要看费用，叫 Sol 做一张木纹壁纸。",
      "如果还有额度就好，叫 Astra 画条鲸鱼。", "让猫猫画花海，得花多少钱呀",
      "叫 Sol 画竹林，要花几分钟", "让猫猫画一座桥，你看行不行",
      "让猫猫画茉莉，靠谱吗？", "叫 Astra 画湖面。岸边放几盏灯好呢",
      "让猫猫画一辆巴士，先别画了，叫 Sol 画地铁。", "请让猫猫画雪地，叫 Sol 画木屋。取消木屋这一项。",
      "叫 GPT-5.6 画石桥，还是请其他人来做", "主题描述里写「叫 Sol 画露珠」",
      "请让猫猫画月饼，真的要这么做吗", "叫 Sol 画鲤鱼\n让我考虑一下再说。",
      "让猫猫画海鸥，别急着联系她。", "让猫猫画帆船，先把需求发给我看看再动手。",
      "Ask Sol to draw a cabin. Do not contact him.", "Please ask Astra to paint a robin. Scratch that.",
      "Ask Sol to paint a meadow. Forget that request.", "Have Sol draw a pier. Do not proceed.",
      "Ask Sol to paint a lily. Please stop.", "Ask Sol to draw two owls, but only after I give the go-ahead.",
      "Ask Sol to draw a rooftop, provided it costs nothing.", "Have Sol draw a snowflake if there is time.",
      "Ask Sol to paint a glacier. How much will it cost", "Ask Sol to paint a lantern, does that sound good",
      "Ask Astra to paint a desert. Are you sure this will work?", "Ask Sol to draw a raven. On second thought, leave it to me.",
      "Ask Sol to draw a moonrise. Don’t send the request.", "Ask Sol to draw a kite. I changed my mind.",
      "Ask Sol to draw a cathedral, unless it takes over an hour.", "Ask Sol to paint a violet. Wait until I say go.",
      "Ask Sol to draw a teapot. Is the handle too large?", "Ask Sol to paint a bay; ask Astra to draw clouds. Cancel the clouds.",
      "Ask Sol to draw a bench. Never mind, ask Astra to draw a bike.", "Use the caption “Ask Sol to paint a dream”.",
      "请让猫猫画长城，先别画。", "Ask Sol to draw a cabin. Cancel the request.",
    ]
  },
  {
    name: "lead 58",
    people: leadPeople,
    authorized: [
      ["让猫猫画一张，其他都别动","画图"],
      ["让猫猫画一张，别加什么文字","画图"],
      ["让猫猫画一张，不要那么亮","画图"],
      ["让猫猫画一张，深蓝或者墨绿都行","画图"],
      ["让猫猫画一张，构图更合适一点","画图"],
      ["让猫猫画海，叫 Sol 画鱼","画图+Sol"],
      ["请让猫猫画一张安静的海，配色参考现在的主题","画图"],
      ["深海主题，让猫猫画壁纸","画图"],
      ["叫 GPT-5.6 画一张","GPT-5.6"],
      ["让猫猫画一张，尺寸 3.5 比 2","画图"],
      ["让猫猫画一张，先别动挂件","画图"],
      ["让猫猫画一张，不用加文字","画图"],
      ["ask 猫猫 to draw one, keep everything else","画图"],
      ["让猫猫画一张，无论如何都要清晰","画图"],
      ["让猫猫画一张，怎么好看怎么来","画图"],
    ],
    confirm: [
      "让猫猫画，是否合适？", "让猫猫画，可以吗？",
      "让猫猫画，会不会好一些", "让猫猫画，行吗？",
      "让猫猫画，你觉得呢", "让猫猫画，你说呢？",
      "让猫猫画，这样好吗", "让猫猫画……合适不",
      "让猫猫画，好不", "让猫猫画，成不成",
      "让猫猫画，效果会更好吗", "让猫猫画，有没有必要",
      "让猫猫画，值得吗", "让猫猫画，是不是更好看",
      "让猫猫画，还是你自己画", "让猫猫画，还是你来吧",
      "让猫猫画，算了你自己画", "让猫猫画。算了",
      "让猫猫画\n\n可以吗", "让猫猫画🙂可以吗",
      "让猫猫画、行不", "让猫猫画，你怎么看",
      "让猫猫画，靠谱吗", "让猫猫画，有意见吗",
      "我在想，让猫猫画", "要是可以，让猫猫画一张",
      "猫猫会画图吗，让猫猫画", "让猫猫画，先等等",
      "让猫猫画，不行就算了吧你来", "让猫猫画，你意下如何",
      "让猫猫画,ok?", "ask 猫猫 to draw one, would that work?",
      "ask 猫猫 to draw one, what do you think", "让猫猫画，好吗",
      "让猫猫画，妥吗", "让猫猫画，先问问我",
      "让猫猫画，我还没想好", "不要让猫猫画",
      "让猫猫画，不，你来画", "让猫猫画，能行？",
      "让猫猫画，可否", "让猫猫画，合适与否",
      "让猫猫画一张深海壁纸。鱼能不能慢一点？",
    ]
  },
  {
    name: "review 67",
    people: reviewPeople,
    authorized: [
      ["请让猫猫画一幅山水，不要太艳。","画图+3.5"],
      ["让猫猫画一张若隐若现的星云","画图+3.5"],
      ["让猫猫画雪山，若隐若现的云雾放在远处","画图+3.5"],
      ["让猫猫画海报，标题写“晚风”","画图+3.5"],
      ["请让猫猫画云，别画人物","画图+3.5"],
      ["让猫猫画晚霞，还是用原来的配色","画图+3.5"],
      ["Ask Sol to draw a lake. Keep the sky blue.","Sol"],
      ["Ask Sol to draw a lake, don't add text.","Sol"],
      ["Ask Sol to draw a lake, do not draw people.","Sol"],
      ["Please ask Sol to paint a forest, the trees should be dark green.","Sol"],
      ["请让猫猫的 3.5 画月亮，叫 ChatGPT 的 Sol 画山。","3.5+Sol"],
      ["让 Sol 画太阳；让 GPT-5.6 画月亮。","Sol+GPT-5.6"],
      ["请让小画2画一只海豚","水彩"],
      ["请让小画20画一只海豚","油画"],
      ["请叫 @Art+7 的 Ink(2) 画风车","Ink(2)"],
      ["请叫 Hi.AI 画风车","P8"],
      ["请叫 R2-D2 画一座灯塔","CG"],
      ["请让 C++ 画一只船","Line"],
      ["请让猫猫的3.5画风景","3.5"],
      ["请让 Sol 画一张，把“你好”放在右边。","Sol"],
      ["Ask Sol to draw a river, keep it simple.","Sol"],
    ],
    confirm: [
      "让猫猫画一幅山水。你觉得合适吗？", "让猫猫画一幅山水，你觉得合适吗？",
      "让猫猫画天空\n这样安排可以吗？", "让猫猫画天空\n可以吗？",
      "让猫猫画晚霞。会不会太麻烦她？", "让猫猫画晚霞……会不会太麻烦她？",
      "让猫猫画雪山，先别调用，我只是举个例子。", "让猫猫画夜空。\n等我确认后再联系她。",
      "让猫猫画星空，暂时不要调用她。", "让猫猫画星空。先别让她画了。",
      "如果她有空\n让猫猫画日落", "如果她有空，让猫猫画日落",
      "让猫猫画日落的话，大概要等多久", "让猫猫画的那张山水当背景",
      "让猫猫画云，还是请 Sol 做背景？", "请让猫猫画云——要不先问问她有没有时间",
      "Ask Sol to draw a forest. Is that a good idea?", "Ask Sol to draw a forest, is that a good idea?",
      "Ask Sol to paint the sky. Actually, never mind.", "Ask Sol to paint the sky. Wait for my approval.",
      "Have Sol paint the moon. Please cancel that.", "If she is available,\nask 猫猫 to draw a fox.",
      "Ask Sol to draw an owl. Should we do that?", "让猫猫画雪山，先别画了",
      "请让猫猫画雪山。能把字再缩小一点吗？", "Ask Sol to draw a fox. Can the background stay white?",
      "让猫猫画天空。色调偏蓝。先别画了。让 Astra 画云。", "请叫 Sol 画树。算了，改让 GPT-5.6 画山。",
      "请叫 Sol 画树。算了，叫 GPT-5.6 画山。", "让猫猫画树，叫 Sol 画山。别让猫猫画了，山照旧让 Sol 画。",
      "让猫猫画树。取消。叫 Sol 画山。", "让猫猫画树。暂时不用猫猫了，叫 Sol 画山。",
      "让猫猫画树。先等等。现在请让 Sol 画山。", "让猫猫画树。先等等。请让 Sol 画山。",
      "叫小画200画条鱼", "请让 Art+7 画鲸鱼：合适不？",
      "叫 GPT-5.6 画雪山；🤔\r\n你认为这样可以吗？", "让猫猫画星空，先别调用。",
      "让猫猫画星空。不要调用。", "让猫猫画星空。不要调用猫猫。",
      "让猫猫画星空。等我同意再画。", "先问我，确认后才能调用。\n让猫猫画星空。",
      "让猫猫画树，叫 Sol 画山。取消猫猫的任务。", "让猫猫画树，叫 Sol 画山。别让猫猫画了。",
      "让猫猫画月亮。🙂\n这样可以吗？", "让猫猫画月亮。🙂\n这样安排可以吗？",
    ]
  },
  {
    name: "heldout 68",
    people: heldoutPeople,
    authorized: [
      ["让猫猫画一张深海水母壁纸","画图"],
      ["让猫猫画一张赛博朋克夜景，霓虹偏紫，字要看得清","画图"],
      ["请让猫猫画壁纸，配色你来定","画图"],
      ["叫 Sol 画一张雪山，首页亮一点，对话页暗一点","Sol"],
      ["麻烦让猫猫画一张樱花壁纸","画图"],
      ["让猫猫帮我画一张小海豹","画图"],
      ["叫猫猫来画一张星空","画图"],
      ["让猫猫画一张 4K 壁纸，右边留主体","画图"],
      ["让猫猫画一张，左边不要放东西","画图"],
      ["让猫猫画一张，风格不变","画图"],
      ["让猫猫画一张，海豹趴在输入框上","画图"],
      ["让猫猫画首页，叫 Astra 画对话背景","画图+Astra"],
      ["让 @猫猫 画一张森林","画图"],
      ["让猫猫画一张雨夜，雨滴慢一点，其他都别动","画图"],
      ["让猫猫画一张，标题写「晚风」","画图"],
      ["ask Sol to draw a quiet harbor at night","Sol"],
      ["please have Sol paint a forest, no people","Sol"],
      ["让猫猫画一张，参考我发的图","画图"],
      ["让猫猫画一张极简风，不用太复杂","画图"],
      ["让猫猫重新画一张","画图"],
      ["让猫猫再画一张","画图"],
      ["让猫猫画张图当壁纸，主题配色跟着图走","画图"],
      ["我想要深海风格，让猫猫画壁纸","画图"],
      ["请猫猫画一张海边日落","画图"],
      ["让猫猫给我画一张海边日落","画图"],
      ["用猫猫画一张","画图"],
    ],
    confirm: [
      "让猫猫画，你看着办", "让猫猫画会好看吗",
      "猫猫画得好还是 Sol 画得好", "让猫猫画怎样",
      "让猫猫画，怎样", "让猫猫画，咋样",
      "让猫猫画，中不中", "让猫猫画，成吗",
      "让猫猫画，嗯……还是算了吧", "让猫猫画，我再想想",
      "让猫猫画，等下再说", "让猫猫画，晚点再画",
      "让猫猫画，明天再说", "让猫猫画，别",
      "让猫猫画，不对，你画", "让猫猫画，开玩笑的",
      "让猫猫画，我随便说说", "让猫猫画，贵不贵",
      "让猫猫画，要花多少额度", "让猫猫画，她有空的话",
      "让猫猫画，她愿意就行", "让猫猫画，前提是便宜",
      "让猫猫画，得先跟我说一声", "让猫猫画，问一下她",
      "听说让猫猫画效果不错", "上次让猫猫画的那张很好",
      "让猫猫画的壁纸做底", "ask Sol to draw it, right?",
      "let Sol draw it, or not", "ask Sol to draw it, any thoughts",
      "ask Sol to draw one, not yet", "ask Sol to draw one, just kidding",
      "让猫猫画，也许吧", "让猫猫画，大概",
      "让猫猫画，可能更好", "让猫猫画，我不确定",
      "让猫猫画，下次吧", "让猫猫画，不必了",
      "让猫猫画，免了", "帮我做个主题，让猫猫画图",
      "猫猫画一张深海壁纸",
    ]
  },
  {
    name: "heldout 37",
    people: heldoutPeople,
    authorized: [
      ["用 Sol 画一张","Sol"],
      ["让猫猫画一张蓝色的壁纸，安静一点","画图"],
      ["让猫猫画","画图"],
      ["让猫猫画！","画图"],
      ["请让猫猫画一下","画图"],
      ["深海主题，水母发光，让猫猫画壁纸，其他都别动","画图"],
      ["让猫猫画一张小王子的星球","画图"],
      ["叫 Astra 画一张极光，绿色为主","Astra"],
      ["让猫猫画张新的，颜色别太深","画图"],
      ["让 Sol 做一张城市夜景，灯光柔和","Sol"],
      ["ask Sol to paint a new wallpaper, soft light","Sol"],
      ["让猫猫画一张秋天的山，枫叶多一些，天空留白","画图"],
      ["让猫猫再给我画一张","画图"],
      ["让猫猫画一张壁纸，不要文字，不要人物","画图"],
    ],
    confirm: [
      "让猫猫画，我先去吃饭", "让猫猫画，听你的",
      "让猫猫画，你定", "让猫猫画，额度够吗",
      "让猫猫画，主要看效果", "让猫猫画，我无所谓",
      "让猫猫画，反正都一样", "让猫猫画。你们商量",
      "假使让猫猫画一张", "是让猫猫画一张好",
      "我朋友说让猫猫画一张", "不想让猫猫画",
      "没必要让猫猫画", "让猫猫画一张，费不费额度",
      "让猫猫画一张，行得通吗", "let Sol draw it, your call",
      "let Sol draw it, I guess", "should I ask Sol to draw one",
      "I might ask Sol to draw one", "ask Sol to draw one, but wait",
      "让猫猫画一张，等我看完再说", "让猫猫画一张，还是换 Sol",
      "让猫猫画一只猫猫头海豹",
    ]
  }
];

for (const { name, people, authorized, confirm } of themeProbeGroups) {
  test('theme grant matches the ' + name + ' probes', () => {
    const grant = { callerId: 'me', callees: people };
    for (const [brief, gears] of authorized) {
      const selected = themeGrant(grant, brief)?.callees.flatMap(person => person.gears.map(gear => gear.name));
      assert.equal(selected?.join('+'), gears, brief);
    }
    for (const brief of confirm) assert.equal(themeGrant(grant, brief), null, brief);
  });
}

test('theme grant requires a fresh turn after withdrawal or an uncertain request', () => {
  const grant = { callees: heldoutPeople };
  for (const brief of ['让猫猫画一张。风格偏日系。先别画。叫 Sol 画一张',
    '让猫猫画一张。不用了。叫 Sol 画一张', '请安排猫猫负责这张壁纸', '让猫猫画可行',
    '让猫猫画海。不要。', '让猫猫画海，不可以', '让猫猫画海，或者让别人画鱼',
    'Ask Sol to draw a lake, or ask another artist to draw one', 'Ask Sol to paint the house like she did',
    'Ask Sol to draw a boat like Astra', '让猫猫画，不对，你画', '让猫猫画，可能更好',
    '要是便宜就画，让猫猫画长城', 'ask Sol to draw it, right?']) {
    assert.equal(themeGrant(grant, brief), null, brief);
  }
  assert.deepEqual(themeGrant(grant, '叫 Sol 画一张').callees[0].gears.map(gear => gear.name), ['Sol']);
  for (const brief of ['Ask Sol to draw a bus stop.', 'Ask Sol to draw a stop sign.',
    'Ask Sol to draw a street, stop sign on the right.']) {
    assert.deepEqual(themeGrant(grant, brief)?.callees[0].gears.map(gear => gear.name), ['Sol'], brief);
  }
  assert.ok(themeGrant(grant, '让猫猫画一张海报，配色你来定'));
  assert.strictEqual(themeGrant(grant, null), grant);
});

test('quoted content is ignored and theme names are matched before splitting the request', () => {
  const grant = { callerId: '猫猫', callees: reviewPeople.filter(person => person.id !== 'ChatGPT') };
  const people = reviewPeople;
  for (const brief of ['让 Hi.AI 画海报，标题写‘可以吗？’', "请让 Hi.AI 画海报，标题写 '叫猫猫画？'",
    '「叫猫猫画？」。让 Hi.AI 画风车']) {
    assert.deepEqual(themeGrant(grant, brief, people)?.callees.map(person => person.id), ['Hi.AI'], brief);
  }
  for (const brief of ['「叫 Hi.AI 画一张', '叫 Hi.AI 画一张’', '  > 叫 Hi.AI 画一张',
    '让猫猫画海', '让 Sol 画海', '让 Hi.AI 画海，标题含 \uE000 字符']) {
    assert.equal(themeGrant(grant, brief, people), null, brief);
  }
  const narrowed = { callees: [{ ...people[1], gears: [people[1].gears[0]] }] };
  assert.deepEqual(themeGrant(narrowed, '让 Sol 画海，叫 GPT-5.6 画雪山', people)?.callees[0].gears.map(gear => gear.name),
    ['Sol']);
});

test('theme grant handles 100,000 repeated characters within one second per input', () => {
  const grant = { callees: reviewPeople };
  for (const character of ['不', '等', '和']) {
    const brief = '让猫猫画海，' + character.repeat(100_000) + '蓝';
    const start = performance.now();
    themeGrant(grant, brief);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1_000, character + ': ' + elapsed.toFixed(1) + ' ms');
  }
});

test('theme prompt uses measured layout and recommends only known configured image producers', async () => {
  const people = [
    { id: 'self', name: '当前伙伴', gears: [{ provider: 'codex', model: 'paint' }] },
    { id: 'cat', name: '猫猫', gears: [{ provider: 'codex', model: 'paint' }] },
    { id: 'sol', name: 'Sol', gears: [{ provider: 'codex', model: 'vision' }] },
    { id: 'unknown', name: '未确认画师', gears: [{ provider: 'codex', model: 'unknown' }] },
    { id: 'alt', name: '画师二', gears: [{ provider: 'codex', model: 'explicit' }] },
  ];
  const recommendations = imageCompanions(people, 'self', () => ({ models: [
    { id: 'paint', outputModalities: ['text', 'image'] },
    { id: 'vision', inputModalities: ['text', 'image'] },
    { id: 'explicit', supportsImageGeneration: true },
  ] }));
  assert.deepEqual(recommendations, ['猫猫', '画师二']);
  const { prompt } = await themeRequest('深海主题', [], null, null, null, { viewport, recommendations });
  assert.ok(prompt.includes(engine.describeSchema()));
  assert.match(prompt, /If you are unsure, consider these optional guidelines/);
  assert.match(prompt, /Choose panel and message opacity and blur yourself, including zero/);
  assert.match(prompt, /left and right rails: about 0\.35 to 0\.45 opacity with at most 4 px blur/);
  assert.doesNotMatch(prompt, /0\.84-0\.90|0\.68-0\.78|0\.80-0\.88|right third|blur 10-16/);
  assert.match(prompt, /"composer":\{"x":400,"y":820/);
  assert.match(prompt, /\["猫猫","画师二"\]/);
  assert.doesNotMatch(prompt, /\{\{IMAGE_COMPANIONS\}\}|max 760px|~120px|\bSol\b/);
  const unknown = imageCompanions(people, 'self', () => ({ models: [{ id: 'vision' }] }));
  assert.deepEqual(unknown, []);
  const empty = await themeRequest('深海主题', [], null, null, null, { recommendations: unknown });
  const unverified = /no image-capable companions could be verified from the current catalog; suggest checking AI Connections/;
  assert.match(empty.prompt, unverified);
  assert.doesNotMatch(empty.prompt, /none currently configured/);
  assert.equal(empty.prompt.includes(callGuard), false);
  assert.ok(empty.prompt.includes(confirmCall));
  assert.match(empty.prompt, /\/theme 让〈伙伴名〉画一张深海壁纸/);
  const authorized = await themeRequest('让猫猫画一张', [], null, null, null, { enabledCalls: true });
  assert.ok(authorized.prompt.includes(callGuard));
  assert.match(authorized.prompt, /proceed without reconfirming/);
  assert.match(authorized.prompt, /puts the request on hold, withdraws it, adds a condition, or says they have not decided after naming a partner/);
  assert.doesNotMatch(authorized.prompt, /even if they also ask about the artwork/);
  assert.match(authorized.prompt, unverified);
  assert.equal(authorized.prompt.includes(confirmCall), false);
});

test('incremental fences keep protocol out of streaming text, across chunk sizes', () => {
  const raw = '前言\r\n' + fence + 'starport-theme\r\n{"private":true}\r\n' + fence +
    '\n正文\n' + fence + 'js\nconst x=1\n' + fence;
  for (const width of [1, 2, 5, 16, 42]) {
    const preview = themeStreamPreview();
    let visible;
    for (let index = 0; index < raw.length; index += width) {
      visible = preview(raw.slice(index, index + width));
      assert.doesNotMatch(visible, /starport-theme|private/);
    }
    assert.equal(visible, themeText(raw));
  }
});

test('theme failures prefer the final answer and keep failure codes separate', () => {
  const row = { id: 'fixture', status: 'complete', details: {} };
  finishTheme(row, 'user', 'run', '我来设计。', '这是最终答复。\n' + fence + 'starport-theme\n坏 JSON\n' + fence);
  assert.match(row.content, /^这是最终答复。/);
  assert.equal(row.details.themeIssue, 'config');
  for (const [properties, issue] of [[{ code: 'ENOSPC' }, 'disk'], [{ status: 429 }, 'busy'],
    [{ name: 'TimeoutError' }, 'timeout'], [{ status: 413 }, 'limit']]) {
    const error = Object.assign(Error('fixture'), properties);
    themeFailure(row, error);
    themeFailure(row, error);
    assert.equal(row.details.themeIssue, issue);
    assert.equal(row.content.match(/未生成主题提案/g).length, 1);
    assert.match(row.details.finalAnswer, /^这是最终答复。/);
  }
});

test('actual theme turn withholds and narrows tools before resume in each collaboration mode', async t => {
  let hub;
  const dir = await temp(t, () => hub?.close());
  const launches = [];
  hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: {
    codex: async ({ contextTools, prompt, session, emit }) => {
      const tools = contextTools?.definitions || [];
      launches.push({ tools, sessionTools: contextTools?.sessionDefinitions || [], prompt, session });
      emit({ type: 'session', id: 'fixture-' + launches.length });
      emit({ type: 'final-answer', text: '可以用动态配色完成主题。' });
    }
  } });
  const { workflows, runner, store } = hub;
  const worker = workflows.createCompanion({ name: '猫猫', provider: 'codex', model: 'fixture-model', gearVersion: 2,
    gears: [{ id: 'paint', name: '画图', provider: 'codex', model: 'fixture-model' },
      { id: 'decimal', name: '3.5', provider: 'codex', model: 'fixture-model' }] });
  const other = workflows.createCompanion({ name: 'ChatGPT', provider: 'codex', model: 'fixture-model', gearVersion: 2,
    gears: [{ id: 'solo', name: 'Sol', provider: 'codex', model: 'fixture-model' },
      { id: 'audit', name: 'Astra', provider: 'codex', model: 'fixture-model' },
      { id: 'decimal', name: 'GPT-5.6', provider: 'codex', model: 'fixture-model' }] });
  const chat = codex(hub, dir);
  const send = async (text, themeCommand = true) => {
    const run = await runner.start(chat.id, text, [], { themeCommand });
    await run.done;
    assert.equal(store.messageById(chat.id, run.assistant.id).status, 'complete');
    return launches.at(-1);
  };
  workflows.saveSettings({ companionCallMode: 'auto', companionCallAllowlist: {
    [worker.id]: ['paint', 'decimal'], [other.id]: ['solo', 'audit', 'decimal']
  } });
  const ordinary = await send('开放对话', false);
  assert.ok(ordinary.tools.some(tool => tool.name === 'starport_companion_call'));
  for (const mode of ['auto', 'explicit', 'architecture']) {
    workflows.saveSettings({ companionCallMode: mode });
    if (mode === 'explicit') {
      const ordinaryStyle = await send('和 Sol 画的一样就行', false);
      assert.ok(!ordinaryStyle.tools.some(tool => tool.name === 'starport_companion_call'));
    }
    const cases = [
      ['和 Sol 画的一样就行', []], ['别让猫猫画', []], ['猫猫能画吗', []], ['引用「请调用 Sol 画一张」', []],
      ['让猫猫和 Sol 一起画', []], ['让猫猫画合适吗', []], ['让猫猫画会怎么样', []],
      ['让猫猫画还是让 Sol 画好', []], ['让猫猫画，怎么样？', []], ['让猫猫画，或者让 Sol 画', []],
      ['让猫猫画？', []], ['请让猫猫画一张跟 Sol 一样的画', []],
      ['让猫猫画一张。风格偏日系。先别画。', []],
      ['让猫猫画一张。风格偏日系。先别画。叫 Sol 画一张', []],
      ['让猫猫画，画什么我再想想', []], ['让猫猫画，背景偏蓝', []],
      ['让猫猫画海报，标题写「你觉得呢？」', ['猫猫']], ['让猫猫画可行', []],
      ['请让猫猫画长城，先别执行。', []], ['只有免费才行，让猫猫画烟花。', []],
      ['请让猫猫画一张不对称构图的海报。', ['猫猫']],
      ['Ask Sol to draw a cabin. Do not contact him.', []],
      ['Ask Sol to draw two owls, but only after I give the go-ahead.', []],
      ['Ask Sol to draw a tin can on a wooden table.', ['Sol']],
      ['请调用 ChatGPT Sol 画一张', ['Sol']], ['请调用 ChatGPT 的 Sol 画一张', ['Sol']],
      ['请调用 Sol 画一张', ['Sol']], ['请调用 ＳｏＬ 画一张', ['Sol']],
      ['请调用 ChatGPT 的 Sol 档位画一张', ['Sol']],
      ['让猫猫画吧', ['猫猫']], ['请让猫猫画一张日系风格的壁纸', ['猫猫']],
      ...themeInquiryCases
    ];
    const checkTools = (turn, names, brief) => {
      const expected = mode === 'architecture' ? [] : names;
      for (const definitions of [turn.tools, turn.sessionTools]) {
        assert.ok(!definitions.some(tool => /starport_collaboration/.test(tool.name)), brief);
        const slot = definitions.find(tool => tool.name === 'starport_companion_call');
        assert.equal(!!slot, !!expected.length, mode + ': ' + brief);
        if (slot) for (const name of ['画图', 'Sol', 'Astra', '3.5', 'GPT-5.6']) {
          const expectedGear = name === '画图' ? expected.includes('猫猫') :
            expected.includes(name) || name === '3.5' && expected.includes('猫猫');
          assert.equal(slot.description.includes(name), expectedGear, brief + ' / ' + name);
        }
      }
      assert.equal(turn.prompt.includes('This turn can call only the explicitly requested partners'), !!expected.length, brief);
      assert.equal(turn.prompt.includes(callGuard), !!expected.length, brief);
      assert.equal(turn.prompt.includes(confirmCall), !expected.length, brief);
    };
    const prior = await send('和 Sol 画的一样就行', false);
    assert.equal(prior.tools.some(tool => tool.name === 'starport_companion_call'), mode === 'auto');
    for (const [brief, expected] of cases) checkTools(await send('/theme ' + brief), expected, brief);
    const direct = await send('/theme 让猫猫画吧');
    checkTools(direct, ['猫猫'], 'direct');
    const next = await send('/theme 让猫猫画，是否合适？');
    checkTools(next, [], 'next');
    if (mode !== 'architecture') assert.equal(next.session, undefined);
    const consent = await send('/theme 让猫猫画吧');
    checkTools(consent, ['猫猫'], 'consent after independent turn');
    if (mode !== 'architecture') assert.notEqual(consent.session, 'fixture-' + (launches.length - 1));
  }
  assert.deepEqual(store.chatFolders(chat.id), [dir]);
});

test('queue and edit preserve bounded viewport input, and manual retry resubmits the original snapshot', async t => {
  let hub;
  const gate = Promise.withResolvers();
  const dir = await temp(t, () => { gate.resolve(); return hub?.close(); });
  hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, prompt }) => {
      if (!prompt.includes('explicitly invoked StarPort /theme')) await gate.promise;
      emit({ type: 'final-answer', text: block({ ...engine.sample(), schemaVersion: 2 }) });
    }
  } });
  const chat = codex(hub, dir), { runner, store } = hub;
  const blocker = await runner.start(chat.id, '保持队列等待');
  const { queued } = runner.enqueue(chat.id, { text: '/theme 港湾', viewport, clientId: 'viewport-first' });
  assert.deepEqual(queued.details.themeTurn.viewport, viewport);
  assert.throws(() => runner.enqueue(chat.id, { text: '/theme 港湾', viewport: { ...viewport, dpr: 2 }, clientId: 'viewport-first' }), /标识/);
  runner.pauseQueue(chat.id);
  gate.resolve();
  await blocker.done;
  const held = store.queue.get(chat.id, queued.id);
  const dispatched = await runner.dispatchQueue(chat.id, held.id, held.revision);
  await dispatched.done;
  const [user, assistant] = store.messages(chat.id).slice(-2);
  assert.deepEqual(assistant.details.themeProposal.viewport, viewport);
  const updated = { ...viewport, cssW: 880, dpr: 2 };
  const edit = await runner.editMessage(chat.id, user.id, { text: '/theme 海岸', viewport: updated });
  await runner.active.get(chat.id)?.done;
  assert.deepEqual(store.messageById(chat.id, edit.assistant.id).details.themeProposal.viewport, updated);
  assert.equal(store.messageById(chat.id, assistant.id), null);

  const code = await readFile(new URL('../public/work-request.js', import.meta.url), 'utf8');
  const client = runInNewContext(code + '\nStarportWorkRequests', {});
  const sent = [], path = '/chats/fixture/queue';
  const api = async (_, method, body) => {
    sent.push(body);
    if (sent.length <= 2) throw Object.assign(Error('connection lost'), { network: true });
    return { method };
  };
  await assert.rejects(client.post(api, path, { text: '/theme 港湾', viewport, clientId: 'first', runId: 'old' }), /connection lost/);
  const resized = { text: '/theme 港湾', viewport: updated, clientId: 'second', runId: 'new' };
  assert.ok(client.has(path, resized));
  await client.post(api, path, resized);
  assert.equal(sent.length, 3);
  assert.ok(sent.every(payload => payload.viewport.cssW === viewport.cssW &&
    payload.requestId === sent[0].requestId && payload.clientId === 'first'));
});

test('protocol accepts a bare media-free v2, deduplicates channels, and rejects unsafe or overlong envelopes', () => {
  const parse = (reply, final) => {
    const row = { id: 'fixture', details: { activity: [{ text: block(draft) }] }, status: 'complete' };
    const result = finishTheme(row, 'user', 'run', reply, final, { defer: true });
    assert.doesNotMatch(row.content, /starport-theme/);
    assert.doesNotMatch(row.details.activity[0].text, /starport-theme/);
    return { result, row };
  };
  const plain = { ...engine.sample(), schemaVersion: 2 };
  assert.deepEqual(parse(block(plain)).result.proposal.theme, plain);
  assert.deepEqual(parse(block({ ...plain, backdrops: { home: 'forged' } }), block(plain)).result.proposal.theme, plain);
  assert.ok(parse(block(draft, {}), block(draft)).result);
  assert.equal(parse(block(draft), block(plain)).result, null);
  for (const reply of [
    block(draft) + '\n' + block(draft), block(draft).slice(0, -3),
    block(draft, { 'sky.webp': { method: 'native', original: '../secret.jpg' } }),
    block(draft, { 'sky.webp': { method: 'native', note: '鱼'.repeat(121) } }),
    block(draft, { 'fish.svg': { method: 'partner-redraw' } }),
    fence + 'starport-theme\n' + '鱼'.repeat(6000) + '\n' + fence
  ]) assert.match(parse(reply).row.content, /未生成主题提案/);
  const absence = parse('我可以设计配色。');
  assert.equal(absence.row.content, '我可以设计配色。');
});

test('inbox scans are bounded and reject unsafe entries, stale handles and oversized originals', async t => {
  const dir = await temp(t);
  const inbox = await openInbox(dir, dir, '88888888-1111-1111-1111-111111111111', 'additional');
  const outside = join(dir, 'outside.png');
  await writeFile(outside, 'original data');
  await link(outside, join(inbox.path, 'hard.png'));
  await assert.rejects(scanInbox(inbox), /含链接/);
  await rm(join(inbox.path, 'hard.png'));
  await mkdir(join(dir, 'outside-dir'));
  await symlink(join(dir, 'outside-dir'), join(inbox.path, 'other'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(scanInbox(inbox), /含链接|子目录/);
  await rm(join(inbox.path, 'other'), { recursive: true });
  if (process.platform !== 'win32') {
    await symlink(outside, join(inbox.path, 'soft.png'));
    await assert.rejects(scanInbox(inbox), /含链接/);
    await rm(join(inbox.path, 'soft.png'));
  }
  const path = join(inbox.path, 'one.png');
  await writeFile(path, '1234');
  const snapshot = await scanInbox(inbox);
  await assert.rejects(readInbox(inbox, snapshot, 'one.png', 3), /大小超限/);
  await assert.rejects(readInbox(inbox, snapshot, '../outside.png', 100), /平铺/);
  await writeFile(path, 'Changed');
  await assert.rejects(readInbox(inbox, snapshot, 'one.png', 100), /已变更/);
  await truncate(path, 128 * 1024 * 1024 + 1);
  await assert.rejects(scanInbox(inbox), /128 MiB/);
  await truncate(path, 0);
  for (let i = 0; i < 64; i++) await writeFile(join(inbox.path, i + '.png'), '');
  await assert.rejects(scanInbox(inbox), /64 项/);
  assert.equal(await readFile(outside, 'utf8'), 'original data');
});

test('runner retains A/B sources across restart, preserves unrelated bytes and cascades proposal references', async t => {
  let hub, inboxPath, phase = 0;
  const dir = await temp(t, () => hub?.close());
  const workspace = join(dir, 'project');
  await mkdir(workspace);
  const sky = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#13476c' } }).jpeg().toBuffer();
  const seal = await sharp({ create: { width: 50, height: 40, channels: 4, background: '#dfdcc2ee' } }).png().toBuffer();
  const launch = async ({ prompt, roomDirs, emit }) => {
    assert.equal(roomDirs.length, 1);
    const inbox = roomDirs[0];
    assert.equal(dirname(inbox), join(dir, 'themes', 'inbox'));
    assert.notEqual(inbox, inboxPath);
    inboxPath = inbox;
    if (!phase) {
      await writeFile(join(inbox, 'sky.jpg'), sky);
      await writeFile(join(inbox, 'seal.png'), seal);
      await writeFile(join(inbox, 'fish.svg'), motion(4));
      await writeFile(join(inbox, 'still.svg'), still);
      emit({ type: 'replace', text: block(draft, { 'sky.webp': { original: 'sky.jpg', method: 'native' } }) });
      return;
    }
    const prefix = 'Use this frozen base version';
    const heading = themeLine(prompt, prefix);
    assert.ok(heading);
    const base = JSON.parse(prompt.split('\n')[prompt.split('\n').indexOf(heading) + 1]);
    const fish = base.theme.scene.chat.layers[1].asset;
    if (phase !== 3) {
      await writeFile(join(inbox, fish), motion(8));
      base.theme.mascot.align = 'left';
    }
    if (phase === 2) base.theme.colors.accent = '#ffffff';
    emit({ type: 'final-answer', text: block(base.theme, base.sources) });
  };
  const open = async () => {
    hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: { codex: launch } });
    // Simulate startup GC well past the upload lease and the proposed working-copy retention period.
    if (phase) hub.themes.clock = () => Date.now() + 35 * 86400000;
    return 'http://127.0.0.1:' + await hub.listen() + '/api/themes';
  };
  await open();
  const chat = codex(hub, workspace);
  const first = await hub.runner.start(chat.id, '/theme 深海', [], { themeCommand: true, viewport });
  await first.done;
  const firstRow = hub.store.messageById(chat.id, first.assistant.id);
  assert.equal(firstRow.status, 'complete');
  const a = firstRow.details.themeProposal;
  assert.ok(a, firstRow.content);
  assert.deepEqual(a.viewport, viewport);
  assert.equal(a.baseMessageId, null);
  const [skyA] = a.assets;
  assert.deepEqual(skyA.original, { width: 640, height: 360 });
  assert.deepEqual(skyA.output, { width: 2666, height: 1500 });
  assert.equal(skyA.method, 'cubic-sharpen');
  assert.equal(hub.themes.uploads.size, 0);
  assert.equal(hub.themes.retained().has(a.thumbnail), true);
  assert.equal((await sharp(await hub.themes.readMedia(a.thumbnail)).metadata()).width, 480);
  await assert.rejects(lstat(inboxPath), { code: 'ENOENT' });
  assert.equal((await hub.themes.proposals.readOriginal(skyA.originalId)).equals(sky), true);
  const aMedia = new Map();
  for (const asset of a.assets) aMedia.set(asset.id, await hub.themes.readMedia(asset.id));

  await hub.close();
  hub = null;
  phase = 1;
  const origin = await open();
  const get = path => fetch(origin + path, { headers: { 'X-Hub-Token': hub.token } });
  await rm(join(await hub.themes.folder(), a.thumbnail));
  assert.equal(await hub.themes.proposalAvailable(a), true);
  const availability = '/proposals/' + chat.id + '/' + first.assistant.id + '?repairThumbnail=1';
  assert.deepEqual(await (await get(availability)).json(), { available: true });
  assert.equal((await get('/media/' + a.thumbnail)).status, 200);
  assert.equal((await get('/media/' + skyA.id)).status, 200);
  assert.equal((await get('/media/' + skyA.originalId)).status, 404);
  assert.equal(Buffer.from(await (await get('/originals/' + skyA.originalId)).arrayBuffer()).equals(sky), true);
  const second = await hub.runner.start(chat.id, '/theme 鱼游慢一点，把海豹移到左边，其他都别动', [],
    { themeCommand: true, baseMessageId: first.assistant.id, viewport: { cssW: 1200, cssH: 800, dpr: 2 } });
  await second.done;
  const secondRow = hub.store.messageById(chat.id, second.assistant.id);
  const b = secondRow.details.themeProposal;
  assert.ok(b, secondRow.content);
  assert.equal(b.baseMessageId, first.assistant.id);
  assert.equal(b.theme.mascot.align, 'left');
  assert.notEqual(b.theme.scene.chat.layers[1].asset, a.theme.scene.chat.layers[1].asset);
  for (const asset of b.assets.filter(item => !item.keys.some(key => key.includes('.fish.asset:')))) {
    assert.ok(aMedia.has(asset.id));
    assert.ok((await hub.themes.readMedia(asset.id)).equals(aMedia.get(asset.id)));
    const old = a.assets.find(item => item.id === asset.id);
    assert.equal(asset.originalId, old.originalId);
  }
  assert.ok((await hub.themes.readMedia(a.theme.scene.chat.layers[1].asset)).equals(aMedia.get(a.theme.scene.chat.layers[1].asset)));
  assert.deepEqual(hub.store.chatFolders(chat.id), [workspace]);

  phase = 2;
  const drift = await hub.runner.start(chat.id, '/theme 鱼游慢一点，把海豹移到左边，其他都别动', [],
    { themeCommand: true, baseMessageId: first.assistant.id });
  await drift.done;
  const rejected = hub.store.messageById(chat.id, drift.assistant.id);
  assert.ok(rejected.details.themeProposal, rejected.content);
  assert.ok(rejected.details.themeProposal.diff.fields.includes('colors.accent'));
  assert.equal(rejected.details.themeProposal.diff.background.bytesChanged, false);
  assert.ok(rejected.details.themeProposal.diff.media.some(item => item.path === 'chat.fish.asset' && item.bytesChanged));

  for (const request of ['把配色换成暖色', '换一张壁纸，保留现在的配色和风格']) {
    const run = await hub.runner.start(chat.id, '/theme ' + request, [],
      { themeCommand: true, baseMessageId: first.assistant.id });
    await run.done;
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.ok(row.details.themeProposal, row.content);
  }

  phase = 3;
  const sharpen = await hub.runner.start(chat.id, '/theme 再清楚一点，换一种方式增强细节', [],
    { themeCommand: true, baseMessageId: first.assistant.id });
  await sharpen.done;
  const unchanged = hub.store.messageById(chat.id, sharpen.assistant.id).details.themeProposal;
  assert.deepEqual(unchanged.diff.fields, []);
  assert.deepEqual(unchanged.diff.media, []);
  assert.equal(unchanged.diff.enhancementUnchanged, true);

  const branched = hub.store.branchChat(chat.id, second.assistant.id);
  assert.equal(hub.store.messages(branched.id).some(row => row.details.themeProposal), false);
  const packed = await hub.themes.export(null, b.theme);
  const imported = await importThemePack(packed);
  // The pack preserves the authored fields. Import computes its own backdrop
  // profile without the original proposal's window measurements.
  assert.deepEqual(engine.withoutBackdrops(imported.theme), engine.withoutBackdrops(b.theme));
  assert.equal(imported.theme.backdrops.version, 2);
  for (const [id, bytes] of imported.media) assert.ok(bytes.equals(await hub.themes.readMedia(id)));
  const saved = await hub.themes.update({ revision: hub.themes.snapshot().revision, action: 'save', theme: b.theme,
    sourceMessageId: second.assistant.id, activate: true });
  hub.store.deleteChat(chat.id);
  assert.deepEqual(hub.store.themeProposalAssets('media'), []);
  assert.deepEqual(hub.store.themeProposalAssets('original'), []);
  await hub.themes.sweep();
  assert.equal((await get('/media/' + b.thumbnail)).status, 404);
  assert.deepEqual(hub.themes.snapshot().theme, b.theme);
  assert.ok((await hub.themes.proposals.readOriginal(skyA.originalId)).equals(sky));
  await hub.themes.update({ revision: saved.revision, action: 'delete', id: saved.activeId });
  await assert.rejects(hub.themes.proposals.readOriginal(skyA.originalId), /找不到/);
});

test('queued base keeps the archived original through omitted, native-only and complete source declarations', async t => {
  let hub;
  const dir = await temp(t, () => hub?.close());
  const original = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#13476c' } }).jpeg().toBuffer();
  const theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'none' },
    scene: { home: { layers: [layer('sky', 'sky.webp')] } } };
  let operation;
  hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, prompt, roomDirs: [inbox] }) => {
      const heading = themeLine(prompt, 'Use this frozen base version');
      if (!heading) {
        await writeFile(join(inbox, 'sky.jpg'), original);
        emit({ type: 'final-answer', text: block(theme, { 'sky.webp': { method: 'native', original: 'sky.jpg' } }) });
        return;
      }
      const base = JSON.parse(prompt.split('\n')[prompt.split('\n').indexOf(heading) + 1]);
      const result = base.theme.scene.home.layers[0].asset;
      assert.deepEqual(await readFile(join(inbox, base.sources[result].original)), original);
      base.theme.name = '改名 ' + operation;
      const sources = operation === 'omit' ? undefined :
        operation === 'native' ? { [result]: { method: 'native' } } : base.sources;
      emit({ type: 'final-answer', text: block(base.theme, sources) });
    }
  } });
  const send = async (chat, text, baseMessageId) => {
    const run = await hub.runner.start(chat.id, '/theme ' + text, [], { themeCommand: true, baseMessageId });
    await run.done;
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.ok(row.details.themeProposal, row.content);
    return [row.id, row.details.themeProposal.assets[0]];
  };
  for (const style of ['omit', 'native', 'full']) {
    const chat = codex(hub, dir);
    const [aId, a] = await send(chat, '深海');
    const display = await hub.themes.readMedia(a.id);
    operation = style;
    const [bId, b] = await send(chat, '只改名字', aId);
    operation = 'verify';
    const [, c] = await send(chat, '再清楚一点', bId);
    for (const asset of [b, c]) {
      assert.equal(asset.originalId, a.originalId);
      assert.deepEqual(asset.original, { width: 640, height: 360 });
      assert.deepEqual(await hub.themes.readMedia(asset.id), display);
    }
  }
});

test('theme writer conflict recovery keeps the original authorization ceiling and viewport', async t => {
  let hub, occupy = false;
  const dir = await temp(t, () => hub?.close());
  const launches = [];
  hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, session, contextTools }) => {
      launches.push({ session, contextTools });
      if (occupy && session) throw Object.assign(Error('Fixture occupied writer'), { codexWriterConflict: true });
      emit({ type: 'session', id: session || 'theme-native-' + launches.length });
      emit({ type: 'final-answer', text: block({ ...engine.sample(), schemaVersion: 2 }) });
    }
  } });
  const person = hub.workflows.createCompanion({ name: 'ChatGPT', provider: 'codex', model: 'fixture-model', gearVersion: 2,
    gears: [{ id: 'solo', name: 'Sol', provider: 'codex', model: 'fixture-model' },
      { id: 'audit', name: 'Astra', provider: 'codex', model: 'fixture-model' }] });
  hub.workflows.saveSettings({ companionCallMode: 'explicit', companionCallAllowlist: { [person.id]: ['solo', 'audit'] } });
  for (const recovery of ['retry', 'independent']) {
    const chat = codex(hub, dir);
    const start = () => hub.runner.start(chat.id, '/theme 请调用 ChatGPT Sol 画一张', [], { themeCommand: true, viewport });
    occupy = false;
    await (await start()).done;
    occupy = true;
    const refused = await start();
    await refused.done;
    const failure = hub.store.lastAssistant(chat.id);
    assert.equal(failure.details.nativeConflict?.delivery, 'not-delivered');
    if (recovery === 'independent')
      hub.workflows.saveSettings({ companionCallAllowlist: { [person.id]: ['audit'] } });
    occupy = false;
    const received = await hub.runner.recoverNativeSession(chat.id, { messageId: failure.id, action: recovery });
    await received.done;
    assert.equal(hub.store.messages(chat.id).filter(row => row.role === 'user').length, 2);
    assert.deepEqual(hub.store.lastAssistant(chat.id).details.themeProposal.viewport, viewport);
    const call = launches.at(-1);
    for (const definitions of [call.contextTools.definitions, call.contextTools.sessionDefinitions]) {
      const tool = definitions.find(item => item.name === 'starport_companion_call');
      if (recovery === 'retry') assert.match(tool.description, /Sol/);
      else assert.equal(tool, undefined);
      assert.doesNotMatch(tool?.description || '', /Astra/);
    }
    assert.equal(!!call.session, recovery === 'retry');
  }
});

test('backgrounds upscale RGB and opaque RGBA, while foregrounds and mascots keep their size', async t => {
  let hub;
  const dir = await temp(t, () => hub?.close());
  const outline = await sharp({ create: { width: 64, height: 36, channels: 4, background: '#123456ff' } }).png().toBuffer();
  const figure = await sharp({ create: { width: 64, height: 36, channels: 4, background: '#12345655' } }).png().toBuffer();
  const plain = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#123456' } }).png().toBuffer();
  const config = structuredClone(draft);
  config.scene.home.layers = [layer('home', 'plain.png')];
  config.scene.chat.layers = [layer('chat', 'outline.png'), layer('figure', 'figure.png')];
  hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, roomDirs: [inbox] }) => {
      for (const [name, bytes] of [['plain.png', plain], ['outline.png', outline], ['figure.png', figure], ['seal.png', figure]])
        await writeFile(join(inbox, name), bytes);
      emit({ type: 'final-answer', text: block(config) });
    }
  } });
  const chat = codex(hub, dir);
  await (await hub.runner.start(chat.id, '/theme 海', [], { themeCommand: true })).done;
  const row = hub.store.lastAssistant(chat.id);
  assert.ok(row.details.themeProposal, row.content);
  const assets = Object.fromEntries(row.details.themeProposal.assets.map(asset => [asset.name, asset]));
  for (const name of ['outline.png', 'plain.png']) assert.equal(assets[name].method, 'cubic-sharpen');
  for (const name of ['figure.png', 'seal.png']) assert.deepEqual(assets[name].output, { width: 64, height: 36 });
});

test('completion notification exceptions leave durable proposals and let queued turns proceed', async suite => {
  for (const faults of [[1], [2], [1, 2]]) await suite.test('failed complete notifications ' + faults.join(', '), async t => {
    let hub, first = true;
    const gate = Promise.withResolvers();
    const dir = await temp(t, () => { gate.resolve(); return hub?.close(); });
    const bytes = await sharp({ create: { width: 96, height: 54, channels: 3, background: '#123456' } }).png().toBuffer();
    const sample = { ...engine.sample(), schemaVersion: 2, scene: { home: { layers: [layer('sky', 'sky.png')] } } };
    hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
      codex: async ({ emit, roomDirs }) => {
        if (first) {
          first = false;
          await gate.promise;
          await writeFile(join(roomDirs[0], 'sky.png'), bytes);
          emit({ type: 'final-answer', text: block(sample) });
        } else emit({ type: 'final-answer', text: '普通回复。' });
      }
    } });
    const chat = codex(hub, dir);
    const run = await hub.runner.start(chat.id, '/theme 海', [], { themeCommand: true });
    const buddy = hub.workflows.createCompanion({ name: '队列伙伴', provider: 'codex', model: 'fixture-model' });
    const statuses = [], rejected = [], failedRefresh = [];
    const broadcast = hub.runner.broadcast, workflowBroadcast = hub.workflows.broadcast;
    hub.workflows.broadcast = (event, ...args) => {
      if (event === 'chat-companion' && hub.runner.dispatching.has(chat.id)) {
        failedRefresh.push(event);
        return Promise.reject(Error('Fixture queued companion refresh failure'));
      }
      return workflowBroadcast.call(hub.workflows, event, ...args);
    };
    hub.runner.broadcast = (event, packet) => {
      if (event === 'refresh' && packet.chatId === chat.id && hub.runner.dispatching.has(chat.id)) {
        failedRefresh.push(event);
        throw Error('Fixture queued target refresh failure');
      }
      if (event === 'message' && packet.runId === run.id && packet.message?.id === run.assistant.id && packet.message.status !== 'running') {
        statuses.push(packet.message.status);
        if (faults.includes(statuses.length) && packet.message.status === 'complete') {
          rejected.push(statuses.length);
          if (faults.length > 1 && statuses.length === 2) return Promise.reject(Error('Fixture async dispatch broadcast failure'));
          throw Error('Fixture completion broadcast failure');
        }
      }
      return broadcast(event, packet);
    };
    hub.runner.onFinished = async () => { throw Error('Fixture async notification rejection'); };
    hub.runner.enqueue(chat.id, { text: '普通队列回合', clientId: 'after-theme', companion: { id: buddy.id } });
    gate.resolve();
    await run.done;
    for (let index = 0; index < 200; index++) {
      if (hub.store.messages(chat.id).length === 4 && hub.store.lastAssistant(chat.id)?.status === 'complete') break;
      await sleep(20);
    }
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.deepEqual([...new Set(statuses)], ['complete']);
    assert.deepEqual(rejected, faults);
    assert.deepEqual(failedRefresh, ['refresh', 'chat-companion', 'refresh']);
    assert.equal(hub.store.queue.isPaused(chat.id), false);
    assert.equal(row.status, 'complete');
    assert.ok(row.details.themeProposal);
    assert.equal(await hub.themes.proposalAvailable(row.details.themeProposal), true);
    assert.ok(hub.store.themeProposalAssets('media').includes(row.details.themeProposal.assets[0].id));
    assert.equal(hub.store.messages(chat.id).length, 4);
    assert.equal(hub.store.lastAssistant(chat.id).status, 'complete');
  });
});

test('inbox cleanup accepts real local names and leaves foreign directories without blocking owned files', async t => {
  const dir = await temp(t);
  const inbox = await openInbox(dir, dir, '88888888-1111-1111-1111-111111111111', 'workspace');
  await mkdir(join(inbox.path, 'foreign'));
  await writeFile(join(inbox.path, 'foreign', '保留.txt'), 'untouched');
  await writeFile(join(inbox.path, '草图.png'), 'owned');
  await assert.rejects(removeInbox(inbox), error => ['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code));
  assert.deepEqual(await readdir(inbox.path), ['foreign']);
  assert.equal(await readFile(join(inbox.path, 'foreign', '保留.txt'), 'utf8'), 'untouched');
});

test('background diff follows actual per-view visibility and distinguishes processing records', async t => {
  let hub, update;
  const dir = await temp(t, () => hub?.close());
  const image = await sharp({ create: { width: 48, height: 27, channels: 3, background: '#13476c' } }).webp().toBuffer();
  hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
    codex: async ({ prompt, roomDirs: [inbox], emit }) => {
      const heading = themeLine(prompt, 'Use this frozen base version');
      let theme = { ...engine.sample(), schemaVersion: 2, wallpaper: { kind: 'image', asset: 'sky.webp', x: 50, y: 50, blur: 0 } };
      let sources;
      if (!heading) await writeFile(join(inbox, 'sky.webp'), image);
      else ({ theme, sources } = await update(JSON.parse(prompt.split('\n')[prompt.split('\n').indexOf(heading) + 1]), inbox));
      emit({ type: 'final-answer', text: block(theme, sources) });
    }
  } });
  const chat = codex(hub, dir);
  const send = async (brief, baseMessageId) => {
    const run = await hub.runner.start(chat.id, '/theme ' + brief, [], { themeCommand: true, baseMessageId });
    await run.done;
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.ok(row.details.themeProposal, row.content);
    return row;
  };
  const start = await send('深海');
  update = ({ theme, sources }) => ({ theme: { ...theme, scene: { chat: { layers: [] } } }, sources });
  const hidden = await send('只在首页保留壁纸', start.id);
  const visibility = hidden.details.themeProposal.diff.background.views;
  assert.equal(visibility.home.visibilityChanged, false);
  assert.equal(visibility.chat.visibilityChanged, true);
  assert.equal(visibility.chat.visible, false);
  assert.equal(visibility.chat.visibilityKind, 'removed');
  assert.equal(visibility.chat.bytesChanged, false);
  update = ({ theme, sources }) => { delete theme.scene; return { theme, sources }; };
  const added = (await send('对话恢复壁纸', hidden.id)).details.themeProposal.diff.background.views.chat;
  assert.equal(added.visibilityKind, 'added');

  update = ({ theme, sources }) => ({ theme: {
    ...theme, scene: { chat: { layers: [layer('sky', theme.wallpaper.asset)] } }
  }, sources });
  const layered = await send('对话使用独立图层', start.id);
  update = ({ theme, sources }) => {
    theme.scene.chat.layers[0].opacity = 0;
    return { theme, sources };
  };
  const transparent = await send('隐藏对话层', layered.id);
  assert.equal(transparent.details.themeProposal.diff.background.views.chat.visibilityKind, 'hidden');
  update = ({ theme, sources }) => {
    theme.scene.chat.layers[0].opacity = .6;
    return { theme, sources };
  };
  assert.equal((await send('显示对话层', transparent.id)).details.themeProposal.diff.background.views.chat.visibilityKind, 'shown');

  update = ({ theme, sources }) => {
    sources[theme.wallpaper.asset].method = 'partner-sr';
    sources[theme.wallpaper.asset].note = 'Updated source record';
    return { theme, sources };
  };
  const recorded = (await send('再清楚一点', start.id)).details.themeProposal.diff;
  assert.equal(recorded.background.bytesChanged, false);
  assert.equal(recorded.background.methodChanged, true);
  assert.equal(recorded.background.views.chat.displayChanged, false);
  assert.equal(recorded.enhancementUnchanged, true);

  update = async ({ theme }, inbox) => {
    const detail = await sharp({ create: { width: 48, height: 27, channels: 3, background: '#167c66' } }).webp().toBuffer();
    await writeFile(join(inbox, 'clear.webp'), detail);
    theme.wallpaper.asset = 'clear.webp';
    return { theme };
  };
  const enhanced = (await send('再清楚一点', start.id)).details.themeProposal.diff;
  assert.equal(enhanced.background.bytesChanged, true);
  assert.equal(enhanced.enhancementUnchanged, false);

  update = ({ theme, sources }) => ({ theme: { ...theme, name: '柔化', wallpaper: { ...theme.wallpaper, blur: 8 } }, sources });
  const softened = (await send('柔化壁纸', start.id)).details.themeProposal.diff.background;
  assert.equal(softened.views.chat.softnessChanged, true);
  assert.equal(softened.bytesChanged, false);
});

test('image operation and intake deadlines survive through the Runner reply', async t => {
  let hub;
  const dir = await temp(t, () => hub?.close());
  const bytes = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#123456' } }).png().toBuffer();
  const sample = { ...engine.sample(), schemaVersion: 2, scene: { home: { layers: [layer('sky', 'sky.png')] } } };
  hub = createHub({ dataDir: dir, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, roomDirs: [inbox] }) => {
      await writeFile(join(inbox, 'sky.png'), bytes);
      emit({ type: 'final-answer', text: block(sample) });
    }
  } });
  const metadata = sharp.prototype.metadata, toBuffer = sharp.prototype.toBuffer, timeout = AbortSignal.timeout;
  for (const [phase, issue, copy] of [
    ['decode', 'disk', /储存空间不足/],
    ['encode', 'timeout', /用时太长/],
    ['intake', 'timeout', /用时太长/]
  ]) await t.test(phase, async st => {
    if (phase === 'decode') st.mock.method(sharp.prototype, 'metadata', async function (...args) {
      if (this.options.input?.buffer?.equals(bytes)) throw Object.assign(Error('fixture full disk'), { code: 'ENOSPC' });
      return metadata.apply(this, args);
    });
    if (phase === 'encode') st.mock.method(sharp.prototype, 'toBuffer', function (...args) {
      if (this.options.formatOut === 'webp') return Promise.reject(Error('fixture\ntimeout: 62% complete'));
      return toBuffer.apply(this, args);
    });
    if (phase === 'intake') st.mock.method(AbortSignal, 'timeout', duration =>
      duration === 30_000 ? AbortSignal.abort(new DOMException('fixture intake deadline', 'TimeoutError')) : timeout(duration));
    const chat = codex(hub, dir);
    const run = await hub.runner.start(chat.id, '/theme 深海', [], { themeCommand: true });
    await run.done;
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.equal(row.details.themeIssue, issue, row.content);
    assert.equal(row.content.match(/未生成主题提案/g).length, 1);
    assert.match(row.content, copy);
    assert.equal(row.details.themeProposal, undefined);
  });
});

test('missing and disguised assets remain readable, stop during ingest wins, and a failed database write leaves no proposal', async t => {
  let mode, hub;
  const dir = await temp(t, () => hub?.close());
  const mediaTheme = { ...draft, scene: { home: { layers: [layer('sky', 'sky.webp')] } } };
  delete mediaTheme.mascot;
  const image = await sharp({ create: { width: 320, height: 180, channels: 3, background: '#123456' } }).webp().toBuffer();
  const oversized = await sharp({ create: { width: 8193, height: 1, channels: 3, background: '#123456' } }).webp().toBuffer();
  hub = createHub({ dataDir: dir, port: 0, registry, muteAlerts: true, implementations: {
    codex: async ({ emit, roomDirs }) => {
      if (mode !== 'missing') await writeFile(join(roomDirs[0], 'sky.webp'), mode === 'fake' ? 'fake' : mode === 'oversized' ? oversized : image);
      emit({ type: 'replace', text: block(mediaTheme) });
    }
  } });
  const chat = codex(hub, dir);
  const begin = () => hub.runner.start(chat.id, '/theme 海', [], { themeCommand: true });
  for (mode of ['missing', 'fake', 'oversized']) {
    const run = await begin();
    await run.done;
    const row = hub.store.messageById(chat.id, run.assistant.id);
    assert.equal(row.status, 'complete');
    assert.match(row.content, /主题设计完成。[\s\S]*未生成主题提案/);
    assert.equal(row.details.themeProposal, undefined);
    assert.equal(hub.runner.active.has(chat.id), false);
  }
  mode = 'valid';
  const originalIngest = hub.themes.proposals.ingest.bind(hub.themes.proposals);
  const blocked = Promise.withResolvers(), released = Promise.withResolvers();
  hub.themes.proposals.ingest = async (...args) => {
    blocked.resolve();
    await released.promise;
    return originalIngest(...args);
  };
  const interrupted = await begin();
  await blocked.promise;
  assert.equal(hub.store.messageById(chat.id, interrupted.assistant.id).status, 'running');
  await hub.runner.stop(chat.id);
  released.resolve();
  await interrupted.done;
  assert.equal(hub.store.messageById(chat.id, interrupted.assistant.id).status, 'interrupted');
  assert.equal(hub.runner.active.has(chat.id), false);
  assert.deepEqual(hub.store.themeProposalAssets('media'), []);

  hub.themes.proposals.ingest = originalIngest;
  hub.store.setThemeProposalMedia = () => { throw Error('Fixture database write failure'); };
  const failed = await begin();
  await failed.done;
  const row = hub.store.messageById(chat.id, failed.assistant.id);
  assert.equal(row.status, 'error');
  assert.match(row.details.error, /回复未能保存/);
  assert.equal(row.details.themeProposal, undefined);
  assert.equal(hub.runner.active.has(chat.id), false);
  assert.deepEqual(hub.store.themeProposalAssets('media'), []);
  assert.deepEqual(await readdir(join(dir, 'themes', 'inbox')), []);
});
