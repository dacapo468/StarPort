import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { localTime } from '../src/workflows/common.mjs';
import { PROVIDERS } from '../src/providers.mjs';

const source=readFileSync(new URL('../public/i18n.js',import.meta.url),'utf8');
function load(saved=new Map()){
  const sandbox={localStorage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)}};
  runInNewContext(source,sandbox);return sandbox.StarportI18n;
}
function workbenchTranslations() {
  const i18n = load();
  const index = readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(index, /i18n\.js"><\/script>\s*<script defer src="\/gear-translations\.js"/);
  runInNewContext(readFileSync(new URL('../public/gear-translations.js',import.meta.url),'utf8'), {StarportI18n:i18n});
  runInNewContext(readFileSync(new URL('../public/model-manager-translations.js',import.meta.url),'utf8'), {StarportI18n:i18n});
  runInNewContext(readFileSync(new URL('../public/workbench-translations.js',import.meta.url),'utf8'), {StarportI18n:i18n});
  return i18n;
}
test('queue pause controls, hints and reasons have English translations',()=>{
  const i18n=load(new Map([['starport-language','en']]));
  const labels=[
    ['已暂停','Paused'],
    ['暂停队列','Pause queue'],
    ['继续发送','Resume sending'],
    ['当前任务完成后自动发送','Sends automatically when the current task finishes'],
    ['暂停队列，当前任务完成后暂不自动发送','Pause the queue. Pending messages will wait after the current task finishes.'],
    ['恢复队列，当前任务完成后自动继续发送','Resume sending when the current task finishes'],
    ['恢复队列并立即从第 1 条开始发送','Resume the queue and send the first message now'],
    ['队列已暂停，加入后需手动继续发送…','Queue paused. Resume sending when ready…'],
    ['当前任务已停止','The current task was stopped'],
    ['当前任务已失败','The current task failed'],
    ['当前任务需要处理','The current task needs attention'],
    ['服务已重新启动','The service restarted'],
    ['已从备份恢复','Restored from backup'],
    ['上一条未发送成功','The previous message could not be sent'],
    ['引导未送达','Steering message was not delivered'],
  ];
  for(const [label,english] of labels)assert.equal(i18n.t(label),english);
});
test('swarm seat conflicts are translated in template errors and run cards',()=>{
  const i18n=load(new Map([['starport-language','en']]));
  const messages=[
    ['蜂群席位标识「w-1」与行动席实例点名冲突，请修改该席位的 ID 或名称。',
      'The swarm seat identifier “w-1” conflicts with a numbered action seat mention. Change the seat ID or name.'],
    ['蜂群模板存在点名冲突：@w-1。请修改对应席位的 ID 或名称。',
      'This swarm template has an ambiguous mention (@w-1). Change the corresponding seat ID or name.']
  ];
  for(const [zh,en] of messages)assert.equal(i18n.notice(zh),en);
  i18n.setLanguage('zh');
  for(const [zh] of messages)assert.equal(i18n.notice(zh),zh);
});
test('Claude background notices translate current, historical and timed-out messages',()=>{
  const i18n=load(new Map([['starport-language','en']]));
  const commands='本轮结束时仍在运行的后台命令已随本轮停止：npm test、构建 等 6 个。';
  const commandsEn='Background commands still running when this turn ended were stopped: npm test, 构建 (6 total).';
  const hint='星港在每轮结束时关闭 Claude Code，需要持续运行的服务请在终端里单独启动。';
  const hintEn=' Starport closes Claude Code after each turn. Start long-running services directly in a terminal.';
  const timeout='等待后台命令已达时间上限。';
  const timeoutEn='The wait for background commands reached its time limit.';
  const messages=[
    [commands+hint.replace('Code，','Code（与 claude -p 相同），'),commandsEn+hintEn.replace('turn.','turn (like claude -p).')],
    [commands+hint,commandsEn+hintEn],
    [timeout+commands+hint,timeoutEn+' '+commandsEn+hintEn],
    [timeout+'本轮结束时仍在运行的后台任务已随本轮停止：npm test、Explore。',
      timeoutEn+' Background tasks still running when this turn ended were stopped: npm test, Explore.'],
    ['Claude Code 在等待后台任务时提前退出（exit code 2）。'+timeout+commands+hint,
      'Claude Code exited early while waiting for background tasks (exit code 2). '+timeoutEn+' '+commandsEn+hintEn],
  ];
  for(const [zh,en] of messages)assert.equal(i18n.notice(zh),en);
  i18n.setLanguage('zh');
  for(const [zh] of messages)assert.equal(i18n.notice(zh),zh);
});
test('Little Planet first-entry hint and dismissal are translated',()=>{
  const i18n=load(new Map([['starport-language','en']]));
  const hint='每与一位星港默认 AI 娘成功对话一次，就会在小星球里激活一位 AI 娘。';
  assert.equal(i18n.t(hint),'Your first successful chat with each built-in Starport companion unlocks her in Little Planet.');
  assert.equal(i18n.t('知道了'),'Got it');
  i18n.setLanguage('zh');
  assert.equal(i18n.t(hint),hint);
});
test('the pocket, item and discovery clue have English labels',()=>{
  const i18n=load(new Map([['starport-language','en']]));
  for(const [label,english] of [['饭团','Rice ball'],['使用道具','Use item'],['随身口袋','Pocket'],
    ['靠近空闲伙伴，使用随身口袋里的饭团','Use the rice ball in your pocket near an idle companion.']]){
    assert.equal(i18n.t(label),english);
  }
});
test('entry pages load the shared translation source',()=>{
  const pages=['index.html','world/index.html','latex/index.html'];
  for(const path of pages){
    const html=readFileSync(new URL('../public/'+path,import.meta.url),'utf8');
    assert.match(html, /src="\/i18n\.js(?:\?[^"]*)?"/, path);
  }
});
test('outdated export backend explains how to reload in both languages',()=>{
  const i18n=load();
  const warning='星港后台仍是旧版本。请等待运行中的任务结束、星港自动重载后再导出，或重启星港。';
  assert.match(i18n.t(warning), /older backend.*reload automatically.*restart Starport/);
  i18n.setLanguage('zh');
  assert.equal(i18n.t(warning), warning);
});
test('the built-in music playlist and playlist pickers are translated',()=>{
  const i18n=load();
  const labels=[
    ['星港默认歌单','Starport BGM'],
    ['全部本地音乐','All local music'],
    ['添加到歌单','Add to playlist'],
    ['更多操作','More actions'],
    ['下一首播放','Play next'],
    ['加入播放队列','Add to queue'],
    ['播放队列','Play queue'],
    ['播放队列为空','The play queue is empty'],
    ['清空队列','Clear queue'],
    ['移出播放队列','Remove from queue'],
    ['‹ 返回','‹ Back'],
    ['删除文件','Delete file'],
    ['修改歌曲显示名称：','Change the track title:'],
    ['已加入歌单','In a playlist'],
    ['暂无可加入的歌单','No playlists yet'],
    ['＋ 新建歌单','＋ New playlist'],
    ['歌单不存在','Playlist not found'],
    ['选择自动播放歌单和歌曲','Choose autoplay playlist and track'],
    ['小星球','Little Planet'],
    ['进入小星球','Enter Little Planet'],
    ['退出小星球','Exit Little Planet'],
    ['小星球自动播放','Little Planet autoplay'],
    ['小星球自动播放设置','Little Planet autoplay setting'],
    ['每次进入小星球时自动开始播放音乐','Play music every time you enter Little Planet'],
    ['默认首曲','First track'],
    ['搜索歌单中的歌曲','Search tracks in this playlist'],
    ['该歌单还没有歌曲','This playlist has no tracks yet'],
    ['当前歌单没有匹配的歌曲','No matching tracks in this playlist'],
    ['按歌单默认顺序（不指定单曲）','Follow playlist order (no specific track)'],
    ['按歌单默认顺序','Follow playlist order'],
    ['选择歌单','Choose playlist'],
    ['选择歌曲','Choose track'],
    ['自动播放模式无效','Invalid autoplay mode'],
    ['指定的歌曲不在自动播放歌单中','The selected track is not in the autoplay playlist'],
    ['当前启动会话无法领取小星球自动播放','Little Planet startup autoplay is unavailable for this session'],
    ['冷启动星港后首次打开小星球时自动开始播放','Play on the first Little Planet entry after starting Starport'],
    ['不会自动开始播放音乐','Never autoplay'],
    ['当前歌单被设为自动播放歌单，不能删除；请先切换自动播放歌单后再删除',
      'Choose a different autoplay playlist before deleting this one.'],
  ];
  for(const [label,english] of labels)assert.equal(i18n.t(label),english);
  assert.equal(i18n.t('当前选择：{selection}', { selection: 'Starport BGM' }), 'Selection: Starport BGM');
  assert.equal(i18n.t('已设为下一首播放：{title}',{title:'Take Me Back'}),'Playing next: Take Me Back');
  assert.equal(i18n.t('已加入播放队列：{title}',{title:'Take Me Back'}),'Added to queue: Take Me Back');
  assert.match(i18n.t('删除本地文件？\n\n{title}\n\n文件会从磁盘永久删除，并从所有歌单中移除，无法撤销。',{title:'Take Me Back'}),
    /^Delete the local file\?\n\nTake Me Back\n\n/);
  assert.equal(i18n.t('确定从本地曲库移除「{title}」吗？',{title:'Take Me Back'}),
    'Remove “Take Me Back” from the local music library?');
  i18n.setLanguage('zh');
  for(const [label] of labels)assert.equal(i18n.t(label),label);
});
test('language preference survives a new page and falls back safely',()=>{
  const saved=new Map(),first=load(saved);assert.equal(first.language,'en');
  first.setLanguage('zh');const chinese=load(saved);assert.equal(chinese.language,'zh');assert.equal(chinese.locale,'zh-CN');
  assert.equal(chinese.t('设置'),'设置');
  chinese.setLanguage('en');const next=load(saved);assert.equal(next.language,'en');assert.equal(next.locale,'en-US');
  assert.equal(next.t('已导入 {count} 个对话',{count:3}),'Imported 3 conversations');
  assert.equal(next.notice('目标 Token 预算应为正整数'),'Must be a positive integer: Goal token budget');
  assert.equal(next.notice('provider raw diagnostic: 用户原文'),'provider raw diagnostic: 用户原文');
  assert.equal(next.notice('Antigravity 报错：quota exceeded\nretry later'),'Antigravity reported an error: quota exceeded\nretry later');
  assert.equal(next.notice('DeepSeek 本轮未正常结束：interrupted'),'DeepSeek did not finish this turn normally: interrupted');
  assert.equal(next.notice('当前工具模型列表中未找到「gpt-6.2-sol」，暂未确认其思考档位；请刷新列表重新选择模型，或将思考强度改为跟随工具默认'),'Model "gpt-6.2-sol" was not found in the tool\'s current model list, so its effort levels could not be verified. Refresh the list and select a model, or use the tool default.');
  next.setLanguage('invalid');assert.equal(next.language,'en');
});

