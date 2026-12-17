'use strict';
(()=>{
  const $=selector=>document.querySelector(selector),node=(tag,attrs={},children=[])=>{const result=document.createElement(tag);for(const [key,value] of Object.entries(attrs)){if(key==='text')result.textContent=value;else if(key==='class')result.className=value;else if(key==='value')result.value=value;else if(key==='checked')result.checked=value;else result.setAttribute(key,String(value));}for(const child of children)if(child)result.append(child);return result;};
  let savedLang;try{savedLang=localStorage.getItem('starport-mobile-language-override')||localStorage.getItem('starport-language');}catch{}
  const isEn=savedLang?savedLang==='en':Boolean(navigator.language&&!/^zh\b/i.test(navigator.language));
  const EN={
    '星港群聊：用自己的模型，在绑定的电脑上调用 Agent。':'Starport Groups: invoke agents on your linked computer using your own models.',
    '星港群聊 · Starport':'Starport Groups',
    '星港':'Starport',
    '群聊与远程工作':'Group chat & remote work',
    '一起对话。':'Chat together.',
    '在你的电脑上执行。':'Run on your computer.',
    '选择服务器，再登录该服务器的账号。每个人使用自己的模型登录和额度。':'Choose a server and sign in. Everyone uses their own model logins and quotas.',
    '账号操作':'Account options',
    '登录':'Sign in',
    '创建账号':'Create account',
    '服务器地址':'Server URL',
    '显示名称':'Display name',
    '星港账号':'Starport username',
    '你的星港账号':'Your Starport username',
    '密码':'Password',
    '至少 12 个字符':'At least 12 characters',
    '登录星港':'Sign in to Starport',
    '登录星港账号':'Sign in with Starport account',
    '登录后，填写服务器地址和邀请码即可加入群聊。':'After signing in, enter a server URL and invite code to join a group.',
    '星港账号用于群聊和电脑绑定；模型账号在你自己的电脑上登录。':'Your Starport account is for groups and linked computers; model logins stay on your own computer.',
    '安装到手机':'Install on phone',
    '群聊列表':'Groups',
    '群聊':'Groups',
    '关闭群聊列表':'Close group list',
    '＋ 创建群聊':'+ New group',
    '加入':'Join',
    '正在使用的群聊':'Active groups',
    '已解散群聊':'Dissolved groups',
    '我的电脑':'My computers',
    '尚未绑定':'Not linked',
    '安装手机端':'Install mobile app',
    '苹果 · 安卓 · 鸿蒙浏览器':'iOS · Android · HarmonyOS browsers',
    '已连接':'Connected',
    '账号与服务器信息':'Account & server info',
    '打开群聊列表':'Open group list',
    '共享对话':'Shared conversation',
    '星港群聊':'Starport Groups',
    '另一个账号窗口':'Open another account',
    '群聊设置':'Group settings',
    '从一个群聊开始':'Start with a group',
    '邀请朋友一起对话。调用 Agent 时，使用你绑定电脑上的模型与额度。':'Invite friends to chat together. Agent runs use the models and quota on your linked computer.',
    '创建第一个群聊':'Create your first group',
    '群聊消息':'Group message',
    '查看更早的消息':'Load earlier messages',
    '模型':'Model',
    '模型标识':'Model ID',
    '原工具支持的模型标识':'Model ID supported by the native tool',
    '工作目录':'Working folder',
    '发送方式':'Send mode',
    '调用 Agent':'Invoke Agent',
    '绑定电脑':'Link computer',
    '消息内容':'Message',
    '发给群聊成员…':'Message the group…',
    '发送消息':'Send message',
    '消息对群聊成员可见。':'Visible to group members.',
    'Enter 发送 · Shift/Ctrl+Enter 换行':'Enter to send · Shift/Ctrl+Enter for newline',
    '关闭':'Close',
    '等待电脑':'Waiting for computer',
    '正在准备':'Preparing',
    '执行中':'Running',
    '已完成':'Done',
    '失败':'Failed',
    '已中断':'Interrupted',
    '已取消':'Canceled',
    '最近群聊暂未同步到账号中心，请重新从星港打开群聊后再试':'Recent group did not sync to Account Center. Reopen Groups from Starport and try again.',
    '最近群聊暂未同步到账号中心，联网后重新打开可重试':'Recent group did not sync to Account Center. Reopen once online to retry.',
    '服务暂时不可用，草稿已保留':'Service is temporarily unavailable. Your draft was kept.',
    '登录已失效，请重新登录':'Your session expired. Sign in again.',
    '请求失败':'Request failed',
    '星港群聊 · 登录':'Starport Groups · Sign in',
    '已加入群聊':'Joined group',
    '已连接 · 每 5 秒刷新':'Connected · Refreshes every 5s',
    '正在重连':'Reconnecting',
    '还没有正在使用的群聊。':'No active groups yet.',
    '账号已切换，请从星港重新打开此群聊窗口':'Account changed. Reopen this group window from Starport.',
    '已选工具暂不可用':'Selected tool unavailable',
    '请选择模型':'Select a model',
    '模型服务':'Model service',
    '自定义模型':'Custom model',
    '已选模型暂不可用':'Selected model unavailable',
    '告诉 Agent 要做什么…':'Tell the Agent what to do…',
    '先在电脑端连接星港账号，再选择你自己的电脑。':'Connect your Starport account on your computer first, then choose your computer.',
    '电脑尚未开放可用工具，请在电脑端检查登录和执行模式。':'No tools are available on this computer yet. Check logins and execution mode on your computer.',
    '在绑定电脑上执行':'Runs on your linked computer',
    '电脑离线，任务将等待上线':'Computer offline; task will wait until online',
    ' · 使用你的模型登录与额度 · 回复对群成员可见':' · Uses your model login & quota · Replies are visible to the group',
    '已提交，等待电脑处理':'Submitted. Waiting for your computer.',
    'Agent 请求批准':'Agent requests approval',
    '请回答':'Please answer',
    '补充或自行填写回答':'Add details or type your own answer',
    '回答':'Answer',
    '提交回答':'Submit answer',
    '请回答每个问题，或选择跳过':'Answer each question, or choose Skip.',
    '允许这一次':'Allow once',
    '跳过问题':'Skip questions',
    '拒绝':'Decline',
    '群聊信息':'Group info',
    '等待 Agent 回复…':'Waiting for Agent reply…',
    '取消等待':'Cancel queued run',
    '停止执行':'Stop',
    '群聊名称':'Group name',
    '例如：共同项目':'e.g., Shared project',
    '创建群聊':'New group',
    '创建':'Create',
    '群聊服务器地址':'Group server URL',
    '动态邀请码':'Invite code',
    '粘贴邀请码或完整邀请链接':'Paste an invite code or full invite link',
    '加入群聊':'Join group',
    '请填写 HTTPS 群聊服务器地址':'Enter an HTTPS group server URL.',
    '这个邀请码属于其他服务器，请打开另一个账号窗口并登录该服务器':'This invite belongs to another server. Open another account window and sign in to that server.',
    '输入群聊名称以确认解散':'Type the group name to confirm',
    '解散后，所有成员将停止收发消息和调用 Agent，正在执行的群聊任务也会停止。聊天记录和成员关系保留，你可以在「已解散群聊」中恢复。':'Dissolving stops all messages, Agent calls, and active runs. History and members are kept, and you can restore the group under Dissolved groups.',
    '确认解散群聊':'Dissolve group',
    '请输入完整的当前群聊名称':'Enter the full name of this group.',
    '群聊已解散，可从「已解散群聊」恢复':'Group dissolved. You can restore it under Dissolved groups.',
    '群聊设置分类':'Group settings sections',
    '基本设置':'General',
    '基本信息':'General',
    '成员':'Members',
    '邀请码':'Invite',
    '这个群聊已解散。聊天记录和成员关系仍保留，恢复后可以继续对话，旧邀请码不会重新生效。':'This group is dissolved. History and members are kept. Restoring resumes messaging, while previous invite codes remain invalid.',
    '说明这个群聊的用途（可选）':'Describe what this group is for (optional)',
    '群简介':'Description',
    '解散群聊':'Dissolve group',
    '保存群聊设置':'Save settings',
    '群聊设置已保存':'Group settings saved',
    '暂无群简介':'No description',
    '恢复群聊':'Restore group',
    '群聊已恢复；现有成员保留，旧邀请码已失效':'Group restored. Existing members are kept; old invite codes are invalid.',
    '群主':'Owner',
    '移除':'Remove',
    '当前邀请码':'Current invite code',
    '自动更新':'Rotate automatically',
    '永久不变':'Never expire',
    '更新间隔（小时）':'Rotation interval (hours)',
    '允许新成员通过邀请码加入':'Allow new members to join with this code',
    '邀请码永久有效，直到群主换码或关闭邀请':'This invite code stays valid until rotated or disabled by the owner.',
    '已关闭邀请；现有成员不受影响':'Invites are off. Existing members are unaffected.',
    '复制服务器地址':'Copy server URL',
    '服务器地址已复制':'Server URL copied',
    '请复制上方服务器地址':'Copy the server URL above',
    '复制邀请码':'Copy invite code',
    '邀请已关闭':'Invites are turned off',
    '邀请码已复制':'Invite code copied',
    '请分别复制服务器地址和邀请码':'Copy the server URL and invite code separately',
    '立即换码':'Rotate now',
    '已更换邀请码，旧码失效；已加入成员不受影响':'Invite code rotated. The old code is invalid; existing members are unaffected.',
    '邀请码更新方式':'Code rotation',
    '默认每 24 小时自动更新。修改间隔或切换永久模式会生成新码，旧码失效；已加入成员不受影响。':'Rotates every 24 hours by default. Changing the interval or switching to Never expire generates a new code and invalidates the old one; existing members are unaffected.',
    '保存邀请设置':'Save invite settings',
    '邀请设置已保存':'Invite settings saved',
    '退出群聊':'Leave group',
    '退出这个群聊？':'Leave this group?',
    '复制':'Copy',
    '请选择并复制地址':'Select and copy the URL',
    '请手动复制地址':'Copy the URL manually',
    '当前账号':'Current account',
    '当前连接的服务器':'Connected server',
    '登录此账号时填写的服务器地址。':'The server URL used to sign in to this account.',
    '退出当前窗口账号':'Sign out of this window',
    '退出账号':'Sign out',
    '刷新信息':'Refresh',
    '设置这台电脑的 Agent':'Configure local Agent',
    '先在电脑上的星港打开「群聊与手机」，登录这个账号并开放工作目录。电脑端保存模型登录，手机端选择执行电脑。':'Open Groups & mobile in Starport on your computer, sign in to this account, and share working folders. Model logins stay on your computer; choose which computer runs tasks from your phone.',
    '在线':'Online',
    '离线':'Offline',
    '尚未发布工具':'No tools published',
    '尚未开放目录':'No folders shared',
    '当前执行电脑':'Active computer',
    '绑定这台电脑':'Link this computer',
    '断开':'Disconnect',
    '这个账号还没有连接电脑。':'No computers are connected to this account yet.',
    '刷新电脑列表':'Refresh list',
    '请允许星港打开新窗口':'Allow Starport to open a new window.',
    '电脑名称':'Computer name',
    '每行一个完整工作目录':'One full folder path per line',
    '只读分析':'Read-only analysis',
    '允许执行与编辑（遵循工具权限）':'Allow editing & commands (follows tool permissions)',
    '断开此账号的本机 Agent':'Disconnect local Agent',
    '此账号的本机 Agent 已断开':'Local Agent disconnected for this account',
    '允许使用的工作目录':'Allowed working folders',
    '执行权限':'Execution permissions',
    '允许同一账号从手机查看和操作上述目录内的桌面对话（沿用对话权限）':'Allow mobile access to desktop conversations in these folders for the same account (keeps conversation permissions)',
    '保存并连接':'Save & connect',
    '此账号的本机 Agent 已连接':'Local Agent connected for this account',
    '在 Safari 打开当前网址，选择分享 → 添加到主屏幕，并启用「作为 Web App 打开」。':'Open this URL in Safari, tap Share → Add to Home Screen, and enable Open as Web App.',
    '在浏览器菜单中选择「安装应用」或「添加至桌面」。安卓和鸿蒙的菜单名称取决于当前浏览器；未提供安装入口时，可继续在浏览器使用。':'Choose Install app or Add to Home Screen in your browser menu. Menu labels vary on Android and HarmonyOS; if unavailable, you can keep using the browser.',
    '手机上安装需要群聊服务使用 HTTPS。离线时保留界面与草稿，消息和 Agent 任务需要联网。':'Installing on a phone requires an HTTPS group server. The app shell and drafts stay available offline; messages and Agent runs require a connection.',
    '创建星港账号':'Create Starport account',
    '请填写 HTTPS 服务器地址；本机可使用 HTTP':'Enter an HTTPS server URL (HTTP is allowed for localhost).',
    '群聊已解散，请群主恢复后再发送':'This group is dissolved. Ask the owner to restore it before sending.',
    '网络已恢复':'Back online',
    '离线 · 草稿保留':'Offline · Draft saved',
    '当前离线，草稿保留；联网后可继续发送':'You’re offline. Drafts are saved; reconnect to send.',
    '暂时无法连接群聊服务，联网后再登录':'Could not connect to the group server. Reconnect to sign in.',
    '账号使用 3–64 位字母、数字、点、下划线或短横线':'Username must be 3–64 letters, digits, dots, underscores, or hyphens.',
    '密码需要 12–256 个字符':'Password must be 12–256 characters.',
    '这个账号已被使用':'This username is already taken.',
    '账号或密码错误':'Incorrect username or password.',
    '操作过于频繁，请稍后再试':'Too many requests. Try again later.',
    '此服务已关闭新账号注册':'New account registration is closed on this server.',
    '请在星港账号中心登录；群聊服务器不接收账号密码':'Sign in through Starport Account Center; group servers do not accept passwords.',
    '请求已失效，请刷新后重试':'Session expired. Refresh and try again.',
    '你不在这个群聊中':'You are not a member of this group.',
    '群聊已解散，请群主恢复后再操作':'This group is dissolved. Ask the owner to restore it first.',
    '只有群主可以管理群聊':'Only the group owner can manage this group.',
    '最多加入 100 个群聊':'You can join up to 100 groups.',
    '群简介最多 2000 个字符':'Description can be up to 2,000 characters.',
    '请输入当前群聊名称以确认解散':'Enter the current group name to confirm.',
    '更新间隔需为 1–8760 小时，或选择永久':'Rotation interval must be 1–8,760 hours, or choose Never expire.',
    '邀请已失效或已撤销':'This invite has expired or been revoked.',
    '群聊已满':'This group is full.',
    '登录验证已失效，请重新登录':'Sign-in verification expired. Sign in again.',
    '打开窗口的凭证已失效，请从星港重新打开':'Window session expired. Reopen Groups from Starport.',
    '群聊窗口已失效，请从星港重新打开':'Group window expired. Reopen it from Starport.',
    '请先登录这个服务器账号':'Sign in to this server account first.',
    '请登录这个窗口的服务器账号':'Sign in to a server account in this window.',
    '请先绑定你自己的电脑':'Link your computer first.',
    '所选电脑未开放这个工作目录或工具':'The selected computer has not shared this folder or tool.',
    '已有 10 个等待或运行中的调用，请稍后再发':'Up to 10 queued or running tasks are allowed at once. Try again shortly.',
    '只有调用者可以控制这个任务':'Only the person who started this run can control it.',
    '任务已经结束':'This task has already finished.',
    '审批请求已经失效':'This approval request has expired.',
    '账号中心暂时不可用':'Account Center is temporarily unavailable.',
    '服务暂时不可用，请稍后重试':'Service is temporarily unavailable. Try again shortly.',
    '群聊服务地址无效':'Invalid group server URL.',
    '服务地址应为不含路径和密码的 HTTP(S) 地址':'Enter a plain HTTP(S) server URL with no path or password.',
    '远程群聊服务必须使用 HTTPS':'Remote group servers require HTTPS.',
    '请求内容过长':'Request payload is too large.',
    '请求格式无效':'Invalid request format.',
    '服务地址不匹配':'Server address does not match.',
    '请求来源无效':'Invalid request origin.',
    '登录请求需要同源来源':'Sign-in requests must be same-origin.',
    '窗口请求需要同源来源':'Window requests must be same-origin.',
    '操作需要同源来源':'This action requires a same-origin request.',
    '账号服务器响应过大':'Account server response is too large.',
    '账号登录失败':'Account sign-in failed.',
    '账号服务器连接超时':'Timed out connecting to the account server.',
    '标识无效':'Invalid ID.',
    '账号无效':'Invalid username.',
    '显示名称无效':'Invalid display name.',
    '群聊名称无效':'Invalid group name.',
    '邀请无效':'Invalid invite.',
    '消息无效':'Invalid message.',
    '电脑名称无效':'Invalid computer name.',
    '群聊设置无效':'Invalid group settings.',
    '邀请设置无效':'Invalid invite settings.',
    '群聊已解散':'Group dissolved.',
    '群聊已解散，任务已停止；已有回复保留。':'Group dissolved. The run stopped, and existing replies were kept.',
    '此服务的旧账号尚未迁移到账号中心，请联系管理员':'Legacy accounts on this server have not been migrated to Account Center. Contact the administrator.',
    '只有群主可以移除成员':'Only the group owner can remove members.',
    '群主不能退出或移除自己':'The group owner cannot leave or remove themselves.',
    '调用者已退出或被移出群聊。':'The caller left or was removed from the group.',
    '消息标识已用于其他请求':'This message ID was already used for another request.',
    '最多连接 20 台电脑':'You can connect up to 20 computers.',
    '电脑连接已失效，请重新登录连接':'Computer connection expired. Sign in and reconnect.',
    '这台电脑不属于当前账号':'This computer does not belong to the current account.',
    '电脑已断开绑定，任务没有自动重复执行。':'Computer unlinked. The run was not automatically retried.',
    '电脑连接中断，已有回复已保留。为避免重复执行，请确认后重新发起。':'Connection to the computer was lost. Existing replies were kept. Check before running again to avoid duplicates.',
    '未知模型供应商':'Unknown model provider.',
    '手机只能选择模型与思考强度，权限由电脑设置':'Mobile can only select the model and reasoning effort; permissions are set on the computer.',
    '调用不存在':'This run no longer exists.',
    '任务操作无效':'Invalid task action.',
    '审批选项无效':'Invalid approval option.',
    '问题回答无效':'Invalid answer.',
    '操作标识已被使用':'This action ID was already used.',
    '电脑执行服务已重启，未自动重复执行旧任务。':'The computer restarted. The previous run was not automatically retried.',
    '群聊窗口凭证无效':'Invalid group window credentials.',
    '这个接口不能从群聊窗口访问':'This endpoint cannot be accessed from a group window.',
    '请选择已存在的完整工作目录':'Enter an existing full folder path.',
    '远程模型选项无效':'Invalid remote model options.',
    '任务尚未启动':'The run has not started yet.',
    '共享回复超过 200 万字符，本机执行记录保留了完整结果。':'The shared reply exceeded 2 million characters. The full result is kept in local logs on your computer.',
    '共享回复超过传输上限，本机执行记录保留了完整结果。':'The shared reply exceeded the transfer limit. The full result is kept in local logs on your computer.',
    '调用者与这台电脑登录的星港账号不一致':'The caller does not match the Starport account signed in on this computer.',
    '工作目录尚未由电脑主人开放':'This folder has not been shared by the computer owner.',
    '已开放的工作目录已移动或改变，请在电脑上重新连接':'The shared folder moved or changed. Reconnect from your computer.',
    '执行权限无效':'Invalid execution permission.',
    '至少选择一个工作目录，最多 20 个':'Select between 1 and 20 working folders.',
    '请等待当前群聊任务结束后再调整电脑连接':'Wait for the current group run to finish before changing computer settings.',
    '正在连接，请稍后再试':'Connecting. Try again shortly.',
    '这不是星港群聊服务':'This is not a Starport group server.',
    '群聊服务未返回有效登录会话':'The group server did not return a valid session.',
    '请先登录群聊服务器':'Sign in to the group server first.',
    '群聊服务返回了无法识别的内容':'The group server returned an unrecognized response.',
    '群聊服务请求失败':'Group server request failed.'
  };
  const tr=zh=>isEn&&Object.hasOwn(EN,zh)?EN[zh]:zh;
  if(isEn&&document.documentElement){
    document.documentElement.lang='en';document.title=tr(document.title);
    const metaDesc=document.querySelector('meta[name=description]');if(metaDesc)metaDesc.content=tr(metaDesc.content);
    const manifest=document.querySelector('link[rel="manifest"]');
    if(manifest)manifest.href='/manifest.en.webmanifest';
    if(document.head){let titleMeta=document.querySelector('meta[name="apple-mobile-web-app-title"]');if(!titleMeta){titleMeta=node('meta',{name:'apple-mobile-web-app-title'});document.head.append(titleMeta);}titleMeta.content='Starport';}
    const walk=root=>{for(const child of root.childNodes){if(child.nodeType===3){const trimmed=child.nodeValue.trim();if(trimmed&&Object.hasOwn(EN,trimmed))child.nodeValue=child.nodeValue.replace(trimmed,EN[trimmed]);}else if(child.nodeType===1)walk(child);}};
    if(document.body)walk(document.body);
    const subtitle=$('.auth-brand span');
    if(subtitle?.textContent.trim().toUpperCase()===$('.auth-brand strong')?.textContent.trim().toUpperCase())subtitle?.remove();
    if(document.querySelectorAll)for(const el of document.querySelectorAll('[aria-label],[title],[placeholder]')){for(const attr of ['aria-label','title','placeholder']){const val=el.getAttribute(attr);if(val&&Object.hasOwn(EN,val))el.setAttribute(attr,EN[val]);}}
    const threadEl=$('#thread');if(threadEl&&threadEl.getAttribute('aria-label')==='Group message')threadEl.setAttribute('aria-label','Group messages');
  }
  const windowMeta=document.querySelector('meta[name=starport-group-window]');
  const desktop=windowMeta?JSON.parse(atob(windowMeta.content)):null;
  if(!desktop&&new URLSearchParams(location.search).get('remote')==='1')sessionStorage.setItem('starport-return-remote','1');
  const state={server:location.origin,profileId:null,user:null,csrf:'',rooms:[],devices:[],binding:null,current:null,messages:[],jobs:new Map(),mode:'message',sending:false,view:0,eventsTransport:'sse'};
  const names={codex:'ChatGPT / Codex',claude:'Claude Code',antigravity:'Antigravity',deepseek:'DeepSeek Harness',qoder:'Qoder CLI',qodercn:'Qoder CLI CN',opencode:'OpenCode',copilot:'GitHub Copilot CLI'},statuses={queued:tr('等待电脑'),claimed:tr('正在准备'),running:tr('执行中'),complete:tr('已完成'),error:tr('失败'),interrupted:tr('已中断'),canceled:tr('已取消')},finished=status=>['complete','error','interrupted','canceled'].includes(status);
  let accountEpoch=0;
  const changedAccount=()=>Object.assign(Error(''),{accountChanged:true});
  let accountCenter=null,authMode='login',events=null,refreshing=null,needsRefresh=false,toastTimer,refreshTimer,installPrompt=null,dialogType='',dialogAction=null,lastRender='',lastSidebar='',hasOlder=false;
  const questionDrafts=new Map(),pendingActions=new Set();
  let nextSelection=null,savingSelection=false,pendingRoomId=new URLSearchParams(location.hash.slice(1)).get('room');
  function recordSelection(roomId){if((!accountCenter&&!desktop)||!state.user)return;nextSelection={roomId,userId:state.user.id,epoch:accountEpoch};if(savingSelection)return;savingSelection=true;(async()=>{try{while(nextSelection){const selection=nextSelection;nextSelection=null;if(selection.userId!==state.user?.id||selection.epoch!==accountEpoch)continue;try{const result=await api('/rooms/'+selection.roomId+'/select','POST',{});if(selection.epoch===accountEpoch&&!result.synced)toast(tr('最近群聊暂未同步到账号中心，请重新从星港打开群聊后再试'));}catch{if(selection.epoch===accountEpoch)toast(tr('最近群聊暂未同步到账号中心，联网后重新打开可重试'));}}}finally{savingSelection=false;}})();}
  const uuid=()=>{if(globalThis.crypto.randomUUID)return crypto.randomUUID();const bytes=crypto.getRandomValues(new Uint8Array(16));return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');};
  let invite=new URL(location.href).searchParams.get('invite');if(invite){sessionStorage.setItem('starport-pending-invite:'+location.pathname,invite);history.replaceState({},'',location.pathname);}else invite=sessionStorage.getItem('starport-pending-invite:'+location.pathname);
  function toast(text){if(!text)return;$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,6000);}
  async function api(path,method='GET',body){const epoch=accountEpoch,identity=state.profileId||state.user?.id;const response=await fetch((desktop?.base||'/api')+path,{method,credentials:'same-origin',headers:{...desktop?{'X-Starport-Group-Window':desktop.key}:{},...state.csrf?{'X-Starport-CSRF':state.csrf}:{},...body!==undefined?{'Content-Type':'application/json'}:{}},body:body===undefined?undefined:JSON.stringify(body)});if(epoch!==accountEpoch)throw changedAccount();let data;try{data=await response.json();}catch{if(epoch!==accountEpoch)throw changedAccount();throw Error(tr('服务暂时不可用，草稿已保留'));}if(epoch!==accountEpoch)throw changedAccount();if(!response.ok){if(response.status===401&&state.user&&(state.profileId||state.user.id)===identity){signedOut();toast(tr('登录已失效，请重新登录'));}throw Object.assign(Error(tr(data.error||'请求失败')),{status:response.status});}return data;}
  function draftKey(){return state.user&&state.current?'starport-draft:'+state.server+':'+state.user.id+':'+state.current.id:null;}
  function readDraft(){try{return JSON.parse(localStorage.getItem(draftKey())||'{}');}catch{return {};}}
  function saveDraft(reset=false){const key=draftKey();if(!key)return;const old=readDraft();localStorage.setItem(key,JSON.stringify({text:$('#prompt').value,clientId:reset||old.text!==$('#prompt').value?uuid():old.clientId||uuid(),mode:state.mode,provider:$('#provider').value,model:$('#model').value,customModel:$('#custom-model').value,service:$('#custom-service').value,workspaceId:$('#workspace').value}));}
  const bound=()=>state.devices.find(d=>d.id===state.binding?.deviceId);
  function sidebar(open){const mobile=matchMedia('(max-width:760px)').matches,panel=$('#sidebar');if(mobile&&!open&&panel.contains(document.activeElement))$('#open-sidebar').focus();panel.classList.toggle('open',open);panel.inert=mobile&&!open;panel.setAttribute('aria-hidden',String(mobile&&!open));$('#sidebar-shade').hidden=!open;if(mobile&&open)$('#close-sidebar').focus();}
  function clearAccountView(){
    $('#app').hidden=true;saveDraft();++accountEpoch;++state.view;events?.close();events=null;clearTimeout(refreshTimer);refreshing=null;needsRefresh=false;nextSelection=null;pendingRoomId=null;
    Object.assign(state,{user:null,profileId:null,csrf:'',current:null,messages:[],rooms:[],devices:[],binding:null,mode:'message',sending:false});state.jobs.clear();questionDrafts.clear();pendingActions.clear();hasOlder=false;lastRender='';lastSidebar='';dialogAction=null;dialogType='';
    if($('#dialog').open)$('#dialog').close();$('#dialog-body').replaceChildren();$('#dialog-footer').replaceChildren();$('#dialog-title').textContent='';$('#messages').replaceChildren();$('#prompt').value='';$('#custom-model').value='';$('#custom-service').value='';$('#account-name').textContent='';$('#account-server').textContent='';$('#account-avatar').textContent='';$('#connection-state').textContent='';$('#dissolved-rooms').open=false;clearTimeout(toastTimer);$('#toast').hidden=true;
    renderSidebar();renderMessages();
  }
  function signedOut(){clearAccountView();document.title=tr('星港群聊 · 登录');$('#auth').hidden=false;authSwitch('login');}
  async function signedIn(auth){if(!desktop&&sessionStorage.getItem('starport-return-remote')){sessionStorage.removeItem('starport-return-remote');location.replace('/remote/');return false;}const initialRoom=accountEpoch===0?pendingRoomId:null;clearAccountView();const epoch=accountEpoch;state.server=auth.server||location.origin;state.profileId=auth.profileId||null;pendingRoomId=auth.roomId||initialRoom;state.user=auth.user;state.csrf=auth.csrf;state.eventsTransport=auth.eventsTransport||'sse';$('#auth-password').value='';$('#auth').hidden=true;$('#app').hidden=false;$('#account-name').textContent=isEn?auth.user.name+' ('+auth.user.username+')':auth.user.name+'（'+auth.user.username+'）';$('#account-server').textContent=state.server;document.title=(isEn?'Starport Groups · ':'星港群聊 · ')+auth.user.username+' · '+new URL(state.server).host;$('#account-avatar').textContent=auth.user.name.slice(0,1).toUpperCase();await refresh();if(epoch!==accountEpoch||!state.user)return false;
    if(invite){try{const room=await acceptInvite(invite);await refresh();if(epoch!==accountEpoch)return false;await selectRoom(room.id);if(epoch===accountEpoch)toast(tr('已加入群聊'));}catch(error){if(epoch!==accountEpoch||error.accountChanged)return false;if(error.status===404){invite=null;sessionStorage.removeItem('starport-pending-invite:'+location.pathname);}toast(error.message);}}
    if(epoch!==accountEpoch||!state.user)return false;events?.close();events=null;
    if(state.eventsTransport==='poll'){$('#connection-state').textContent=tr('已连接 · 每 5 秒刷新');return true;}
    events=new EventSource('/api/events');events.onopen=()=>{if(epoch!==accountEpoch)return;$('#connection-state').textContent=tr('已连接');scheduleRefresh();};events.onerror=()=>{if(epoch!==accountEpoch)return;$('#connection-state').textContent=tr('正在重连');};events.addEventListener('change',()=>{if(epoch===accountEpoch)scheduleRefresh();});return true;
  }
  function scheduleRefresh(){needsRefresh=true;clearTimeout(refreshTimer);if(!document.hidden)refreshTimer=setTimeout(()=>refresh().catch(error=>toast(error.message)),250);}
  function renderSidebar(){const signature=JSON.stringify([state.user?.id,state.current?.id,state.rooms.map(({id,name,role,dissolved})=>({id,name,role,dissolved}))]),container=$('#rooms'),dissolved=$('#dissolved-room-list');if(signature!==lastSidebar){lastSidebar=signature;container.replaceChildren();dissolved.replaceChildren();for(const room of state.rooms){const selected=state.current?.id===room.id,button=node('button',{class:'room-link'+(selected?' active':''),'aria-current':selected?'page':'false'},[node('span',{text:'#','aria-hidden':'true'}),node('span',{text:room.name})]);button.onclick=()=>selectRoom(room.id).catch(error=>toast(error.message));const row=node('div',{class:'room-list-item'},[button]);if(room.role==='owner'){const manage=node('button',{class:'room-manage',text:'⋯','aria-label':(isEn?'Settings for ':'设置群聊 ')+room.name,title:tr('群聊设置')});manage.onclick=()=>roomInfo(room.id).catch(error=>toast(error.message));row.append(manage);}(room.dissolved?dissolved:container).append(row);if(selected&&room.dissolved)$('#dissolved-rooms').open=true;}const count=state.rooms.filter(r=>r.dissolved).length;$('#dissolved-rooms').hidden=!count;$('#dissolved-room-count').textContent=tr('已解散群聊')+' · '+count;if(!state.rooms.some(r=>!r.dissolved))container.append(node('p',{class:'muted',text:tr('还没有正在使用的群聊。')}));}const device=bound();$('#binding-summary').textContent=device?device.name+(device.online?' · '+tr('在线'):' · '+tr('离线')):tr('尚未绑定');renderComposer();}
  async function refresh(){if(!state.user)return;if(refreshing){needsRefresh=true;return refreshing;}const epoch=accountEpoch,userId=state.user.id,identity=state.profileId||state.server;
    refreshing=(async()=>{try{needsRefresh=false;const result=await api('/state');if(epoch!==accountEpoch||state.user?.id!==userId||(state.profileId||state.server)!==identity)return;if(result.user.id!==userId){signedOut();toast(tr('账号已切换，请从星港重新打开此群聊窗口'));return;}if(result.csrf)state.csrf=result.csrf;if(state.eventsTransport==='poll')$('#connection-state').textContent=tr('已连接 · 每 5 秒刷新');Object.assign(state,{rooms:result.rooms,devices:result.devices,binding:result.binding});renderSidebar();
      if(state.current&&!state.rooms.some(room=>room.id===state.current.id)){state.current=null;state.messages=[];state.jobs.clear();lastRender='';renderMessages();}
      if(!state.current&&state.rooms.length){const saved=pendingRoomId||localStorage.getItem('starport-room:'+state.server+':'+state.user.id);pendingRoomId=null;await selectRoom(state.rooms.some(x=>x.id===saved)?saved:state.rooms[0].id);return;}
      if(!state.current){renderMessages();return;}
      if(state.current){const roomId=state.current.id,view=state.view,last=state.messages[state.messages.length-1]?.seq||0;const [room,updates]=await Promise.all([api('/rooms/'+roomId),api('/rooms/'+roomId+'/messages?after='+last)]);if(state.current?.id!==roomId||state.view!==view)return;state.current=room;for(const message of updates.messages)mergeMessage(message);await refreshJobs(roomId,view);renderMessages();}
    }catch(error){if(epoch!==accountEpoch||error.accountChanged)return;if(state.user&&state.eventsTransport==='poll')$('#connection-state').textContent=tr('正在重连');throw error;}finally{if(epoch===accountEpoch){refreshing=null;if(needsRefresh&&state.user&&!document.hidden)refreshTimer=setTimeout(()=>refresh().catch(()=>{}),250);}}})();return refreshing;
  }
  function mergeMessage(message){const index=state.messages.findIndex(m=>m.id===message.id);if(index>=0)state.messages[index]=message;else state.messages.push(message);state.messages.sort((a,b)=>a.seq-b.seq);}
  async function refreshJobs(roomId,view){const candidates=state.messages.filter(m=>m.jobId&&m.kind==='agent'&&(!finished(m.status)||!state.jobs.has(m.jobId)));const results=await Promise.all(candidates.map(async message=>{try{return await api('/jobs/'+message.jobId);}catch(error){if(error.status===403)return null;throw error;}}));if(state.current?.id!==roomId||state.view!==view)return;for(const job of results)if(job){state.jobs.set(job.id,job);mergeMessage(job.message);}}
  async function selectRoom(roomId){if(state.current?.id===roomId){sidebar(false);recordSelection(roomId);return;}saveDraft();const view=++state.view;state.current={...state.rooms.find(r=>r.id===roomId),id:roomId};state.messages=[];state.jobs.clear();lastRender='';$('#prompt').value='';renderSidebar();renderMessages();sidebar(false);localStorage.setItem('starport-room:'+state.server+':'+state.user.id,roomId);
    const [room,result]=await Promise.all([api('/rooms/'+roomId),api('/rooms/'+roomId+'/messages')]);if(state.view!==view)return;state.current=room;state.messages=result.messages;hasOlder=!!result.hasOlder;const draft=readDraft();$('#prompt').value=draft.text||'';state.mode=draft.mode==='agent'?'agent':'message';await refreshJobs(roomId,view);if(state.view!==view)return;recordSelection(roomId);$('#custom-model').value=draft.customModel||'';$('#custom-service').value=draft.service||'';renderComposer(true,draft);renderMessages();$('#thread').scrollTop=$('#thread').scrollHeight;
  }
  function renderComposer(reset=false,draft){const device=bound(),providerSelect=$('#provider'),modelSelect=$('#model');
    const previousProvider=draft?.provider??providerSelect.value,previousModel=draft?.model??(reset?'':modelSelect.value),previousWorkspace=draft?.workspaceId??$('#workspace').value;
    $('#mode-message').setAttribute('aria-pressed',String(state.mode==='message'));$('#mode-agent').setAttribute('aria-pressed',String(state.mode==='agent'));$('#invocation-options').hidden=state.mode!=='agent';$('#binding-chip').textContent=device?device.name+(device.online?' · '+tr('在线'):' · '+tr('离线')):tr('绑定电脑');
    const providers=device?.providers?.filter(p=>p.available)||[];providerSelect.replaceChildren(...providers.map(p=>node('option',{value:p.id,text:p.name})));
    if(state.user&&previousProvider){
      if(!providers.some(p=>p.id===previousProvider))providerSelect.prepend(node('option',{value:previousProvider,text:tr('已选工具暂不可用'),disabled:''}));
      providerSelect.value=previousProvider;
    }
    const provider=providers.find(p=>p.id===providerSelect.value);
    modelSelect.replaceChildren(node('option',{value:'',text:tr('请选择模型'),disabled:'',selected:''}),...(provider?.models||[]).map(m=>node('option',{value:JSON.stringify({model:m.id,...m.provider?{provider:m.provider}:{}}),text:m.provider?m.name+' · '+m.provider:m.name})),node('option',{value:'custom',text:tr('自定义模型')}));
    const modelUnavailable=Boolean(state.user&&previousModel&&![...modelSelect.options].some(x=>x.value===previousModel));
    if(modelUnavailable)modelSelect.prepend(node('option',{value:previousModel,text:tr('已选模型暂不可用'),disabled:''}));
    if(state.user&&previousModel)modelSelect.value=previousModel;
    $('#custom-service-label').hidden=provider?.id!=='deepseek'||modelSelect.value!=='custom';
    $('#custom-model-label').hidden=modelSelect.value!=='custom';
    $('#workspace').replaceChildren(...(device?.workspaces||[]).map(w=>node('option',{value:w.id,text:w.name})));if(device?.workspaces?.some(w=>w.id===previousWorkspace))$('#workspace').value=previousWorkspace;
    $('#send').disabled=state.sending||!state.current||state.current.dissolved||state.mode==='agent'&&(!device||!provider||!modelSelect.value||modelUnavailable||!$('#workspace').value);for(const element of [providerSelect,modelSelect,$('#workspace'),$('#custom-model'),$('#custom-service')])element.disabled=state.sending;
    $('#prompt').placeholder=tr(state.mode==='agent'?'告诉 Agent 要做什么…':'发给群聊成员…');$('#send-context').textContent=state.mode==='message'?tr('消息对群聊成员可见。'):!device?tr('先在电脑端连接星港账号，再选择你自己的电脑。'):!provider?tr('电脑尚未开放可用工具，请在电脑端检查登录和执行模式。'):tr(device.online?'在绑定电脑上执行':'电脑离线，任务将等待上线')+tr(' · 使用你的模型登录与额度 · 回复对群成员可见');
  }
  function formatted(content){const result=node('div',{class:'message-content'});if(globalThis.marked&&globalThis.DOMPurify){try{result.append(DOMPurify.sanitize(marked.parse(content),{RETURN_DOM_FRAGMENT:true,FORBID_TAGS:['img','svg','iframe','audio','video','form','input','button','style']}));for(const anchor of result.querySelectorAll('a')){if(!/^https?:/i.test(anchor.href))anchor.replaceWith(document.createTextNode(anchor.textContent));else{anchor.target='_blank';anchor.rel='noopener noreferrer';}}return result;}catch{}}result.classList.add('plain');result.textContent=content;return result;}
  async function action(job,payload){const key=job.id+':'+(payload.requestId||'stop');if(pendingActions.has(key))return;pendingActions.add(key);try{await api('/jobs/'+job.id+'/actions','POST',{...payload,clientId:uuid()});toast(tr('已提交，等待电脑处理'));await refresh();}catch(error){toast(error.message);}finally{pendingActions.delete(key);}}
  function approvalView(job,request){const box=node('section',{class:'approval'});box.append(node('strong',{text:request.title||request.params?.toolName||tr('Agent 请求批准')}));const questions=request.kind==='question'?request.params?.questions||[]:[];
    if(questions.length){const key=job.id+':'+request.id,draft=questionDrafts.get(key)||{};for(const [index,q] of questions.entries()){const field=q.id||q.header||String(index),saved=draft[field]||{selected:[],free:''};box.append(node('p',{text:q.question||q.header||tr('请回答')}));const update=()=>{draft[field]=saved;questionDrafts.set(key,draft);};
      for(const option of q.options||[]){const label=typeof option==='string'?option:option.label,input=node('input',{type:q.multiSelect?'checkbox':'radio',name:key+':'+field,value:label,checked:saved.selected.includes(label)}),wrap=node('label',{},[input,node('span',{text:label})]);input.onchange=()=>{saved.selected=q.multiSelect?[...box.querySelectorAll('input')].filter(x=>x.name===input.name&&x.checked).map(x=>x.value):[label];update();};box.append(wrap);}
      const free=node('textarea',{rows:'2',placeholder:tr('补充或自行填写回答'),value:saved.free,'aria-label':q.question||tr('回答')});free.oninput=()=>{saved.free=free.value;update();};box.append(free);
    }const submit=node('button',{type:'button',class:'primary',text:tr('提交回答')});submit.onclick=()=>{const answers={};for(const [index,q] of questions.entries()){const field=q.id||q.header||String(index),value=draft[field]||{selected:[],free:''};answers[field]=[...value.selected,...value.free.trim()?[value.free.trim()]:[]];if(!answers[field].length){toast(tr('请回答每个问题，或选择跳过'));return;}}action(job,{action:'approval',requestId:String(request.id),decision:'accept',answers});};box.append(submit);
    }else box.append(node('pre',{text:JSON.stringify(request.params||{},null,2)}));
    const actions=node('div',{class:'actions'});if(!questions.length){const allow=node('button',{type:'button',class:'primary',text:tr('允许这一次')});allow.onclick=()=>action(job,{action:'approval',requestId:String(request.id),decision:'accept'});actions.append(allow);}const deny=node('button',{type:'button',class:'quiet',text:tr(questions.length?'跳过问题':'拒绝')});deny.onclick=()=>action(job,{action:'approval',requestId:String(request.id),decision:questions.length?'skip':'decline'});actions.append(deny);box.append(actions);return box;
  }
  function renderMessages(){const current=state.current;$('#empty').hidden=!!current;$('#thread').hidden=!current;$('#composer-region').hidden=!current||!!current.dissolved;$('#room-info').hidden=!current;$('#room-info').textContent=tr(current?.role==='owner'?'群聊设置':'群聊信息');$('#room-title').textContent=current?.name||tr('星港群聊');const notice=$('#room-notice');notice.hidden=!current||!current.dissolved&&!current.description;notice.textContent=current?[(current.dissolved?(isEn?(current.role==='owner'?'This group has been dissolved. Messages are preserved and you can restore it in Group settings.':'This group has been dissolved. Messages are preserved until the owner restores it.'):'群聊已解散，记录仍保留。'+(current.role==='owner'?'可在群聊设置中恢复。':'等待群主恢复后继续对话。')):''),current.description||''].filter(Boolean).join('\n'):'';if(!current){$('#messages').replaceChildren();$('#older').hidden=true;return;}$('#older').hidden=!hasOlder;
    const signature=JSON.stringify([current.id,state.messages,[...state.jobs.values()]]);if(signature===lastRender)return;lastRender=signature;const thread=$('#thread'),nearBottom=thread.scrollHeight-thread.scrollTop-thread.clientHeight<160,oldScroll=thread.scrollTop,container=$('#messages');container.replaceChildren();
    for(const message of state.messages){const isAgent=message.kind==='agent',job=state.jobs.get(message.jobId),heading=node('header',{class:'message-heading'},[node('span',{class:'avatar',text:isAgent?'✦':message.author.slice(0,1).toUpperCase()}),node('strong',{text:isAgent?names[message.provider]||'Agent':message.author}),node('time',{text:new Date(message.created).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})})]);
      if(isAgent)heading.append(node('span',{class:'agent-caption',text:isEn?'Invoked by '+message.author:message.author+' 调用'}),node('span',{class:'status '+message.status,text:statuses[message.status]||message.status}));const row=node('article',{class:'message','data-message-id':message.id},[heading,isAgent?formatted(message.content||(!finished(message.status)?tr('等待 Agent 回复…'):'')):node('div',{class:'message-content plain',text:message.content})]);
      if(isAgent&&job?.progress?.length){const disclosure=node('details',{class:'progress'},[node('summary',{text:isEn?'Activity · '+job.progress.length+(job.progress.length===1?' step':' steps'):'执行过程 · '+job.progress.length+' 个步骤'}),node('ol',{},job.progress.map(item=>node('li',{},[node('span',{text:item.name}),node('span',{text:statuses[item.status]||item.status})])))]);row.append(disclosure);}
      if(isAgent&&job?.error)row.append(node('div',{class:'message-error',text:tr(job.error)}));
      if(isAgent&&message.userId===state.user.id)for(const notice of job?.notices||[])row.append(node('p',{class:'muted',text:tr(notice)}));
      if(isAgent&&message.userId===state.user.id&&job){for(const request of job.approvals||[])row.append(approvalView(job,request));if(!finished(job.status)){const stop=node('button',{type:'button',class:'quiet',text:tr(job.status==='queued'?'取消等待':'停止执行')});stop.onclick=()=>action(job,{action:'stop'});row.append(node('div',{class:'job-controls'},[stop]));}const failedAction=[...(job.actions||[])].reverse().find(x=>x.status==='error');if(failedAction)row.append(node('div',{class:'message-error',text:tr(failedAction.error)}));}
      container.append(row);
    }if(nearBottom)thread.scrollTop=thread.scrollHeight;else thread.scrollTop=oldScroll;
  }
  function openDialog(title,children,buttons=[],onSubmit=null,type=''){dialogType=type;dialogAction=onSubmit;$('#dialog').dataset.view=type;$('#dialog-title').textContent=title;$('#dialog-body').replaceChildren(...children);$('#dialog-footer').replaceChildren(...buttons);if(!$('#dialog').open)$('#dialog').showModal();}
  const inputField=(label,attrs)=>{const input=node('input',attrs);return {input,element:node('label',{text:label},[input])};};
  function createRoom(){const field=inputField(tr('群聊名称'),{required:'',maxlength:'100',placeholder:tr('例如：共同项目')});openDialog(tr('创建群聊'),[field.element],[node('button',{class:'primary',type:'submit',text:tr('创建')})],async()=>{const room=await api('/rooms','POST',{name:field.input.value});$('#dialog').close();await refresh();await selectRoom(room.id);});}
  async function acceptInvite(value){const token=StarportInvitation.parse(value,state.server),room=await api('/rooms/join','POST',{token});invite=null;sessionStorage.removeItem('starport-pending-invite:'+location.pathname);return room;}
  function joinRoom(){const address=inputField(tr('群聊服务器地址'),{required:'',type:'url',value:state.server,placeholder:'https://groups.example.com'}),code=inputField(tr('动态邀请码'),{required:'',placeholder:tr('粘贴邀请码或完整邀请链接'),autocapitalize:'none',spellcheck:'false'});
    openDialog(tr('加入群聊'),[node('p',{class:'muted',text:isEn?'Joining as: '+state.user.name+' ('+state.user.username+')':'加入账号：'+state.user.name+'（'+state.user.username+'）'}),address.element,code.element],[node('button',{class:'primary',type:'submit',text:tr('加入')})],async()=>{const url=new URL(address.input.value.trim());if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash||(url.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error(tr('请填写 HTTPS 群聊服务器地址'));const token=StarportInvitation.parse(code.input.value,url.origin);if(url.origin!==state.server){if(desktop)throw Error(tr('这个邀请码属于其他服务器，请打开另一个账号窗口并登录该服务器'));location.assign(url.origin+'/?invite='+encodeURIComponent(token));return;}const room=await acceptInvite(token);$('#dialog').close();await refresh();await selectRoom(room.id);});}
  function dissolveDialog(room){const confirmation=inputField(tr('输入群聊名称以确认解散'),{required:'',maxlength:'100',placeholder:room.name,autocomplete:'off'});openDialog(tr('解散群聊')+' · '+room.name,[node('p',{text:tr('解散后，所有成员将停止收发消息和调用 Agent，正在执行的群聊任务也会停止。聊天记录和成员关系保留，你可以在「已解散群聊」中恢复。')}),confirmation.element],[node('button',{type:'submit',class:'danger-button',text:tr('确认解散群聊')})],async()=>{if(confirmation.input.value!==room.name)throw Error(tr('请输入完整的当前群聊名称'));await api('/rooms/'+room.id,'DELETE',{confirmName:confirmation.input.value});$('#dialog').close();await refresh();toast(tr('群聊已解散，可从「已解散群聊」恢复'));},'confirm');}
  async function roomInfo(roomId=state.current?.id,view='general'){
    const room=await api('/rooms/'+roomId),isOwner=room.role==='owner',owner=room.members.find(m=>m.id===room.ownerId),rows=[],buttons=[];
    const tabs=node('div',{class:'room-settings-tabs',role:'group','aria-label':tr('群聊设置分类')});
    for(const [key,title] of [['general',tr(isOwner?'基本设置':'基本信息')],['members',tr('成员')],...isOwner&&!room.dissolved?[['invite',tr('邀请码')]]:[]]){const tab=node('button',{type:'button',text:title,'aria-pressed':String(view===key)});tab.onclick=()=>roomInfo(room.id,key).catch(error=>toast(error.message));tabs.append(tab);}rows.push(tabs);
    const identity=node('p',{class:'muted room-identity',text:isEn?'Server: '+state.server+'\nOwner: '+(owner?.username||''):'服务器：'+state.server+'\n群主账号：'+(owner?.username||'')});let save=null;
    if(view==='general'){
      rows.push(identity);
      if(room.dissolved){rows.push(node('p',{class:'room-state-note',text:tr('这个群聊已解散。聊天记录和成员关系仍保留，恢复后可以继续对话，旧邀请码不会重新生效。')}));}
      if(isOwner&&!room.dissolved){const name=inputField(tr('群聊名称'),{required:'',maxlength:'100',value:room.name}),description=node('textarea',{rows:'3',maxlength:'2000',value:room.description||'',placeholder:tr('说明这个群聊的用途（可选）')});rows.push(name.element,node('label',{text:tr('群简介')},[description]));
        const dissolve=node('button',{type:'button',class:'danger-button',text:tr('解散群聊')});dissolve.onclick=()=>dissolveDialog(room);buttons.push(dissolve,node('button',{type:'submit',class:'primary',text:tr('保存群聊设置')}));save=async()=>{await api('/rooms/'+room.id,'PUT',{name:name.input.value,description:description.value});await refresh();await roomInfo(room.id,'general');toast(tr('群聊设置已保存'));};
      }else{rows.push(node('h3',{text:room.name}),node('p',{class:'room-description',text:room.description||tr('暂无群简介')}));if(isOwner){const restore=node('button',{type:'button',class:'primary',text:tr('恢复群聊')});restore.onclick=async()=>{restore.disabled=true;try{await api('/rooms/'+room.id+'/restore','POST',{});await refresh();await roomInfo(room.id);toast(tr('群聊已恢复；现有成员保留，旧邀请码已失效'));}catch(error){toast(error.message);}finally{restore.disabled=false;}};buttons.push(restore);}}
    }else if(view==='members'){
      rows.push(identity,node('p',{class:'muted',text:isEn?room.members.length+(room.members.length===1?' member':' members'):'共 '+room.members.length+' 位成员'}));
      for(const member of room.members){const row=node('div',{class:'member'},[node('span',{class:'avatar',text:member.name.slice(0,1)}),node('div',{class:'member-identity'},[node('strong',{text:member.name}),node('small',{text:member.username})]),node('small',{text:member.role==='owner'?tr('群主'):(isEn?'Member':'成员')})]);
        if(isOwner&&!room.dissolved&&member.id!==room.ownerId){const remove=node('button',{type:'button',class:'quiet',text:tr('移除'),'aria-label':(isEn?'Remove ':'移除成员 ')+member.name});remove.onclick=async()=>{if(!confirm(isEn?'Remove '+member.name+'?':'移除 '+member.name+'？'))return;try{await api('/rooms/'+room.id+'/members/'+member.id,'DELETE');await refresh();await roomInfo(room.id,'members');}catch(error){toast(error.message);}};row.append(remove);}rows.push(row);}
    }else if(view==='invite'&&isOwner&&!room.dissolved){
      let policy=await api('/rooms/'+room.id+'/invites');const code=inputField(tr('当前邀请码'),{value:policy.token||'',readonly:'','aria-label':tr('当前邀请码')}),address=inputField(tr('服务器地址'),{value:state.server,readonly:''}),mode=node('select',{},[node('option',{value:'rotate',text:tr('自动更新')}),node('option',{value:'permanent',text:tr('永久不变')})]),hours=inputField(tr('更新间隔（小时）'),{type:'number',min:'1',max:'8760',step:'1',value:policy.intervalHours||24}),expiry=node('p',{class:'muted'}),enabled=node('input',{type:'checkbox',checked:policy.enabled}),enabledLabel=node('label',{class:'invite-enabled',text:tr('允许新成员通过邀请码加入')},[enabled]);mode.value=policy.intervalHours===null?'permanent':'rotate';const update=()=>{code.input.value=policy.token||'';expiry.textContent=policy.enabled?(policy.expires?(isEn?'Next rotation: ':'下次更新：')+new Date(policy.expires).toLocaleString(isEn?'en-US':undefined):tr('邀请码永久有效，直到群主换码或关闭邀请')):tr('已关闭邀请；现有成员不受影响');hours.element.hidden=mode.value==='permanent';};update();mode.onchange=update;
      const copyAddress=node('button',{type:'button',class:'quiet',text:tr('复制服务器地址')});copyAddress.onclick=()=>{if(navigator.clipboard?.writeText)navigator.clipboard.writeText(state.server).then(()=>toast(tr('服务器地址已复制'))).catch(()=>toast(tr('请复制上方服务器地址')));};const copy=node('button',{type:'button',class:'quiet',text:tr('复制邀请码')});copy.onclick=async()=>{try{policy=await api('/rooms/'+room.id+'/invites');update();if(!policy.token)throw Error(tr('邀请已关闭'));if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(policy.token);toast(tr('邀请码已复制'));}else{code.input.focus();code.input.select();toast(tr('请分别复制服务器地址和邀请码'));}}catch(error){toast(error.message);}};
      const rotate=node('button',{type:'button',class:'quiet',text:tr('立即换码')});rotate.onclick=async()=>{try{policy=await api('/rooms/'+room.id+'/invites','PUT',{rotate:true});update();toast(tr('已更换邀请码，旧码失效；已加入成员不受影响'));}catch(error){toast(error.message);}};
      rows.push(node('section',{class:'invite-share'},[address.element,code.element,node('div',{class:'actions'},[copyAddress,copy]),enabledLabel,node('label',{text:tr('邀请码更新方式')},[mode]),hours.element,expiry,node('p',{class:'muted',text:tr('默认每 24 小时自动更新。修改间隔或切换永久模式会生成新码，旧码失效；已加入成员不受影响。')})]));buttons.push(rotate,node('button',{type:'submit',class:'primary',text:tr('保存邀请设置')}));save=async()=>{policy=await api('/rooms/'+room.id+'/invites','PUT',{intervalHours:mode.value==='permanent'?null:Number(hours.input.value),enabled:enabled.checked});update();toast(tr('邀请设置已保存'));};
    }
    if(!isOwner){const leave=node('button',{type:'button',class:'quiet',text:tr('退出群聊')});leave.onclick=async()=>{if(!confirm(tr('退出这个群聊？')))return;try{await api('/rooms/'+room.id+'/members/'+state.user.id,'DELETE');$('#dialog').close();await refresh();}catch(error){toast(error.message);}};buttons.push(leave);}
    openDialog(tr(isOwner?'群聊设置':'群聊信息')+' · '+room.name,rows,buttons,save,'members');
  }
  async function accountInfo(){
    if(!state.user)return;const epoch=accountEpoch,info=desktop?await api('/desktop/info'):{user:state.user,server:state.server};if(epoch!==accountEpoch)return;
    const section=(title,items)=>node('section',{class:'account-info-section'},[node('h3',{text:title}),...items]),copyField=(title,value)=>{const field=inputField(title,{value,readonly:''}),copy=node('button',{type:'button',class:'quiet',text:tr('复制'),'aria-label':(isEn?'Copy ':'复制')+title});copy.onclick=async()=>{try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);toast(isEn?title+' copied':title+'已复制');}else{field.input.focus();field.input.select();toast(tr('请选择并复制地址'));}}catch{toast(tr('请手动复制地址'));}};return node('div',{class:'account-info-copy'},[field.element,copy]);};
    const rows=[section(tr('当前账号'),[node('p',{text:(isEn?'Display name: ':'显示名称：')+info.user.name}),node('p',{text:(isEn?'Username: ':'账号：')+info.user.username})]),section(tr('当前连接的服务器'),[copyField(tr('服务器地址'),info.server),node('p',{class:'muted',text:tr('登录此账号时填写的服务器地址。')})])];
    const logout=node('button',{id:'logout',type:'button',class:'quiet',text:tr(desktop?'退出当前窗口账号':'退出账号')});logout.onclick=logoutAccount;const refresh=node('button',{type:'button',class:'quiet',text:tr('刷新信息')});refresh.onclick=()=>accountInfo().catch(error=>toast(error.message));openDialog(tr('账号与服务器信息'),rows,[refresh,logout],null,'account-info');
  }
  async function logoutAccount(){try{await api('/auth/logout','POST',{});signedOut();}catch(error){toast(error.message);}}
  function deviceDialog(){const rows=[];if(desktop){const configure=node('button',{type:'button',class:'primary',text:tr('设置这台电脑的 Agent')});configure.onclick=()=>configureDesktop().catch(e=>toast(e.message));rows.push(configure);}rows.push(node('p',{class:'muted',text:tr('先在电脑上的星港打开「群聊与手机」，登录这个账号并开放工作目录。电脑端保存模型登录，手机端选择执行电脑。')}));for(const device of state.devices){const current=state.binding?.deviceId===device.id,row=node('section',{class:'device-row'},[node('header',{},[node('strong',{text:device.name}),node('small',{text:tr(device.online?'在线':'离线')})]),node('p',{text:(device.providers?.filter(p=>p.available).map(p=>p.name).join(' · ')||tr('尚未发布工具'))+'\n'+(device.workspaces?.map(w=>w.name).join(' · ')||tr('尚未开放目录'))})]);const bind=node('button',{type:'button',class:current?'quiet':'primary',text:tr(current?'当前执行电脑':'绑定这台电脑')});bind.disabled=current;bind.onclick=async()=>{try{await api('/binding','PUT',{deviceId:device.id});await refresh();deviceDialog();}catch(error){toast(error.message);}};const remove=node('button',{type:'button',class:'quiet',text:tr('断开')});remove.onclick=async()=>{if(!confirm(isEn?'Disconnect '+device.name+'? Any group tasks running on it will stop.':'断开 '+device.name+'？它正在执行的群聊任务将停止。'))return;try{await api('/devices/'+device.id,'DELETE');await refresh();deviceDialog();}catch(error){toast(error.message);}};row.append(node('div',{class:'actions'},[bind,remove]));rows.push(row);}if(!state.devices.length)rows.push(node('p',{text:tr('这个账号还没有连接电脑。')}));const refreshButton=node('button',{type:'button',class:'quiet',text:tr('刷新电脑列表')});refreshButton.onclick=()=>refresh().then(deviceDialog).catch(error=>toast(error.message));openDialog(tr('我的电脑'),rows,[refreshButton],null,'devices');}
  async function newWindow(blank=false){const native=globalThis.webkit?.messageHandlers?.starportDesktop;let popup=null;if(!native&&!/^Win/.test(navigator.platform||'')){popup=window.open('about:blank','_blank');if(!popup)throw Error(tr('请允许星港打开新窗口'));popup.opener=null;}try{const result=await api('/windows','POST',{blank}),url=location.origin+'/group-windows/'+result.windowId;if(native)native.postMessage({action:'openGroup',url});else if(result.opened)popup?.close();else popup.location.replace(url);}catch(e){popup?.close();throw e;}}
  globalThis.StarportGroupDesktop={newWindow:()=>newWindow().catch(e=>toast(e.message))};
  $('#other-account').onclick=()=>newWindow(true).catch(e=>toast(e.message));
  async function configureDesktop(){const {connection}=await api('/desktop/connection'),name=inputField(tr('电脑名称'),{required:'',maxlength:'100',value:connection?.deviceName||(isEn?'My computer':'我的电脑')}),paths=node('textarea',{required:'',rows:'3',placeholder:tr('每行一个完整工作目录'),value:(connection?.workspaces||[]).map(w=>w.path).join('\n')}),execution=node('select',{},[node('option',{value:'plan',text:tr('只读分析')}),node('option',{value:'edit',text:tr('允许执行与编辑（遵循工具权限）')})]);execution.value=connection?.execution||'plan';const mobile=node('input',{type:'checkbox',checked:connection?.mobile===true});const disconnect=node('button',{type:'button',class:'quiet',text:tr('断开此账号的本机 Agent')});disconnect.onclick=async()=>{try{await api('/desktop/disconnect','POST',{});$('#dialog').close();await refresh();toast(tr('此账号的本机 Agent 已断开'));}catch(e){toast(e.message);}};openDialog((isEn?'Local Agent · ':'本机 Agent · ')+state.user.username,[node('p',{class:'muted',text:state.server+(isEn?' · Connects only to this server account. Model logins and keys stay on this computer.':' · 仅连接此服务器账号。模型登录和密钥留在本机。')}),name.element,node('label',{text:tr('允许使用的工作目录')},[paths]),node('label',{text:tr('执行权限')},[execution]),node('label',{},[mobile,document.createTextNode(tr('允许同一账号从手机查看和操作上述目录内的桌面对话（沿用对话权限）'))])],[...connection?[disconnect]:[],node('button',{type:'submit',class:'primary',text:tr('保存并连接')})],async()=>{await api('/desktop/bind','POST',{name:name.input.value,execution:execution.value,mobile:mobile.checked,workspaces:paths.value.split('\n').map(p=>p.trim()).filter(Boolean).map(path=>({path}))});$('#dialog').close();await refresh();toast(tr('此账号的本机 Agent 已连接'));},'desktop');}
  async function install(){if(installPrompt){await installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;return;}const apple=/iPhone|iPad|iPod/.test(navigator.userAgent),instructions=tr(apple?'在 Safari 打开当前网址，选择分享 → 添加到主屏幕，并启用「作为 Web App 打开」。':'在浏览器菜单中选择「安装应用」或「添加至桌面」。安卓和鸿蒙的菜单名称取决于当前浏览器；未提供安装入口时，可继续在浏览器使用。');openDialog(tr('安装手机端'),[node('p',{text:instructions}),node('p',{class:'muted',text:tr('手机上安装需要群聊服务使用 HTTPS。离线时保留界面与草稿，消息和 Agent 任务需要联网。')})],[],null,'install');}
  $('#choose-login').onclick=()=>authSwitch('login');$('#choose-register').onclick=()=>authSwitch('register');function authSwitch(mode){authMode=mode;$('#name-field').hidden=mode!=='register';$('#auth-name').required=mode==='register';$('#auth-submit').textContent=tr(mode==='register'?'创建星港账号':'登录星港');$('#auth-password').autocomplete=mode==='register'?'new-password':'current-password';$('#auth-password').value='';$('#choose-login').setAttribute('aria-pressed',String(mode==='login'));$('#choose-register').setAttribute('aria-pressed',String(mode==='register'));$('#auth-error').textContent='';}
  $('#auth-form').onsubmit=async event=>{event.preventDefault();$('#auth-submit').disabled=true;$('#auth-error').textContent='';try{if(!desktop){const url=new URL($('#auth-server').value.trim());if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/'||(url.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error(tr('请填写 HTTPS 服务器地址；本机可使用 HTTP'));if(url.origin!==location.origin){$('#auth-password').value='';location.assign(url.origin);return;}}await signedIn(await api('/auth/'+authMode,'POST',{server:$('#auth-server').value,username:$('#auth-username').value,name:$('#auth-name').value,password:$('#auth-password').value}));}catch(error){$('#auth-error').textContent=error.message;}finally{$('#auth-password').value='';$('#auth-submit').disabled=false;}};
  $('#account-info').onclick=()=>accountInfo().catch(error=>toast(error.message));
  $('#create-room').onclick=$('#empty-create').onclick=createRoom;$('#join-room').onclick=joinRoom;$('#room-info').onclick=()=>roomInfo().catch(error=>toast(error.message));$('#device-button').onclick=$('#binding-chip').onclick=deviceDialog;
  $('#open-sidebar').onclick=()=>sidebar(true);$('#close-sidebar').onclick=$('#sidebar-shade').onclick=()=>sidebar(false);$('#install-button').onclick=$('#auth-install').onclick=()=>install().catch(error=>toast(error.message));
  $('#dialog-close').onclick=()=>$('#dialog').close();$('#dialog-form').onsubmit=async event=>{event.preventDefault();if(!dialogAction)return;$('#dialog-body .dialog-error')?.remove();const button=$('#dialog-footer button[type=submit]');if(button)button.disabled=true;try{await dialogAction();}catch(error){if(error.accountChanged)return;if($('#dialog').open)$('#dialog-body').append(node('p',{class:'error dialog-error',role:'alert',text:error.message}));else toast(error.message);}finally{if(button)button.disabled=false;}};
  $('#mode-message').onclick=()=>{state.mode='message';saveDraft(true);renderComposer();};$('#mode-agent').onclick=()=>{state.mode='agent';saveDraft(true);renderComposer();};$('#provider').onchange=()=>{renderComposer(true);saveDraft(true);};$('#model').onchange=()=>{renderComposer();saveDraft(true);};$('#workspace').onchange=()=>saveDraft(true);$('#custom-service').oninput=$('#custom-model').oninput=()=>saveDraft(true);$('#prompt').oninput=()=>saveDraft();
  $('#composer').onsubmit=async event=>{event.preventDefault();const epoch=accountEpoch;if(state.sending||!state.current)return;if(state.current.dissolved){toast(tr('群聊已解散，请群主恢复后再发送'));return;}if($('#send').disabled)return;const content=$('#prompt').value.trim();if(!content)return;saveDraft();const draft=readDraft(),roomId=state.current.id,key=draftKey(),payload={content,clientId:draft.clientId},mode=state.mode;
    if(mode==='agent'){payload.provider=$('#provider').value;payload.workspaceId=$('#workspace').value;payload.options=$('#model').value==='custom'?{model:$('#custom-model').value.trim()}:$('#model').value?JSON.parse($('#model').value):{};
      if (!payload.options.model) return toast(tr('请选择模型'));
      if (payload.provider==='deepseek'&&$('#model').value==='custom') payload.options.provider=$('#custom-service').value.trim();
      if (payload.provider==='deepseek'&&!payload.options.provider) return toast(tr('模型服务'));
    }
    state.sending=true;renderComposer();try{await api('/rooms/'+roomId+(mode==='agent'?'/invoke':'/messages'),'POST',payload);if(state.current?.id===roomId&&$('#prompt').value.trim()===content){$('#prompt').value='';localStorage.removeItem(key);}await refresh();if(state.current?.id===roomId)$('#thread').scrollTop=$('#thread').scrollHeight;}catch(error){toast(error.message);}finally{if(epoch===accountEpoch){state.sending=false;renderComposer();}}
  };
  StarportGroupComposer.bind($('#prompt'),$('#composer'),()=>!!state.current&&!state.sending&&!$('#send').disabled&&!!$('#prompt').value.trim());
  $('#older').onclick=async()=>{if(!state.current||!state.messages.length)return;const roomId=state.current.id,view=state.view,thread=$('#thread'),height=thread.scrollHeight;try{const result=await api('/rooms/'+roomId+'/messages?before='+state.messages[0].seq);if(state.view!==view)return;for(const message of result.messages)mergeMessage(message);hasOlder=!!result.hasOlder;await refreshJobs(roomId,view);renderMessages();thread.scrollTop+=thread.scrollHeight-height;}catch(error){toast(error.message);}};
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;});window.addEventListener('online',()=>{toast(tr('网络已恢复'));if(state.user)scheduleRefresh();else api('/auth/session').then(signedIn).catch(()=>{});});window.addEventListener('offline',()=>{$('#connection-state').textContent=tr('离线 · 草稿保留');toast(tr('当前离线，草稿保留；联网后可继续发送'));});document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleRefresh();});
  window.addEventListener('focus',()=>{if(state.current)recordSelection(state.current.id);});
  setInterval(()=>{if(state.user&&!document.hidden)scheduleRefresh();},5000);
  sidebar(false);window.addEventListener('resize',()=>sidebar(false));window.addEventListener('keydown',event=>{if(event.key==='Escape')sidebar(false);});
  if(!desktop&&'serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>{});
  async function configureAuth(){const config=await api('/auth/config');accountCenter=config.accountCenter;$('#auth-server').value=config.server||(desktop?'':location.origin);$('#auth-username').value=config.username||'';$('#auth-server').readOnly=false;$('#other-account').hidden=!desktop;if(desktop){$('#install-button').hidden=true;$('#auth-install').hidden=true;}if(accountCenter&&!config.localAccounts&&!desktop){$('#auth-form').hidden=true;$('.auth-switch').hidden=true;$('#central-auth').hidden=false;$('#central-address').textContent=(isEn?'Account Center: ':'账号中心：')+accountCenter;}else{$('#auth-form').hidden=false;$('.auth-switch').hidden=false;}}
  $('#central-login').onclick=async()=>{try{const challenge=await api('/auth/challenge','POST',{});location.assign(accountCenter+'/?server='+encodeURIComponent(location.origin)+'&nonce='+encodeURIComponent(challenge.nonce));}catch(e){$('#auth-error').textContent=e.message;toast(e.message);}};
  async function startup(){await configureAuth();const hash=new URLSearchParams(location.hash.slice(1)),grant=hash.get('accountGrant'),windowToken=hash.get('connect');if(grant||windowToken){history.replaceState({},'',location.pathname+location.search);if(await signedIn(await api(grant?'/auth/federation':'/auth/window','POST',grant?{grant}:{token:windowToken}))===false)return;}else if(await signedIn(await api('/auth/session'))===false)return;const roomId=hash.get('room');if(roomId&&state.rooms.some(r=>r.id===roomId))await selectRoom(roomId);}
  startup().catch(error=>{if(!error.accountChanged&&error.status!==401)toast(error.message||tr('暂时无法连接群聊服务，联网后再登录'));});
})();
