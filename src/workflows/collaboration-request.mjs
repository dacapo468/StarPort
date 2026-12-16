import { BUILTIN_COLLAB_IDS, builtinCollaboration } from './collab.mjs';

const normalize = value => value.normalize('NFKC').toLowerCase()
  .replace(/[\x01-\x04]/g, ' ').replace(/[^\S\r\n]+/g, ' ').trim();
const reviewName = normalize(builtinCollaboration('builtin_review').name);
const architectureNames = new Set([
  ...BUILTIN_COLLAB_IDS.flatMap(id => {
    const { name, nameEn } = builtinCollaboration(id);
    return [name, nameEn];
  }),
  '伙计们！出动！',
].flatMap(name => [normalize(name), normalize(name).replace(/!$/, '')]));

// Mark literal names and opaque quotes before splitting on punctuation.
const person = '\x01', architecture = '\x02', quote = '\x03', reviewRequest = '\x04';
const quotes = /「([^」]*)」|『([^』]*)』|“([^”]*)”|‘([^’]*)’|"([^"\r\n]*)"|(?<![\p{L}\p{N}])'([^'\r\n]*)'|(?:\x60+)([^\x60\r\n]+)(?:\x60+)/u;
function markTargets(input, names) {
  const people = new Set(['Claude', 'Gemini', 'GPT', 'Codex', 'Sol', 'Kimi', 'DeepSeek', ...names]
    .filter(name => typeof name === 'string' && name.trim()).map(normalize));
  const literals = [...new Set([...architectureNames, ...people])]
    .sort((a, b) => b.length - a.length).map(name => {
      const left = /^[a-z0-9_]/.test(name) ? '(?<![a-z0-9_])' : '';
      const right = /[a-z0-9_]$/.test(name) ? '(?![a-z0-9_]|[-.][a-z0-9])' : '';
      return left + RegExp.escape(name) + right;
    });
  const tokens = new RegExp([quotes.source, ...literals].join('|'), 'gu');
  return input.replace(tokens, (match, ...groups) => {
    const quoted = groups.slice(0, -2).find(group => group !== undefined);
    const name = quoted === undefined ? match : normalize(quoted);
    // The review architecture's title also reads as a request when unquoted.
    if (name === reviewName && quoted === undefined) return reviewRequest;
    if (architectureNames.has(name)) return architecture;
    if (people.has(name)) return person;
    return quote;
  });
}