test('prompt cache labels, token tooltips and explanations are bilingual',()=>{
  const i18n=load();
  const labels=[
    ['提示词缓存','Prompt cache'],
    ['缓存 {percent}','Cache 94%'],
    ['缓存命中：{percent}','Cache hit rate: 94%'],
    ['缓存读：{tokens}','Cache reads: 12 tokens'],
    ['缓存写：{tokens}','Cache writes: 12 tokens'],
    ['新输入：{tokens}','Uncached input: 12 tokens'],
    ['总输入：{tokens}','Total input: 12 tokens'],
    ['最近一轮命中率','Latest turn hit rate'],
    ['当前对话累计命中率','Chat-wide hit rate'],
    ['当前对话累计（{turns} 轮）','Chat-wide hit rate (3 turns)'],
    ['最近一轮缓存读','Latest turn cache reads'],
    ['最近一轮缓存写','Latest turn cache writes'],
    ['最近一轮未命中输入','Latest turn uncached input'],
    ['累计缓存读','Total cache reads'],
    ['累计缓存写','Total cache writes'],
    ['累计总输入','Total input across turns'],
    ['这是当前厂商在本对话中首次报告缓存用量。','This is the first cache usage report from this provider in this chat.'],
    ['上一条回复使用了不同的厂商。','The previous reply used a different provider.'],
    ['本轮报告了上下文压缩。','The tool reported context compaction this turn.'],
    ['当前厂商在本轮切换了模型。','The provider used a different model this turn.'],
    ['本轮开启了新的原工具会话。','This turn started a new session in the native tool.'],
    ['本轮与上一轮有效统计间隔至少 5 分钟。','At least 5 minutes passed between this turn and the previous turn with cache data.'],
    ['命中率较上一轮明显下降，输入前缀可能发生了变化。','The hit rate dropped sharply since the previous turn. The input prefix may have changed.'],
    ['Claude 将未命中输入、缓存读和缓存写相加得到总输入。',"Claude's total input is the sum of uncached input, cache reads, and cache writes."],
    ['Codex 报告的总输入已包含缓存读。同一会话按轮取差值，必要时使用最近一次请求。','Codex includes cache reads in total input. Each turn uses the change in session totals, or the latest request when needed.'],
    ['厂商报告的总输入已包含缓存读。','The provider includes cache reads in its reported input total.'],
    ['总输入为未命中输入、缓存读和已报告的缓存写之和。','Total input is the sum of uncached input, cache reads, and reported cache writes.']
  ];
  const values={percent:'94%',tokens:'12 tokens',turns:3};
  for(const [label,english] of labels)assert.equal(i18n.t(label,values),english);
  i18n.setLanguage('zh');
  for(const [label] of labels)assert.equal(i18n.t(label,values),label.replace(/\{(\w+)\}/g,(_,key)=>values[key]));
});

