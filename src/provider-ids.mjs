// Every tool Starport can run. Kept apart from providers.mjs so storage and memory code can
// check an id without loading the tool adapters.
export const ACP_PROVIDER_IDS=Object.freeze(['grok','kimi','qwen','codebuddy','qoder','qodercn','mcode','opencode','copilot']);
export const NATIVE_CLI_IDS=Object.freeze([...ACP_PROVIDER_IDS,'zcode']);
export const PROVIDER_IDS=Object.freeze(['codex','claude','antigravity','deepseek','ollama',...NATIVE_CLI_IDS]);
// These predicates accept historical IDs. Registration belongs to an individual store.
export const isCustomAcpProviderId=id=>typeof id==='string'&&/^acp-[a-z0-9][a-z0-9-]{0,47}$/.test(id);
export const isAcpProviderId=id=>ACP_PROVIDER_IDS.includes(id)||isCustomAcpProviderId(id);
export const isNativeCliId=id=>id==='zcode'||isAcpProviderId(id);
export const isProviderId=id=>PROVIDER_IDS.includes(id)||isCustomAcpProviderId(id);
