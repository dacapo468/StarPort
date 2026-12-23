import {antigravityModelSelection} from '../antigravity-model.mjs';
import {isCustomAcpProviderId} from '../provider-ids.mjs';
import {antigravityArtifactIdentity} from '../redacted-mcp.mjs';
import {steerSpecs} from './acp-steer.mjs';

// What each ACP client does differently from the shared adapter in acp.mjs.
const acpModeUri='https://agentclientprotocol.com/protocol/session-modes#';
const qoder={permissionAliases:{yolo:['yolo','bypassPermissions','bypass_permissions']}};
const custom={permissionAliases:{
  default:['default','ask','agent','build',acpModeUri+'agent','normal','standard','interactive','code'],
  acceptEdits:['acceptEdits','accept_edits','auto-edit','accept-edits'],
}};
const profiles=new Map([
  ['antigravity',{
    selectModel:antigravityModelSelection,artifactIdentity:antigravityArtifactIdentity,
    permissionAliases:{auto:['auto','default'],'accept-edits':['accept-edits','acceptEdits','auto_edit','accept_edits']},
    // agy keeps its working mode separate from the tool permission switch.
    getMode:options=>options.mode==='auto'&&options.sandbox===false?'default':options.mode,
    allowImplicitAuto:true,
  }],
  ['codebuddy',{deferredTools:true,startsWithConfig:true,contextViaLaunch:true,steer:steerSpecs.codebuddy}],
  ['qoder',qoder],
  ['qodercn',qoder],
  ['opencode',{permissionAliases:{default:['build'],build:['build'],plan:['plan']},steer:steerSpecs.opencode}],
  ['grok',{steer:steerSpecs.grok}],
  ['copilot',{
    toolPolicy:{id:'allow_all',values:['off','auto','on']},
    permissionAliases:{default:[acpModeUri+'agent','default','agent'],agent:[acpModeUri+'agent','agent'],
      autopilot:[acpModeUri+'autopilot','autopilot'],plan:[acpModeUri+'plan','plan']},
  }],
]);

export const acpProfile=provider=>profiles.get(provider)??(isCustomAcpProviderId(provider)?custom:undefined);
