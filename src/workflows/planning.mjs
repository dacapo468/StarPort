import '../../public/mention-syntax.js';
import { fail } from './common.mjs';
const syntax = globalThis.StarportMentionSyntax;
// Reading @-mentions and a verifier's verdict.

export const MAIN=Object.freeze({id:'main',name:'当前对话的伙伴',avatar:'伴',main:true});

// Names are matched exactly and longest first, so Chinese text after a name is never swallowed.
export function parseMentions(value,companions,{main=false,refs=[],current=null}={}){
  const source=String(value||'');
  const {hits,error}=main?syntax.scanWithCurrent(source,companions,refs,current,MAIN):syntax.scan(source,companions,refs);
  if(error)throw fail(error);
  return hits.map((hit,index)=>({companion:hit.companion,segment:source.slice(hit.end,hits[index+1]?.start??source.length).replace(/^[\s，,：:、。.;；]+/,'').trim()}));
}
export function verdict(value){
  const source=String(value||''),zh=[...source.matchAll(/验收[:：]\s*\**\s*(不通过|未通过|通过)/g)];
  if(zh.length)return zh.at(-1)[1]==='通过'?'pass':'fail';
  const en=[...source.matchAll(/VERDICT[:：]\s*(PASS|FAIL)/gi)];
  return en.length?(/pass/i.test(en.at(-1)[1])?'pass':'fail'):null;
}