test("Claude Code's output-cap error explains what happened instead of naming an env var",()=>{
  const saved=new Map(),error="API Error: Claude's response exceeded the 128000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.";
  const english=load(saved).notice(error);
  // Research runs at max effort on purpose, so the note offers staged thinking rather than a lower effort.
  assert.match(english,/128000-token output limit/);assert.match(english,/cannot be raised/);assert.match(english,/in stages/);
  assert.doesNotMatch(english,/CLAUDE_CODE_MAX_OUTPUT_TOKENS|[Ll]ower the thinking effort/);
  load(saved).setLanguage('zh');const chinese=load(saved).notice(error);
  assert.match(chinese,/128000 token 的输出上限/);assert.match(chinese,/调不高/);assert.match(chinese,/分阶段/);
  assert.doesNotMatch(chinese,/CLAUDE_CODE_MAX_OUTPUT_TOKENS|调低/);
});

test('a fresh page uses English when storage is absent, unsupported or unavailable',()=>{
  for(const localStorage of [undefined,{getItem:()=>null},{getItem:()=> 'fr'},
    {getItem(){throw Error('Storage blocked');},setItem(){throw Error('Storage blocked');}}]){
    const sandbox={localStorage};runInNewContext(source,sandbox);
    assert.equal(sandbox.StarportI18n.language,'en');
    assert.equal(sandbox.StarportI18n.t('设置'),'Settings');
    assert.equal(sandbox.StarportI18n.setLanguage('zh'),'zh');
  }
});
test('all provider labels, choices and help texts have an English translation',()=>{
  const i18n=load();
  for(const provider of Object.values(PROVIDERS)){
    const texts=[provider.notes,...provider.fields.flatMap(field=>[field.label,field.placeholder,...(field.choices||[]).flatMap(choice=>[choice.label,choice.description])])];
    for(const text of texts.filter(text=>text&&/\p{Script=Han}/u.test(text)))assert.ok(Object.hasOwn(i18n.english,text),`Missing translation: ${text}`);
  }
});
test('every marked static label has a translation',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),i18n=workbenchTranslations();
  const labels=[...html.matchAll(/data-i18n(?:-placeholder|-title|-aria-label)?="([^"]+)"/g)].map(match=>match[1]);
  assert.ok(labels.length>30);
  for(const label of labels)assert.ok(Object.hasOwn(i18n.english,label),`Missing translation: ${label}`);
});
test('workbench workflow notices name unavailable companions in both languages',()=>{
  const StarportI18n = load();
  const context = { StarportI18n };
  runInNewContext(readFileSync(new URL('../public/workbench-translations.js',import.meta.url),'utf8'),context);
  const name = '深度审阅';
  for (const [language, expected] of [['zh', name + ' 已从伙伴列表移除'], ['en', 'Removed from the companion list: ' + name]]) {
    StarportI18n.setLanguage(language);
    assert.equal(context.StarportWorkbenchNotice(name + ' 已从伙伴列表移除'), expected);
  }
});
test('exam and collaboration UI labels have English translations',()=>{
  const i18n=workbenchTranslations();
  for(const file of ['workflow-exam.js','workflow-cards.js','workflow-process.js','collab-ui.js']){
    const labels=[...readFileSync(new URL('../public/'+file,import.meta.url),'utf8').matchAll(/tr\('([^']+)'/g)].map(match=>match[1]);
    for(const label of labels)assert.ok(Object.hasOwn(i18n.english,label),`Missing translation in ${file}: ${label}`);
  }
});
test('queue actions and statuses have English labels',()=>{
  const queue=readFileSync(new URL('../public/queue.js',import.meta.url),'utf8'),i18n=workbenchTranslations();
  const labels=[...queue.matchAll(/(?:button|t)\('([^']+)'/g)].map(match=>match[1]);
  labels.push('等待你继续','正在修改，保存前不会发送','正在发送…','当前任务完成后发送');
  i18n.setLanguage('en');for(const label of labels)assert.ok(!/\p{Script=Han}/u.test(i18n.t(label,{count:2})),`Untranslated queue label: ${label}`);
});

test('mobile connection dynamic labels have English translations',()=>{
  const source=readFileSync(new URL('../public/mobile-connect.js',import.meta.url),'utf8'),i18n=load();
  const messages=[...source.matchAll(/\bt\(([^),]+)(?:[),])/g)].flatMap(match=>
    [...match[1].matchAll(/'([^']+)'/g)].map(text=>text[1]));
  messages.push(...[...source.matchAll(/(?:const \w+Notice = |notice:|throw Error\()'([^']+)'/g)].map(match=>match[1]));
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  for (const [,dialog] of html.matchAll(/<dialog id="mobile-(?:connect|pair-warning)-dialog"([\s\S]*?)<\/dialog>/g)) {
    messages.push(...[...dialog.matchAll(/data-i18n(?:-[\w-]+)?="([^"]+)"/g)].map(match=>match[1]));
  }
  assert.ok(messages.includes('已复制配对码') && messages.includes('离线'));
  for(const message of messages)assert.ok(Object.hasOwn(i18n.english,message),message);
});

test('all mobile toolbar labels and states are translated',()=>{
  const i18n=load();
  const labels={
    '连接':'Connect',
    '切换电脑':'Switch computers',
    '更多对话操作':'More conversation actions',
    '音乐播放器':'Music player',
    '勿扰模式':'Do not disturb',
    '播放中':'Playing',
    '勿扰已开启':'On',
    '勿扰已关闭':'Off',
    '导出对话':'Export conversation',
    '对话设置':'Conversation settings',
    'LaTeX 编辑器':'LaTeX editor',
    '参与伙伴':'Participants',
    '调整席位':'Edit seats',
    '主对话':'Direct'
  };
  for(const language of ['en','zh']){
    i18n.setLanguage(language);
    for(const [label,english] of Object.entries(labels))assert.equal(i18n.t(label),language==='en'?english:label);
  }
});

test('cross-provider gear, roster, and global permissions copy is available in both languages', () => {
  const i18n = load();
  const labels = ['伙伴名册', '角色设置', '厂商（渠道）', '工作方式与权限', '导入伙伴包…', '导出全部伙伴包',
    '从伙伴名册添加伙伴…', '恢复跟随全局档位与权限', '此厂商没有单独的权限项。'];
  i18n.setLanguage('en');
  for (const label of labels) assert.notEqual(i18n.t(label), label);
  assert.equal(i18n.t('全局生效 · 归属 {provider}', { provider: 'Antigravity' }), 'Global · Antigravity');
  i18n.setLanguage('zh');
  for (const label of labels) assert.equal(i18n.t(label), label);
});


test('permission restrictions name their source in both languages', () => {
  const i18n = load();
  const sources = { 对话设置: 'Conversation settings', 队列目标: 'Queued target' };
  for (const language of ['zh', 'en']) {
    i18n.setLanguage(language);
    for (const [source, english] of Object.entries(sources)) {
      const setting = i18n.t('启用终端沙箱');
      assert.equal(i18n.t('{setting}（来源：{source}）', { setting, source: i18n.t(source) }),
        language === 'zh' ? '启用终端沙箱（来源：' + source + '）' : 'Enable terminal sandbox (source: ' + english + ')');
    }
  }
});

test('built-in living room dialogue has English translations', () => {
  const i18n = load();
  const han = /\p{Script=Han}/u;
  for (const name of ['bond-dialogue.js', 'bond-pack.js', 'intimacy-actions.js', 'light-chat-show.js']) {
    const path = new URL('../public/world/engine/' + name, import.meta.url);
    const file = readFileSync(path, 'utf8');
    const dialogue = name === 'bond-pack.js' ? file.slice(file.indexOf('const pushLines')) : file;
    const lines = new Set([...dialogue.matchAll(/'([^'\n]*[\p{Script=Han}][^'\n]*)'/gu)]
      .flatMap(([, pool]) => pool.split('|')).filter(line => han.test(line)));
    assert.ok(lines.size > 0, name);
    for (const line of lines) assert.ok(!han.test(i18n.t(line)), name + ' · ' + line);
  }
});

test('English notices localize nested reasons, seat lists and history locations without changing source text', () => {
  const i18n = load();
  const samples = [
    ['选中的文字太长，最多 231 个字符', /231 characters/],
    ['行动席 1-2（Ada）失败：选中的文字太长，最多 231 个字符', /Action Seat 1-2.*Ada.*231 characters/],
    ['协调员首轮点名未命中可派发的已分配行动席（无效或当前不可直接派工的目标：X）。当前可用行动席实例：行动席 1-1、行动席 2-1。', /Action Seat 1-1, Action Seat 2-1/],
    ['有 37 条较早的消息既未经整理也未附带，只保存在工作目录的 .starport/history 文件里。', /37.*\.starport\/history/],
    ['有 21 条较早的消息既未经整理也未附带，只保存在本地记录里。', /21.*local history/]
  ];
  for (const [source, expected] of samples) {
    const result = i18n.notice(source);
    assert.match(result, expected);
    assert.doesNotMatch(result, /\p{Script=Han}|\{\w+\}/u);
  }
  i18n.setLanguage('zh');
  for (const [source] of samples) assert.equal(i18n.notice(source), source);
});

test('citation check translates markup, accessible labels and notices, leaving document content intact',()=>{
  const html=readFileSync(new URL('../src/citation-check/ui/index.html',import.meta.url),'utf8');
  assert.match(html,/src="\/i18n\.js"/);
  const labels=Array.from(html.matchAll(/\bdata-i18n(?:-[\w-]+)?="([^"]+)"/g),match=>match[1]);
  assert.ok(labels.includes('核查进度')&&labels.includes('开始核查')&&labels.includes('搜索论断或文献'));
  const i18n=load();
  const filename='文献-01.tex';
  for(const label of labels)assert.doesNotMatch(i18n.t(label),/[\u3400-\u9fff]/,label);
  assert.equal(i18n.t('引用核查 · 星港'),'Citation Check · Starport');
  assert.ok(i18n.t('关联 LaTeX · {path}',{path:filename}).endsWith(filename));
  assert.doesNotMatch(i18n.notice('找不到 PDF 文件'),/[\u3400-\u9fff]/);
  assert.equal(i18n.notice(filename),filename);
  i18n.setLanguage('zh');
  for(const label of labels)assert.equal(i18n.t(label),label);
});

test('scheduled run notices use the scheduler’s timestamp and preserve project chat titles', () => {
  const i18n = workbenchTranslations();
  for (const time of [localTime(Date.now()), '2026-12-14 10:03']) {
    const title = '小艾、Li {count}';
    const busy = time+' 到点时同项目的对话「'+title+'」正在用同一份台账运行，本次跳过';
    const result = i18n.notice(busy);
    assert.ok(result.includes(time) && result.includes(title) && result.includes('same ledger'));
    assert.match(i18n.notice(time+' 到点时上次运行仍在进行，本次跳过'),/previous run/);
    assert.match(i18n.notice(time+' 错过的运行已按设置跳过'),/missed run/);
    assert.match(i18n.notice(time+' 未运行：请选择模型；「A」还没有内容'),/Select a model.*“A” has no content/);
    i18n.setLanguage('zh');
    assert.equal(i18n.notice(busy),busy);
    i18n.setLanguage('en');
  }
});

test('exam source, registry and activity notices preserve paths, names and diagnostics', () => {
  const i18n = load();
  const path = 'D:/报告/foo {name}.pdf';
  for (const label of ['试卷','知识库']) {
    for (const text of ['不存在','是一个链接，请给出它指向的实际位置','应是一个文件夹',
      '超过 10000 个文件，请只放考生需要的材料','超过 2.00 GB，请只放考生需要的材料']) {
      const english = i18n.notice(label+text+'：'+path);
      assert.ok(english.endsWith(path));
      assert.doesNotMatch(english.slice(0,-path.length),/\p{Script=Han}|\{\w+\}/u);
    }
    for (const text of ['请给出'+label+'的路径',label+'需要完整的绝对路径或项目相对路径','无主目录，请为'+label+'指定绝对路径'])
      assert.doesNotMatch(i18n.notice(text),/\p{Script=Han}/u);
  }
  assert.ok(i18n.notice('没有权限读取 '+path).includes(path));
  assert.equal(i18n.notice('步骤 7'),'Step 7');
  assert.equal(i18n.notice('第 3 轮'),'Turn 3');
  assert.equal(i18n.notice('来自 ACP 注册表 · v1.0。原文'),'From the ACP Registry · v1.0. 原文');
  assert.equal(i18n.notice('无法读取 ACP 注册表：E103 原文'),'Could not load the ACP Registry: E103 原文');
  assert.match(i18n.notice('协作 · 启动 · 工具正在更新，请稍后重试'),/^协作 · Startup · Tool is updating/);
  assert.equal(i18n.notice('「{name}」还没有内容'),'“{name}” has no content yet.');
});

test('English counts handle one, zero and many without rewriting interpolated text', () => {
  const i18n = load();
  assert.equal(i18n.t('已移动 {count} 个文件到「{name}」',{count:1,name:'2 files'}),'Moved 1 file to “2 files”');
  assert.equal(i18n.t('{count} 个附件',{count:0}),'0 attachments');
  assert.equal(i18n.t('{count} 个附件',{count:2}),'2 attachments');
  assert.equal(i18n.notice('已安全同步 1 处文件变更至主工作区。'),'Synced 1 file change to the main workspace.');
  i18n.setLanguage('zh');
  assert.equal(i18n.t('{count} 个附件',{count:1}),'1 个附件');
});
