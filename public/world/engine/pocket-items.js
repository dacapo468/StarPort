export const POCKET_ITEMS = Object.freeze({
  bubbles: {
    name: '泡泡水', useLabel: '和{name}吹泡泡', memory: 'bubbleQueue', identity: 'deepseek',
    icon: 'M5 11h8v10H5z M7 11V8h4v3 M15 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M14 11a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    line: '这个给你。先别戳呀！', repeat: '这次你接住哦。', familiar: '老规矩，最大的归你。',
    discovery: ['泡泡排队', '最后一个泡泡飘了回来。', '她把最大的一只留给了你。', '和熟络的小肥鱼站在空地上，对她使用泡泡水。', 20],
  },
  bookmark: {
    name: '书签', useLabel: '把书签递给{name}', memory: 'bookmarkPage', identity: 'claude',
    icon: 'M6 3h12v18l-6-4-6 4z M9 7h6 M9 10h4',
    line: '下次从这行接着读，好吗？', repeat: '这一页还夹着呢。',
    discovery: ['夹在这一页', '她把书往你身边挪了一点。', '你们在同一行停了下来。', '和熟络的 Claude 站在空地上，对她使用书签。', 20],
  },
  note: {
    name: '便签', useLabel: '把便签递给{name}', memory: 'keptNote', identity: 'codex',
    icon: 'M5 4h14v10l-6 6H5z M13 20v-6h6 M8 8h7 M8 11h5',
    line: '别误会，我只是看不惯折角。', repeat: '这张也先放我这里吧。',
    discovery: ['没扔掉的便签', '她背过身抚平了折角。', '便签被仔细地收了起来。', '和熟络的 GPT 站在空地上，对她使用便签。', 20],
  },
  paperPlane: {
    name: '纸飞机', useLabel: '和{name}放纸飞机', memory: 'planeReturns', identity: 'antigravity',
    icon: 'M2 10 22 3l-5 18-5-7z M12 14 22 3 M12 14l-3 5v-6',
    line: '一号跑道，准备接机！', repeat: '下一圈还是飞回你这里！',
    discovery: ['返航', '机翼上多了一个小圆圈。', '纸飞机转了一圈，回到你的手边。', '和熟络的 Gemini 站在空地上，对她使用纸飞机。', 20],
  },
});

const responses = {
  gentle: { line: '我们一起慢慢玩吧。', nod: .16, reach: .32, lift: 0 },
  chill: { line: '这个挺有意思。', nod: .06, reach: .24, lift: 0 },
  clingy: { line: '再陪我玩一次嘛。', nod: .12, reach: .42, lift: 5 },
  tsundere: { line: '既然你都递过来了。', nod: -.17, reach: .19, lift: 0 },
  energetic: { line: '好呀！再来一次！', nod: .08, reach: .52, lift: 13 },
  cool: { line: '嗯，我来试试。', nod: -.04, reach: .28, lift: 0 },
};

export function pocketResponse(personality) {
  return Object.hasOwn(responses, personality) ? responses[personality] : responses.gentle;
}

export const pocketMemoryItems = Object.fromEntries(
  Object.entries(POCKET_ITEMS).map(([id, item]) => [item.memory, id]),
);
