const TIE = /^(protagonist_female_)?(claude|gemini|glm|gpt|grok|hunyuan|kimi|minimax|qwen|xiaofeiyu)_tietie_c[12]$/;
const CHARACTERS = /^(claude|gemini|glm|gpt|grok|hunyuan|kimi|minimax|qwen|xiaofeiyu)_/;

export const avatarSpriteNames = Object.freeze({ chatgpt: 'gpt', deepseek: 'xiaofeiyu' });

export function companionWorldPack(avatarName) {
  const stem = avatarName.replace(/\.png$/, '');
  return 'planet-character-' + (avatarSpriteNames[stem] ?? stem);
}

export function worldAssetPack(assetId) {
  const pair = TIE.exec(assetId);
  if (pair) return 'planet-hug-' + (pair[1] ? 'female-' : 'male-') + pair[2];
  if (assetId.startsWith('protagonist_female_')) return 'planet-navigator-female';
  if (assetId.startsWith('protagonist_')) return 'planet-navigator-male';
  const character = CHARACTERS.exec(assetId);
  return character ? 'planet-character-' + character[1] : 'planet-room';
}

export const WORLD_ART_PACK_ID = /^planet-(?:room|navigator-(?:male|female)|(?:character|hug-(?:male|female))-(?:claude|gemini|glm|gpt|grok|hunyuan|kimi|minimax|qwen|xiaofeiyu))$/;
