import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {contextMcpServer} from '../src/context-mcp.mjs';

const url=new URL(process.env.STARPORT_CONTEXT_URL||'');
const key=process.env.STARPORT_CONTEXT_TOKEN;
if(url.hostname!=='127.0.0.1'||url.protocol!=='http:'||url.pathname!=='/tool'||!key)throw Error('Missing Starport turn tools');
async function bridge(body,timeout){
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Starport-Context':key},
    body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Starport tool request failed');
  return result;
}
const definitions=await bridge({list:true},10000);
const server=contextMcpServer({definitions,callContent:(name,args)=>bridge({name,arguments:args,mcpContent:true},660000)});
await server.connect(new StdioServerTransport());
