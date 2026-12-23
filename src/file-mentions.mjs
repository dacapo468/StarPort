// Finds the disk paths a reply or a tool call wrote down. Nothing here touches the disk:
// the caller decides which of these really exist.
const MAX_PATH=1024,MAX_CUTS=40,MAX_STRING=20000,MAX_TOTAL=400000;
const LINK=/\]\(\s*<?((?:[^()<>\n]|\([^()\n]*\))+)>?\s*\)/g;
const CODE=/`([^`\n]+)`/g;
const QUOTED=/"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|「([^」\n]+)」/g;
const RELATIVE=/(?<![\p{L}\p{N}_.:@+\\/-])[\p{L}\p{N}_.@+-]+(?:[\\/][\p{L}\p{N}_.@+-]+)+[\\/]?/gu;
// A bare path has no closing mark, so it runs to the end of the line or the next drive letter.
const WINDOWS=/(?:(?<![a-z0-9])[a-z]:[\\/]|(?<![\w.:\\/-])\/[a-z]\/)(?:(?!(?<![a-z0-9])[a-z]:[\\/]|\s\/[a-z]\/)[^\n<>"`|*?])*/gi;
const POSIX=/(?<![\w.~:\\/-])\/[^\n<>"`|*?]+/g;
const BREAK=/[\s,;:!?'()[\]{}&，。；：！？、（）【】《》「」“”]/;
const TRAILING=/[\s.,;:!?'"()[\]{}，。；：！？、（）【】《》「」“”]+$/;

// Each result lists readings of one mention, longest first; the first one on disk is meant.
export function mentionedPaths(text,{platform=process.platform,limit=300}={}){
  const windows=platform==='win32',found=new Map();
  const source=String(text||'').replace(/https?:\/\/[^\s<>)"'`]+/gi,' ');
  const add=(value,cut=false)=>{
    if(found.size>=limit)return;
    let path=String(value||'').trim().slice(0,MAX_PATH);
    // Git Bash writes C:\work as /c/work.
    if(windows)path=path.replace(/^\/([a-z])(?=\/)/i,'$1:');
    if(!path)return;
    const readings=[path,path.replace(TRAILING,'')];
    // Prose may follow a bare path, so keep the cuts nearest its start.
    if(cut){
      const cuts=[];
      for(let index=3;index<path.length&&cuts.length<MAX_CUTS;index++)if(BREAK.test(path[index]))cuts.unshift(index);
      readings.push(...cuts.map(index=>path.slice(0,index).replace(TRAILING,'')));
    }
    const key=windows?path.toLowerCase():path;
    if(!found.has(key))found.set(key,[...new Set(readings)].filter(Boolean));
  };
  for(const match of source.matchAll(LINK))add(match[1]);
  for(const match of source.matchAll(CODE))add(match[1]);
  for(const match of source.matchAll(QUOTED)){
    const value=match.slice(1).find(Boolean);
    if(/[\\/]/.test(value))add(value);
  }
  for(const match of source.matchAll(windows?WINDOWS:POSIX))add(match[0],true);
  for(const match of source.matchAll(RELATIVE))add(match[0]);
  return [...found.values()];
}

// File bodies and prompts are not places the companion read or wrote.
const BODIES=new Set(['content','new_string','old_string','prompt']);
// The newest calls come first: deliveries are usually written last.
export function toolStrings(tools){
  const found=new Set();let total=0;
  const visit=(value,depth)=>{
    if(total>=MAX_TOTAL||depth>6)return;
    if(typeof value==='string'){
      const text=value.slice(0,MAX_STRING);
      if(!found.has(text)){found.add(text);total+=text.length;}
    }else if(Array.isArray(value))for(const item of value)visit(item,depth+1);
    else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value))if(!BODIES.has(key))visit(item,depth+1);
  };
  for(const tool of [...tools||[]].reverse())visit(tool?.input,0);
  return [...found];
}
