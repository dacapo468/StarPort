const legacyId=/^(.+)-(low|medium|high|xhigh|max)$/;

function tierLabel(row,tier){
  const suffix=' ('+tier+')';
  const label=row.label?.trim();
  if(label?.toLowerCase().endsWith(suffix))return label.slice(0,-suffix.length);
  return null;
}

export function antigravityModelSelection(model,{models=[],efforts=[]}={}){
  const legacy=legacyId.exec(model);
  if(!legacy)return {model};
  const [,base,effort]=legacy;
  const exact=models.find(row=>row.id===model);
  if(exact){
    // The print catalog identifies a legacy family by its shared label and distinct tier labels.
    // A model explicitly named by ACP is passed here without a print-catalog label.
    const family=tierLabel(exact,effort);
    if(!family||!models.some(row=>{
      const sibling=legacyId.exec(row.id);
      return sibling&&sibling[1]===base&&sibling[2]!==effort&&tierLabel(row,sibling[2])===family;
    }))return {model};
  }else if(!efforts.includes(effort)||!models.some(row=>row.id===base))return {model};
  return {model:base,effort};
}