const zhPerson = String.raw`(?:${person}|(?:一[个位名]|[两几][个位名]|个|任何|其他|别的|另外|另一[个位名]|合适的)*\s*(?:伙伴|子代理|智能体|行动席)|(?:其他|另一[个位名])\s*模型)`;
const zhTemplate = /协作(?:架构|模板)/u.source;
const namedArchitecture = `[${architecture}${reviewRequest}]`;
const zhArchitecture = String.raw`(?:${namedArchitecture}|(?:一[个套种]|[个套种]|合适的|适合的)*\s*${zhTemplate}(?:\s*[${architecture}${reviewRequest}${person}${quote}])?|[${person}${quote}]\s*${zhTemplate}|普通委派(?:流程)?)`;
const zhWork = /^(?:(?:的\s*)?(?:档位|席位)\s*)?(?:$|吧$|好了$|(?:也|再)?\s*(?:来|去|一起|共同|独立|并行|协作|合作|帮|参与|负责|完成|复核|复查|复算|审查|检查|实现|做|算|看|分析|验证|执行|处理|接手|解决|(?:和|跟|与)[你我]))/u;
const zhActorAction = /(?:请\s*)?(?:调用|请来|邀请|让|找|叫|带上?|安排|组织|拉|交给|委派给|交由|和|跟|与)|请/u.source;
const zhSelection = /(?:请\s*)?(?:调用|挑选|选(?:择|用)?|启用|启动|发起|采用|使用|按|用|走|切换到)/u.source;
const zhChoiceTarget = String.raw`(?:${zhArchitecture}|${zhPerson})`;
const zhActorOrder = new RegExp(String.raw`^(?:${zhActorAction})\s*${zhPerson}`, 'u');
const zhSelectionOrder = new RegExp(String.raw`^${zhSelection}\s*${zhChoiceTarget}(?:\s*或(?:者)?\s*${zhChoiceTarget})?`, 'u');
const zhGroupOrder = /^(?:请\s*)?(?:组织\s*团队|选(?:择)?人(?=\s*(?:一起|共同|并行|协作|合作)))/u;
const zhDirectOrder = new RegExp(String.raw`^(?:请\s*)?(?:${reviewRequest}|多伙伴\s*协作|(?:一起\s*)?协作(?=\s*(?:完成|处理|解决|实现|做))|互相(?=\s*(?:检查|复核|审查|复查|验证)))`, 'u');
const zhNamedGear = new RegExp(String.raw`^${person}(?:\s*的\s*${person}\s*档位)?\s*`, 'u');
const enPerson = String.raw`(?:${person}|(?:(?:an?|any|another|other|some|a few|one or more|two|several|the|same)\s+)*(?:companions?|agents?|subagents?|teammates?|models?|team)\b)`;
const enArchitecture = String.raw`(?:${namedArchitecture}|(?:(?:an?|the|any|suitable|appropriate)\s+)*collaboration\s+(?:architecture|template|workflow)\b)`;
const enActorAction = /ask|bring in|invite|call(?: in)?|involve|recruit|find|delegate(?: it| this| the task| (?:the )?work)? to|work with|collaborate with|hand (?:it|this) (?:off )?to/u.source;
const enOrder = new RegExp(String.raw`^(?:(?:${enActorAction})\s+${enPerson}|(?:use|run|start|launch|pick|choose)\s+(?:${enArchitecture}|${person}))(?=\s*(?:$|(?:to|for|on|with|as|and|too|also|please)\b))`, 'u');
const enHave = new RegExp(String.raw`^(?:have|let)\s+${enPerson}\s+(?:help|review|check|audit|work|implement|test|handle|take over)\b`, 'u');
const zhLead = /^(?:(?:这次|这回|现在|接下来|先|再|麻烦|请你们?|你们?|帮我|自己|自行|自主|直接|也|(?:请|可以)(?=\s*(?:自己|自行|自主)))\s*)+/u;
const enLead = /^(?:(?:please|then|now|first|you may|you can)\s+)+/u;
const politeQuestion = /^(?:请问\s*|(?:你\s*)?(?:能不能|可不可以|能否|能|可以)\s*(?=请|让|找|叫|调用|用)|(?:could|can|would|will) you\s+)/u;
const mention = /^(?:(?:请|帮我|麻烦)?\s*(?:翻译|解释|介绍|说明|举(?:个|一个)?例|例如|比如|示例|假设|如果|原文|引用)|(?:please\s+)?(?:for example|example|translate|explain|suppose|if|quote)\b)/u;
const inquiry = /^(?:为什么|怎么|如何|什么是|哪些|有没有|我(?:想知道|想问|能|可不可以|可以|该))|(?:是什么意思|是什么|怎么用|怎么做|如何使用)\s*$|^(?:why|how|what|which|whether|can i|may i|should i)\b/u;
const negation = /^(?:请\s*)?(?:不要|不用|别|禁止|无需|不必|不许|不需要|不能)\s*|^(?:please\s+)?(?:do not|don['’]t|never|without|no)\s+/u;
const zhDelegatedTask = /^(?:请\s*)?把[^:]{1,40}?(?=交给|委派给|交由)/u;
const zhDelegationChoice = /^(?:请\s*)?决定\s*(?:是否|要不要)\s*/u;

function isOrder(clause) {
  clause = clause.replace(zhDelegationChoice, '').replace(zhDelegatedTask, '');
  const chinese = clause.match(zhSelectionOrder) ?? clause.match(zhActorOrder)
    ?? clause.match(zhGroupOrder) ?? clause.match(zhDirectOrder);
  if (chinese) {
    const tail = clause.slice(chinese[0].length).trimStart();
    return zhWork.test(tail.replace(zhNamedGear, ''));
  }
  return enOrder.test(clause) || enHave.test(clause);
}

export function requestsCollaboration(input, names = []) {
  if (typeof input !== 'string') return false;
  const prose = input.replace(/^[ \t]*(```+|~~~+)[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, '\n')
    .replace(/^[ \t]*>.*$/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '');
  const marked = markTargets(normalize(prose), names).replace(/\be\.g\./g, 'for example')
    .replace(/:[ \t]*\r?\n[ \t]*/g, ': ');
  let requested = false;
  for (const [, text, ending] of marked.matchAll(/([^.!?。;\r\n]+)([.!?。;]*)/g)) {
    const sentence = text.trim();
    if (mention.test(sentence) || inquiry.test(sentence)) continue;
    for (const part of sentence.split(/[,、]|但是?|\bbut\b/u)) {
      let clause = part.trim().replace(zhLead, '').replace(enLead, '');
      if (mention.test(clause)) break;
      const polite = politeQuestion.test(clause);
      clause = clause.replace(politeQuestion, '').replace(zhLead, '').replace(enLead, '');
      const negative = clause.match(negation);
      if (negative) {
        const rest = clause.slice(negative[0].length).replace(zhLead, '').replace(enLead, '');
        if (isOrder(rest) || /^(?:协作|找人|叫人|collaborat\w*\b|delegat\w*\b|(?:other )?(?:agents?|companions?)\b)/u.test(rest)) return false;
      }
      const question = ending.includes('?') || /[吗么]$/u.test(clause);
      if (!inquiry.test(clause) && (!question || polite || /(?:可以吗|好吗|行吗)$/.test(clause)) && isOrder(clause)) requested = true;
    }
  }
  return requested;
}
