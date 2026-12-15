import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';

// Every transport uses the same turn-scoped host for authorization and tool execution.
export function contextMcpServer(host){
  const server=new Server({name:'starport_context',version:'1.0.0'},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:host.definitions}));
  server.setRequestHandler(CallToolRequestSchema,async({params:{name,arguments:args}})=>{
    try{return {content:[{type:'text',text:JSON.stringify(await host.call(name,args??{}))}]};}
    catch(error){return {isError:true,content:[{type:'text',text:error.message}]};}
  });
  return server;
}
