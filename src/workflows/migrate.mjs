// One-time import of the companions, rosters and routines older versions kept in the browser.
import { PROVIDERS } from '../providers.mjs';
import { now, sleep } from './common.mjs';

export async function migrateBrowserData(workflows,raw={},workbench=false){
  const {store}=workflows;
  if(store.setting('workflows.migrated'))return {skipped:true,state:workflows.state(workbench)};
  const companions=Array.isArray(raw.companions)?raw.companions.slice(0,200):[],rooms=raw.rooms&&typeof raw.rooms==='object'?raw.rooms:{},routines=raw.routines&&typeof raw.routines==='object'?raw.routines:{};
  // A saved model the tool no longer lists is cleared, so the companion uses the tool's default.
  const models=new Map();
  const known=async(provider,model)=>{
    if(!model||!workflows.registry?.models)return true;
    if(!models.has(provider))models.set(provider,await Promise.race([workflows.registry.models(provider,workflows.defaultWorkspace).then(r=>new Set((r.models||[]).map(m=>m.id))).catch(()=>null),sleep(8000).then(()=>null)]));
    const list=models.get(provider);return !list||!list.size||list.has(model);
  };
  const report={companions:0,cleared:[],workflows:0,mounts:0};
  const duties=new Map(),created=new Map();
  for(const item of companions){
    if(!item||typeof item!=='object')continue;
    const provider=PROVIDERS[item.provider]?item.provider:'antigravity';
    const model=typeof item.model==='string'&&await known(provider,item.model)?item.model:'';
    if(item.model&&!model)report.cleared.push(`${item.name}：${item.model}`);
    try{
      const existing=typeof item.id==='string'?workflows.companion(item.id):null;
      const companion=existing||workflows.createCompanion({name:String(item.name||'伙伴').slice(0,40),avatar:String(item.avatar||'·').slice(0,16),role:isLegacyRole(item.id,item.role)?'':String(item.role||'').slice(0,80),persona:String(item.persona||'').slice(0,4000),provider,model,effort:/^[\w-]{0,100}$/.test(item.effort||'')?item.effort||'':'',access:'readonly',callTargets:[]},{id:item.id});
      if(!existing)report.companions++;
      created.set(item.id,companion.id);duties.set(companion.id,String(item.duty||'').slice(0,6000));
    }catch{}
  }
  for(const [source,routine] of Object.entries(routines)){
    const projectId=store.workbench.migratedRoomId(source);
    const project=store.workbench.get(projectId);
    const legacy=project?null:store.rooms().find(group=>group.id===source);
    const name=project?.name||legacy?.name;
    const members=(Array.isArray(rooms[source])?rooms[source]:[]).map(id=>workflows.companion(created.get(id))).filter(Boolean);
    if(!name||!routine||typeof routine.prompt!=='string'||!routine.prompt.trim()||!members.length)continue;
    try{
      const workflow=workflows.createWorkflow({name:`${name} · 每日分工`.slice(0,80),description:routine.prompt.trim().slice(0,4000),ledger:false,
        stages:[{name:'分工',positions:members.slice(0,8).map(c=>({name:c.name.slice(0,60),task:duties.get(c.id)||'完成这项例行任务。'}))}]});
      report.workflows++;
      if(routine.enabled||routine.lastRunDate){
        const assignments={};workflow.stages[0].positions.forEach((p,i)=>{assignments[p.id]=members[i].id;});
        const mount={workflowId:workflow.id,enabled:false,outputMode:'new_chat',trigger:{type:'daily',time:/^([01]\d|2[0-3]):[0-5]\d$/.test(routine.time)?routine.time:'15:15',days:[1,2,3,4,5,6,7]},missed:'skip',assignments};
        if(!project)store.workbench.create({name,workspaces:store.roomFolders(source)},projectId,legacy.created);
        workflows.createProjectMount(projectId,mount);
        report.mounts++;
      }
    }catch{}
  }
  store.setSetting('workflows.migrated',{at:now(),...report});
  workflows.broadcast('migrated');workflows.broadcastRaw('refresh',{});
  return {report,state:workflows.state(workbench)};
}


