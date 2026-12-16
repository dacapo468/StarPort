'use strict';
globalThis.StarportUsage=(()=>{
  const dialog=$('#usage-dialog'), pending=new Map(), loadingButtons=new WeakMap();
  const supported=new Set(['codex','claude','antigravity','deepseek','ollama','mcode','zcode','kimi','qoder','qodercn','copilot']);
  let selected=null,result=null,busy=false,revision=0,presentation=0,error=null;
  const labels={rateLimits:'账号限额',rateLimitsByLimitId:'各模型限额',rateLimitResetCredits:'重置额度',availableCount:'可用数量',credits:'额外额度',
    hasCredits:'拥有额外额度',unlimited:'无限额',balance:'余额',planType:'套餐',primary:'主限额窗口',secondary:'次限额窗口',
    usedPercent:'已用百分比',remainingPercent:'剩余百分比',windowDurationMins:'窗口时长（分钟）',resetsAt:'重置时间',
    individualLimit:'个人支出限额',limit:'上限',used:'已用',ordinaryUsageAllowed:'允许使用套餐内额度',spendControlReached:'已达支出上限',
    rateLimitReachedType:'限额状态',limitName:'限额名称',limitId:'限额标识',normalModelSlug:'对应模型',
    rateLimitUpsell:'厂商限额提示',title:'标题',description:'说明',status:'状态',expiresAt:'到期时间',grantedAt:'发放时间',
    subscription_type:'套餐',rate_limits_available:'提供订阅限额',rate_limits:'订阅限额',five_hour:'5 小时限额',seven_day:'每周限额',
    seven_day_opus:'Opus · 每周限额',seven_day_sonnet:'Sonnet · 每周限额',seven_day_oauth_apps:'OAuth 应用 · 每周限额',
    utilization:'已用百分比',resets_at:'重置时间',model_scoped:'分模型限额',display_name:'名称',extra_usage:'额外用量',
    is_enabled:'已启用',monthly_limit:'月度上限（最小货币单位）',used_credits:'已用额度（最小货币单位）',currency:'货币',
    decimal_places:'小数位数',behaviors:'本机用量归因',daily:'过去 24 小时',weekly:'过去 7 天',
    skills:'技能',agents:'子代理',plugins:'插件',mcp_servers:'MCP 服务',name:'名称',pct:'占比（%）',count:'次数',
    limits:'原生限额条目',kind:'类型',group:'分组',percent:'已用百分比',severity:'状态',scope:'适用范围',is_active:'当前生效',
    spend:'用量额度支出',enabled:'已启用',disabled_reason:'不可用原因',cap:'支出限制',auto_reload:'自动充值设置',
    disclaimer:'厂商说明',amount_minor:'金额（最小货币单位）',exponent:'小数位数',user_disabled:'用户已停用',
    spend_limit_reached:'已达支出上限',credits_ever_enabled:'曾启用额外额度',is_available:'余额可用于调用',
    balance_infos:'余额明细',total_balance:'总余额',granted_balance:'赠送余额',topped_up_balance:'充值余额',
    limit_dollars:'金额上限（美元）',used_dollars:'已用金额（美元）',remaining_dollars:'剩余金额（美元）',locked_reason:'限制原因',
    totalUsagePercentage:'总体已用百分比',userQuota:'套餐额度',addOnQuota:'加购额度',orgResourcePackage:'组织共享额度',
    total:'总额度',remaining:'剩余额度',percentage:'已用百分比',unit:'单位',available:'可用',isQuotaExceeded:'已超出额度',
    quotaSnapshots:'账号限额',premium_interactions:'高级请求额度',chat:'聊天额度',completions:'代码补全额度',
    entitlementRequests:'请求上限',usedRequests:'已用请求数',remainingPercentage:'剩余百分比',overage:'超额用量',
    usageAllowedWithExhaustedQuota:'额度用尽后允许使用',overageAllowedWithExhaustedQuota:'额度用尽后允许超额'};
  const numeric=v=>typeof v==='number'&&Number.isFinite(v);
  function time(value){if(value==null)return t('厂商未提供');const date=new Date(typeof value==='number'?value*1000:value);return Number.isNaN(date.getTime())?String(value):date.toLocaleString(i18n.language==='en'?'en-US':'zh-CN');}
  function valueText(value,key=''){
    if(value==null)return t('厂商未提供');
    if(key==='entitlementRequests'&&value===-1)return t('无限额');
    if(typeof value==='boolean')return t(value?'是':'否');
    if(/(?:resets_at|resetsAt|expiresAt|grantedAt)$/.test(key))return time(value);
    return String(value);
  }
  function nativeTree(data,section){
    const root=el('div',{class:'usage-native-tree'});
    for(const [key,value]of Object.entries(data||{})){
      const label=section==='orgResourcePackage'&&key==='cap'?t('上限'):Object.hasOwn(labels,key)?t(labels[key]):key;
      if(value&&typeof value==='object'){
        const details=el('details',{},[el('summary',{text:label})]);
        details.addEventListener('toggle',()=>{if(details.open&&!details.dataset.built){details.dataset.built='1';details.append(nativeTree(value,key));}});
        root.append(details);
      }else root.append(el('div',{class:'usage-fact'},[el('span',{text:label}),el('span',{text:valueText(value,key)})]));
    }
    return root;
  }
  function duration(minutes,slot){if(!numeric(minutes))return t(slot==='secondary'?'次限额窗口':'主限额窗口');if(minutes%1440===0)return t('{n} 天窗口',{n:minutes/1440});if(minutes%60===0)return t('{n} 小时窗口',{n:minutes/60});return t('{n} 分钟窗口',{n:minutes});}
  function windowLabel(value){const text=String(value??'');if(i18n.language!=='en')return text;const translated=t(text);return translated!==text?translated:text.split(' · ').map(part=>t(part)).join(' · ');}
  function formatReport(report,provider){
    const text=String(report?.text??'');
    if(i18n.language!=='en'||provider!=='ollama')return text;
    if(text==='当前没有加载中的模型')return t(text);
    return text.split('\n').map(line=>{
      const match=/^(.+?)\s{2}([\d.]+) GB 显存\s{2}上下文 (.+)$/.exec(line);
      return match?t('{name}  {gb} GB 显存  上下文 {ctx}',{name:match[1],gb:match[2],ctx:match[3]}):line;
    }).join('\n');
  }
  function windowRow(row){
    const block=el('section',{class:'usage-window'},[
      el('div',{class:'usage-window-heading'},[el('strong',{text:windowLabel(row.label)}),el('strong',{class:'usage-remaining',text:numeric(row.remainingPercent)?t('剩余 {n}%',{n:Math.round(row.remainingPercent*10)/10}):t('厂商未提供')})]),
      ...(row.slot?[el('small',{text:duration(row.durationMinutes,row.slot)})]:[])]);
    if(numeric(row.usedPercent))block.append(el('progress',{max:'100',value:Math.max(0,Math.min(100,row.usedPercent)),'aria-label':t('已用百分比')}));
    block.append(el('div',{class:'usage-window-meta'},[el('span',{text:numeric(row.usedPercent)?t('已用 {n}%',{n:row.usedPercent}):t('用量未知')}),el('span',{text:t('重置：{time}',{time:time(row.resetAt)})})]));return block;
  }
  function money(value){if(value?.amount_minor==null)return null;const exponent=numeric(value.exponent)?Math.min(6,Math.max(0,value.exponent)):2;return (Number(value.amount_minor)/10**exponent).toLocaleString(i18n.language==='en'?'en-US':'zh-CN',{maximumFractionDigits:exponent})+' '+(value.currency||'');}
  function highlights(data){
    const rows=[],native=data.native||{};
    const add=(label,value)=>{if(value!==undefined&&value!==null)rows.push(el('div',{class:'usage-fact'},[el('span',{text:t(label)}),el('strong',{text:String(value)})]));};
    if(data.provider==='codex'){
      const buckets=Object.values(native.rateLimitsByLimitId||{}),limits=buckets.length?buckets:[native.rateLimits];
      for(const bucket of limits.filter(Boolean)){
        const name=bucket.limitName||bucket.limitId||'Codex';
        if(bucket.credits)add(name+' · '+t('额外额度'),bucket.credits.unlimited?t('无限额'):bucket.credits.balance??(bucket.credits.hasCredits?t('可用'):t('无可用额度')));
        if(bucket.spendControlReached!=null)add(name+' · '+t('已达支出上限'),t(bucket.spendControlReached?'是':'否'));
      }
      add('可用重置次数',native.rateLimitResetCredits?.availableCount);
      if(native.ordinaryUsageAllowed!=null)add('允许使用套餐内额度',t(native.ordinaryUsageAllowed?'是':'否'));
    }
    if(data.provider==='claude'){
      add('套餐',native.subscription_type);
      const spend=native.rate_limits?.spend,extra=native.rate_limits?.extra_usage;
      if(spend){add('用量额度支出',t(spend.enabled?'已启用':'未启用'));add('已用金额',money(spend.used));add('支出上限',money(spend.limit));add('余额',money(spend.balance));}
      else if(extra){add('额外用量',t(extra.is_enabled?'已启用':'未启用'));const exponent=numeric(extra.decimal_places)?extra.decimal_places:2;
        for(const [key,label]of [['used_credits','已用金额'],['monthly_limit','支出上限']])if(extra[key]!=null)add(label,extra.currency?money({amount_minor:extra[key],currency:extra.currency,exponent}):String(extra[key])+' · '+t('厂商原始单位'));}
    }
    if(data.provider==='deepseek'){
      if(native.is_available!=null)add('余额可用于调用',t(native.is_available?'是':'否'));
      for(const balance of native.balance_infos||[])for(const [key,label]of [['total_balance','总余额'],['granted_balance','赠送余额'],['topped_up_balance','充值余额']])add(label,balance[key]==null?t('厂商未提供'):balance[key]+' '+balance.currency);
    }
    return rows.length?el('section',{class:'usage-highlights'},rows):null;
  }
  function render(){
    if(!dialog.open)return;
    const select=el('select',{'aria-label':t('查询哪个工具'),disabled:busy},state.providers
      .filter(p=>supported.has(p.id)).map(p=>el('option',{value:p.id,text:p.name})));select.value=selected;
    select.onchange=()=>{selected=select.value;result=null;query();};
    const refresh=el('button',{class:'secondary-button',text:t(busy?'查询中…':'刷新用量'),disabled:busy});refresh.onclick=()=>query(true);
    const close=el('button',{class: 'icon-button sp-close', 'aria-label':t('关闭')});close.onclick=()=>dialog.close();
    const body=el('div',{class:'usage-body','aria-busy':String(busy)});
    if(busy)body.append(el('p',{role:'status',text:t('正在向原工具查询，通常需要几秒钟…')}));
    if(error)body.append(el('p',{class:'error',role:'alert',text:notice(error)}));
    if(result){
      body.append(el('div',{class:'usage-source'},[
        result.source ? el('a',{href:result.source.url,target:'_blank',rel:'noreferrer',text:result.source.label}) : null,
        el('small',{text:t('查询时间：{time}',{time:time(result.queriedAt)})}),
        result.cached ? el('small',{text:t('来自短时缓存')}) : null
      ]));
      if(result.reason)body.append(el('p',{class:'usage-explanation',role:'status',text:notice(result.reason)}));
      for(const row of result.windows||[])body.append(windowRow(row));
      const summary=highlights(result);if(summary)body.append(summary);
      for(const report of result.reports||[])body.append(el('section',{class:'usage-report'},[el('h3',{text:t(report.label)}),el('pre',{text:formatReport(report,result.provider)})]));
      for(const note of result.notes||[])body.append(el('p',{class:'usage-explanation',text:t(note)}));
      if(result.native)body.append(el('details',{class:'usage-full-report'},[el('summary',{text:t('完整厂商报告')}),nativeTree(result.native)]));
    }
    dialog.replaceChildren(el('div',{class:'dialog-heading'},[el('h2',{id:'usage-heading',text:t('剩余用量')}),close]),el('div',{class:'usage-toolbar'},[select,refresh]),body,
      el('div',{class:'dialog-footer'},[el('small',{text:t('百分比、余额和重置时间分别保留原有口径。')})]));
  }
  function requestUsage(id, refresh = false){
    const workspace=state.chat?.workspace||state.workspace||'';
    const service=id==='deepseek'?(state.chat?.options?.deepseek||state.options.deepseek||{}).provider||'':'';
    const params=new URLSearchParams({workspace,service});
    if(refresh)params.set('refresh','1');
    const path='/providers/'+encodeURIComponent(id)+'/usage?'+params;
    if(!pending.has(path))pending.set(path,api(path).finally(()=>pending.delete(path)));
    return pending.get(path);
  }
  async function query(refresh = false){
    const request=++revision;
    // An explicit selection in the result window supersedes any earlier click.
    presentation++;
    busy=true;error=null;result=null;render();
    try{const data=await requestUsage(selected,refresh);if(request===revision)result=data;}
    catch(e){if(request===revision)error=e.message;}
    finally{if(request===revision){busy=false;render();}}
  }
  function spin(button){
    if(!button)return ()=>{};
    const previous=loadingButtons.get(button);
    if(previous){previous.count++;return previous.release;}
    const disabled=button.disabled, ariaBusy=button.getAttribute('aria-busy');
    button.disabled=true;
    button.classList.add('usage-loading');
    button.setAttribute('aria-busy','true');
    const entry={count:1,release(){
      if(--entry.count)return;
      loadingButtons.delete(button);
      if(!button.isConnected)return;
      button.disabled=disabled;
      button.classList.remove('usage-loading');
      if(ariaBusy===null)button.removeAttribute('aria-busy');
      else button.setAttribute('aria-busy',ariaBusy);
    }};
    loadingButtons.set(button,entry);
    return entry.release;
  }
  async function open(tool=currentId(),button){
    if(!supported.has(tool)||!state.providers.some(p=>p.id===tool))return;
    const request=++presentation, restore=spin(button);
    let data, failure;
    try{data=await requestUsage(tool);}
    catch(e){failure=e.message;}
    finally{restore();}
    if(request!==presentation)return;
    revision++;
    selected=tool;result=data;error=failure;busy=false;
    // A newly opened modal enters the top layer above any other settings dialog.
    if(dialog.open)dialog.close();
    dialog.showModal();
    render();
    dialog.querySelector('.dialog-heading button')?.focus();
  }
  dialog.onclose=()=>{if(!dialog.open){revision++;busy=false;result=null;}};
  return {open,render,supports:id=>supported.has(id)};
})();
