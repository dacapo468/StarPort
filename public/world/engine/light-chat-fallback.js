export const LIGHT_CHAT_ACTIONS = Object.freeze([
  'slap_launch', 'bonk_flatten', 'tackle_pin', 'drag_to_pc', 'flying_hug',
  'go_to_sofa', 'spin_celebrate', 'chase_bonk', 'sulking_turn', 'nod_react',
  'share_onigiri', 'chiikawa_pajama_dance'
]);

// Look for an invitation or request to act, rather than a mention of an object.
const cues = [
  ['share_onigiri', /饭团|onigiri|rice balls?/i, ['一起吃饭团吧。'], ['Let’s share a rice ball.']],
  ['chiikawa_pajama_dance', /派对舞|一起跳舞|dance together/i, ['一起踩这个拍子。'], ['Follow the beat.']],
  ['chase_bonk', /(?:来|快|敢|试试)追我|追得上我|追着我(?:打|敲)|\b(?:chase me|catch me if you can)\b/i, ['那你可得跑快点！', '跑吧，我来追。'], ['Better run fast!', 'Go on—I’ll chase you.']],
  ['drag_to_pc', /(?:拽|拉|拖|押|带)我(?:去|到)(?:主机|电脑|工作台|工位)|\b(?:drag|take|march) me to (?:the |my )?(?:pc|computer|desk)\b/i, ['走，电脑就在那边。', '跟上，我带你过去。'], ['Come on, the computer’s over there.', 'This way. I’ll take you.']],
  ['go_to_sofa', /(?:一起|陪我|来|过来|牵我去)(?:去)?(?:沙发(?:上)?坐|坐沙发|坐坐)|(?:去|到)沙发(?:上)?坐(?:坐|吧|下)|\b(?:sit with me|(?:let.s |come )(?:sit|cuddle) (?:on|by) the (?:sofa|couch))\b/i, ['好呀好呀！我先去沙发等你～', '好呀好呀，我先跑去沙发等你过来～'], ['Yay! I’ll run to the sofa and wait for you!', 'Yay! I’ll grab us a spot on the sofa!']],
  ['spin_celebrate', /(?:来|一起|快|咱们|我们)庆祝|庆祝一下|(?:转个圈|撒个花)(?:吧|庆祝)|\b(?:let.s celebrate|time to celebrate|do a victory dance|spin with me)\b/i, ['太好了，来转一圈！', '这下得撒花啦！'], ['We did it! Let’s spin!', 'That calls for confetti!']],
  ['flying_hug', /贴贴|抱抱|抱我(?:一下|一会|吧)?|给我(?:个|一个)拥抱|来(?:个|一个)拥抱|\b(?:nuzzle(?: me)?|hug me|give me a hug|can i have a hug|come here for a hug)\b/i, ['一起贴贴。', '靠近一点。'], ['Let’s nuzzle.', 'Scoot a little closer.']],
  ['tackle_pin', /(?:扑倒|按倒|摁倒|按住|放倒)我|\b(?:tackle me|pin me down)\b/i, ['抓住你啦！', '准备好，我来啦！'], ['Got you!', 'Ready? Here I come!']],
  ['slap_launch', /(?:拍|扇)飞我|把我(?:拍|扇)飞|扇我(?:一|个|一下)|给我(?:一|个)巴掌|\b(?:slap me|send me flying)\b/i, ['看招！', '你可接好了！'], ['Here it comes!', 'Brace yourself!']],
  ['bonk_flatten', /(?:敲|锤|砸|拍)扁我|把我(?:敲|锤|砸|拍)扁|敲我(?:的头|脑袋|一下)|给我(?:来)?(?:个|一记)暴扣|\b(?:bonk me|flatten me)\b/i, ['咚！', '脑袋借我敲一下。'], ['Bonk!', 'One little bonk, coming up.']],
  ['sulking_turn', /(?:装|假装)(?:生气|不理我)|背过身(?:吧|一下)|逗你(?:玩|生气)|\b(?:pretend (?:to be mad|you.re mad)|(?:go on and |please )?sulk (?:a little|for a bit)|ignore me for a bit|i.m teasing you)\b/i, ['哼，我先背过身去。', '好哇，我要闹别扭了。'], ['Hmph. I’m turning around.', 'All right. I’m sulking now.']],
  ['nod_react', /(?:你)?点(?:个|点)头|\b(?:just nod|give me a nod|nod for me)\b/i, ['嗯，听见啦。', '嗯哼。'], ['Mm-hm.', 'I hear you.']]
];

