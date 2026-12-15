// User-facing presets map to native Codex policies, never prompt instructions.
export const CODEX_PERMISSIONS = [
  {value:'ask',label:'请求批准',description:'可在工作目录内改文件，默认不能联网。需要额外权限时由你批准。'},
  {value:'auto-review',label:'帮我批准',description:'可在工作目录内改文件，并可直接联网。需要额外权限时由 Codex 自动审核。'},
  {value:'full-access',label:'完全访问权限',description:'可修改本机可访问的文件并联网；不再请求 Codex 执行审批。仍受系统与组织策略限制。'}
];

export function codexPermissionSelection(raw={}) {
  const permissionMode=raw.permissionMode??'ask';
  if(!CODEX_PERMISSIONS.some(profile=>profile.value===permissionMode)||
    (raw.sandbox!==undefined&&!['read-only','workspace-write','danger-full-access'].includes(raw.sandbox)))throw new Error('权限选项无效');
  // Preserve legacy read-only conversations until an explicit permission selection.
  const legacyReadonly=raw.sandbox==='read-only'||(raw.permissionMode==null&&raw.sandbox==null);
  const sandbox=permissionMode==='full-access'?'danger-full-access':legacyReadonly?'read-only':'workspace-write';
  return {permissionMode,sandbox};
}
export function codexPermissions(options={},cwd,extraWritableRoots=[]) {
  const {permissionMode,sandbox}=codexPermissionSelection(options);
  const approvalPolicy=permissionMode==='full-access'?'never':'on-request';
  const roots=[cwd,...(Array.isArray(extraWritableRoots)?extraWritableRoots:[])].filter(Boolean);
  const sandboxPolicy=sandbox==='danger-full-access'?{type:'dangerFullAccess'}:
    sandbox==='workspace-write'?{type:'workspaceWrite',writableRoots:[...new Set(roots)],networkAccess:permissionMode==='auto-review'}:
      {type:'readOnly',networkAccess:false};
  return {sandbox,approvalPolicy,approvalsReviewer:permissionMode==='auto-review'?'auto_review':'user',sandboxPolicy};
}
