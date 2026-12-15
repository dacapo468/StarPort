import { createInterface } from 'node:readline';

const [scenario,...args]=process.argv.slice(2);
if(args.includes('--version'))process.exit(2);
const send=value=>console.log(JSON.stringify({jsonrpc:'2.0',...value}));
const readOnlyMode='plan';
let model='bridge-small',thinking='low',mode='build',mcp=false,restored=false;
const configOptions=()=>[
  {id:'model',category:'model',currentValue:model,options:['bridge-small','bridge-large'].map(value=>({value,name:value}))},
  {id:'thought_level',category:'thought_level',currentValue:thinking,options:['low','high'].map(value=>({value,name:value}))},
  {id:'mode',category:'mode',currentValue:mode,options:['build',readOnlyMode].map(value=>({value,name:value}))}
];

createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  const reply=result=>send({id,result});
  if(method==='initialize'){
    if(scenario==='login')return send({id,error:{code:-32000,message:'Authentication required'}});
    return reply({protocolVersion:scenario==='v2'?2:1,agentInfo:{name:'fixture',version:'bridge-'+args.join('-')},
      agentCapabilities:{loadSession:true}});
  }
  if(method==='session/new'||method==='session/load'){
    restored=method==='session/load';
    mcp=params.mcpServers.length>0;
    return reply({sessionId:'bridge-session',configOptions:configOptions()});
  }
  if(method==='session/set_config_option'){
    if(params.configId==='model')model=params.value;
    if(params.configId==='thought_level')thinking=params.value;
    if(params.configId==='mode')mode=params.value;
    return reply({configOptions:configOptions()});
  }
  if(method==='session/prompt'){
    if(params.prompt[0].text.includes('HOLD TURN'))return;
    if(scenario==='refusal')return reply({stopReason:'refusal',errorMessage:'Fixture refusal'});
    const text=[scenario,args.join(','),model,thinking,mode,mcp,restored].join('|');
    send({method:'session/update',params:{sessionId:'bridge-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
    return reply({stopReason:'end_turn'});
  }
});
