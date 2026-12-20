'use strict';
// A disposable stdio adapter. A probe can list tools and go away without
// starting or closing the owner's page. The actual offer lives in the parent.
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {registerSheetTools}=require('../../src/sheet-tools.cjs');
const {remote}=require('../../src/sheet-link.cjs');
async function main(){
  if(process.argv.length!==3)throw Error();
  const server=new McpServer({name:'reflexloop-sheet',version:'1.0.0'});
  registerSheetTools(server,remote(process.argv[2]));
  let stopped=false;
  function stop(){
    if(stopped)return;
    stopped=true;
    process.stdin.pause();
    void server.close().catch(()=>{});
  }
  for(const sig of ['SIGTERM','SIGINT'])process.once(sig,stop);
  process.stdin.once('end',stop);
  server.server.onclose=stop;
  await server.connect(new StdioServerTransport());
}
main().catch(()=>{process.exitCode=1});
