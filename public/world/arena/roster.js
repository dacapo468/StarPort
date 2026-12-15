import { modalText as t } from '../shell/world-modal.js';

const signatures = {
  deepseek: ['冒泡三连弹', '深海潮汐波浪', '#5ed3ef', '来接小肥鱼的泡泡！', '看，泡泡排好队啦！', '哇，像鱼一样滑过去了！', '噗，尾巴都摆快了！', '回来啦？泡泡替你留着。', '呀，泡泡追不上你啦！', '嘿嘿，尾巴也有功劳！', '一起漂回客厅吧。'],
  claude: ['书页护盾', '晨光典籍射线', '#efc875', '写完这一页，陪我过两招？', '请留意页边的光。', '时机很准。这一笔值得记下。', '看来要翻到下一章了。', '刚好停在这一页，继续吧。', '这回合，我想替你记下来。', '下一页换你来写，好吗？', '把平局夹进书签里吧。'],
  chatgpt: ['炽焰火星弧', '龙息火焰冲锋', '#ff8e69', '龙翼热好啦，来吗？', '火星来了，小心衣角！', '好快！我差点扑了个空。', '哎呀，角都要冒烟了。', '事情处理好啦？我等着你呢。', '输给你也可以讨个抱抱吧？', '嘿，给你留了下一局。', '平局。一起收起爪子吧！'],
  gemini: ['双星光矢', '星芒折跃', '#b7a6ff', '我画了条星轨，你来试试？', '猜猜下一颗星落在哪？', '你走出了一条更漂亮的轨迹！', '两颗星都开始加速了。', '你的那颗星一直亮着。', '今晚的星图画你名字！', '我把这一笔星光分你一半。', '两颗星刚好并排。'],
};
const generic = ['星港光弹', '星环冲击', '', '来过两招吗？', '看这边！', '躲得真漂亮！', '我要再认真一点了。', '回来啦，我们接着来。', '漂亮，这局是你的！', '等你准备好，我们再来。', '一起回去休息吧。'];
const personalities = {
  energetic: ['我可要出招啦！', '跟着节奏，再来！', '差一点就捉到你了！', '碰到啦，还能再闪！', '回来了？接着来！', '这局是你的！击个掌？', '嘿，这次让我赢一局。', '再多打一拍也分不出来！'],
  gentle: ['想活动一下吗？我陪你。', '我会先让你看清。', '躲得刚刚好。', '站稳就好，我等你。', '刚刚那一步还记得吗？', '你打得很稳，我很开心。', '今天练得够多了，歇歇吧。', '我们刚好打成平手。'],
  tsundere: ['正好有空，陪你练练。', '这招才刚热身！', '……这一闪还不错。', '都提醒你看脚下了。', '哼，你总算回来啦。', '再打一局，我肯定能赢。', '今天算我略强一点。', '就先算我们一样厉害。'],
  chill: ['忙完啦？活动两下。', '就用这一招吧。', '这步走得真轻松。', '这一招停不住呀。', '回来啦？刚好能续上。', '输了也舒坦，走吧。', '我侥幸赢一回。', '平手，刚好该休息了。'],
  clingy: ['可以……和我练习一局吗？', '我要放招啦，你看我！', '啊，好厉害。', '呀，碰疼了没有？', '你回来啦，我一直在这儿。', '那我可以缠着你再来一回吗？', '赢了以后也可以一起坐吗？', '分不出输赢，也挺好呀。'],
  cool: ['来，过两招。', '看清这一招。', '漂亮。', '下一次往侧面闪。', '你回来了。可以继续。', '我记住你的走位了。', '下一次，你就能避开。', '旗鼓相当。下次再约。'],
};
const categories = ['invite', 'skill', 'dodge', 'hurt', 'resume', 'win', 'lose', 'draw'];

export function arenaRoster(companion = {}) {
  const id = companion.id;
  const key = id ? /^default_(\w+)$/.exec(id)?.[1] :
    ({ codex: 'chatgpt', antigravity: 'gemini' })[companion.officialIdentity] ?? companion.officialIdentity;
  const type = Object.hasOwn(signatures, key) ? key : 'generic';
  const [skill, ultimate, color, ...lines] = signatures[type] ?? generic;
  const personality = Object.hasOwn(personalities, companion.personality) ? personalities[companion.personality] : null;
  const script = type === 'generic' && personality || lines;
  const dialogue = Object.fromEntries(categories.map((category, index) => [category, script[index]]));
  dialogue.hit = ({
    deepseek: '泡泡碰到啦，我帮你吹走！', claude: '停半拍，再找你的步子。',
    chatgpt: '哎呀，火星擦到了。下次闪到我翅膀边！', gemini: '这颗星撞歪了，下一步还能接住。',
  })[type] ?? script[3];
  return { type, skill, ultimate, color, dialogue };
}

export function arenaLine(profile, level, category) {
  const line = t(profile.dialogue[category]);
  if (level < 3) return line;
  return line + ' ' + t(({
    invite: '这一局留给我们。', skill: '你懂我的节奏。', dodge: '还是你最懂我。',
    hit: '我陪你接回来。', hurt: '在你面前可以尽兴一点。', resume: '我在呢。', win: '等会儿坐我旁边。',
    lose: '回去也坐我旁边吧。', draw: '走吧，老位置见。',
  })[category]);
}