const gentleOnly = /(?:不想|不许|不要|不用|不必|别再|别对我|说反话|开(?:个)?玩笑而已|你忙吧|先忙吧|在忙|别忙着)|(?:别|莫)(?:给我|帮我|来)?(?:贴|抱|追|扑|拍|打|敲|扇|按|拖|过来|庆祝|坐|去沙发|陪我(?:去)?沙发)|\b(?:don[’']?t|do not|never|no more|no need to|no (?:hugs|chasing|slapping)|rather not|not now|not in the mood|(?:you|you.re|are you|i.m) busy|just kidding)\b/i;
const english = (text, language) => !/\p{Script=Han}/u.test(text) && (/[a-z]/i.test(text) || language === 'en');

const voices = {
  gentle: [['我在呢，慢慢说。', '我陪你待一会儿。', '嗯，我听着呢。'], ['I’m here. Take your time.', 'I’ll stay a little while.', 'Mm, I’m listening.']],
  clingy: [['过来一点，我想听你说。', '我还想陪你一会儿。', '嗯，我陪着你呢。'], ['Come a bit closer. I want to hear you.', 'I’d like to stay a little longer.', 'Mm. I’m right here with you.']],
  tsundere: [['哼，我可有在听。', '说嘛，我又没走。', '知道啦，我陪你。'], ['Hmph. I’m listening.', 'Go on. I’m still here.', 'Okay, okay. I’ll stay with you.']],
  energetic: [['在听在听，继续呀！', '我在这儿！你慢慢说。', '收到！来聊一会儿？'], ['I’m listening! Go on.', 'I’m right here! Take your time.', 'Got it! Want to chat for a bit?']],
  cool: [['嗯，我听着。', '听见了，我在。', '来，聊一会儿。'], ['Mm. I’m listening.', 'I hear you. I’m here.', 'Come on. Let’s talk for a bit.']],
  chill: [['嗯哼，坐下来慢慢说。', '刚好可以歇会儿。', '我还在这儿，慢慢来。'], ['Mm-hm. Take a seat and tell me.', 'Good time for a little breather.', 'I’m still here. No rush.']]
};

const busyLines = [
  ['我先收个尾，忙完再陪你。', '我听见啦，等我一下。', '等我忙完，回来接着聊。'],
  ['Let me finish up, then I’ll join you.', 'I hear you. Give me a moment.', 'Let’s pick this up when I’m done.']
];
const busyVoice = {
  gentle: ['我还在忙，等我一小会儿，好吗？', 'I’m still working. Can you give me a little time?'],
  clingy: ['等我忙完，回来陪我一会儿。', 'Come keep me company when I’m done, okay?'],
  tsundere: ['等我收个尾，记得回来哦。', 'Let me finish this. You’d better come back.'],
  energetic: ['听见啦！收个尾我就来。', 'I hear you! I’ll be over as soon as I wrap up.'],
  cool: ['我先做完手上的事，稍后聊。', 'I’ll finish this first. Talk in a bit.'],
  chill: ['我还有一点，你先歇会儿。', 'I’ve got a little left. Take a breather.']
};
const everyday = [
  [/晚安|\bgood night\b/i, ['晚安，睡个好觉。', '晚安，睡前歇一歇。'], ['Good night. Sleep well.', 'Night. Get some rest.']],
  [/早安|早上好|\bgood morning\b/i, ['早呀，今天慢慢来。', '早上好，坐会儿吗？'], ['Morning. No need to rush today.', 'Good morning. Care to sit for a bit?']],
  [/好累|有点累|心情不好|难过|\b(?:i.m tired|rough day|i feel sad)\b/i, ['来歇会儿，我陪你。', '今天辛苦了，慢慢来。'], ['Come rest a while. I’ll stay.', 'It’s been a long day. Take your time.']],
  [/谢谢|多谢|\b(?:thanks|thank you)\b/i, ['客气什么呀。', '能陪上你就好。'], ['Anytime.', 'I’m glad I could be here.']]
];

export const lightChatGentleOnly = text => gentleOnly.test(text);

export function localLightChat({ text, personality, language, recent = [], busy = false }) {
  const lang = english(text, language) ? 1 : 0;
  const soft = busy || lightChatGentleOnly(text);
  const cue = soft ? null : cues.find(([, pattern]) => pattern.test(text));
  const topic = soft || cue ? null : everyday.find(([pattern]) => pattern.test(text));
  const voice = (voices[personality] || voices.gentle)[lang];
  const sceneLines = cue ? cue[lang + 2] : topic ? topic[lang + 1] : [];
  // Repeated invitations can reuse the happy acceptance instead of sounding like unrelated chat.
  if (cue?.[0] === 'go_to_sofa') {
    return { text: sceneLines.find(line => line !== recent.at(-1)) ?? sceneLines[0], action: cue[0] };
  }
  const expressive = personality === 'energetic' || personality === 'clingy';
  const options = busy ? [(busyVoice[personality] || busyVoice.gentle)[lang], ...busyLines[lang]]
    : [...(expressive ? sceneLines : [...sceneLines].reverse()), ...voice];
  const last = recent.slice(-4).reverse();
  const line = options.find(option => !last.includes(option)) ||
    options.reduce((oldest, option) => last.indexOf(option) > last.indexOf(oldest) ? option : oldest);
  return { text: line, action: cue?.[0] || 'nod_react' };
}