const LEGACY_ROLES_KEY = 'workflows.legacyRolesClearedV1';
const LEGACY_ROLES = new Set([
  'Codex 工程与推理伙伴',
  'Antigravity 多模态与全栈伙伴',
  'Claude Code 架构与科研伙伴',
  'DeepSeek 数理与推演伙伴',
  'Kimi 长文本与文献伙伴',
  'GLM 智谱代码与分析伙伴',
  'Qwen 通义研发与推理伙伴',
  'Grok 洞察与思辨伙伴'
]);

const isLegacyRole = (id, role) => id !== 'default_ollama' && typeof role === 'string' && !!role &&
  (String(id || '').startsWith('default_') || LEGACY_ROLES.has(role));

export function renameDefaultHunyuan(db) {
  const key = 'workflows.defaultHunyuanRenamedV1';
  const id = 'default_codebuddy';
  const oldName = '混元';
  const name = 'Hunyuan';
  const setting = db.prepare('SELECT value FROM settings WHERE key = ? AND json_valid(value)');
  if (setting.get(key)?.value === 'true') return;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (setting.get(key)?.value !== 'true') {
      db.prepare(`UPDATE companions SET data = json_set(data, '$.name', ?)
        WHERE id = ? AND json_extract(data, '$.name') = ?`).run(name, id, oldName);
      db.prepare(`UPDATE room_members SET member_config = json_set(member_config, '$.name', ?)
        WHERE companion_id = ? AND json_valid(member_config) AND json_extract(member_config, '$.name') = ?`).run(name, id, oldName);

      const saveSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      const workbenchKey = 'workflows.workbenchConfigs';
      const workbench = JSON.parse(setting.get(workbenchKey)?.value ?? 'null');
      if (workbench?.[id]?.name === oldName) {
        workbench[id].name = name;
        saveSetting.run(workbenchKey, JSON.stringify(workbench));
      }
      for (const templateKey of ['templates.rooms', 'templates.builtinDefaultRoom']) {
        const saved = JSON.parse(setting.get(templateKey)?.value ?? 'null');
        const templates = Array.isArray(saved) ? saved : [saved];
        let changed = false;
        for (const template of templates) {
          for (const member of Array.isArray(template?.members) ? template.members : []) {
            if (member?.companionId !== id || member.config?.name !== oldName) continue;
            member.config.name = name;
            changed = true;
          }
        }
        if (changed) saveSetting.run(templateKey, JSON.stringify(saved));
      }
      saveSetting.run(key, 'true');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function clearLegacyCompanionRoles(db) {
  const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const counts = { companions: 0, roomMembers: 0, workbench: 0 };
  if (setting.get(LEGACY_ROLES_KEY)?.value === 'true') return counts;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (setting.get(LEGACY_ROLES_KEY)?.value !== 'true') {
      const save = db.prepare("UPDATE companions SET data = json_set(data, '$.role', '') WHERE id = ?");
      for (const { id, data } of db.prepare("SELECT id, data FROM companions WHERE json_extract(data, '$.role') <> ''").all()) {
        if (isLegacyRole(id, JSON.parse(data)?.role)) counts.companions += Number(save.run(id).changes);
      }
      const saveMember = db.prepare("UPDATE room_members SET member_config = json_set(member_config, '$.role', '') WHERE group_id = ? AND companion_id = ?");
      for (const row of db.prepare("SELECT * FROM room_members WHERE json_valid(member_config) AND json_extract(member_config, '$.role') <> ''").all()) {
        if (isLegacyRole(row.companion_id, JSON.parse(row.member_config)?.role)) {
          counts.roomMembers += Number(saveMember.run(row.group_id, row.companion_id).changes);
        }
      }
      const workbenchKey = 'workflows.workbenchConfigs';
      const workbench = JSON.parse(setting.get(workbenchKey)?.value ?? 'null');
      const saveSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      for (const [id, config] of Object.entries(workbench || {})) {
        if (!isLegacyRole(id, config?.role)) continue;
        config.role = '';
        counts.workbench++;
      }
      if (counts.workbench) saveSetting.run(workbenchKey, JSON.stringify(workbench));
      saveSetting.run(LEGACY_ROLES_KEY, 'true');
    }
    db.exec('COMMIT');
    return counts;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
