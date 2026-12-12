import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { locate, launcher, type Launch } from './agents/locate.js';
import type { AgentId } from './agents/types.js';
import type { McpRequest } from './protocol.js';

const exec=promisify(execFile);
export interface McpServer { name:string; state:'configured'|'connected'|'unavailable'|'disabled' }
export interface McpAuthState { agent:AgentId; name:string; busy:boolean; url?:string }
const namePattern=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
export function mcpServers(agent:AgentId,output:string):McpServer[] {
  if(agent==='codex'){
    const entries:unknown=JSON.parse(output);
    if(!Array.isArray(entries))throw new Error('Unexpected Codex MCP response.');
    return entries.slice(0,100).flatMap(row=>{
      if(!row||typeof row.name!=='string'||!namePattern.test(row.name))return[];
      return[{name:row.name,state:row.enabled===false?'disabled' as const:'configured' as const}];
    });
  }
  const rows=new Map<string,McpServer>();
  const clean=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  for(const line of clean.split('\n')){
    const match=/^([a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}):\s*(.+)$/.exec(line.replace(/^\s*\d+\.\s*/,'').replace(/^[^a-zA-Z0-9]*/,''));
    if(!match)continue;
    const state=/disabled/i.test(match[2]!)?'disabled':/disconnected|failed|error|needs auth|not connected|✗|✘/i.test(match[2]!)?'unavailable':/connected|ready|✓|✔/i.test(match[2]!)?'connected':'configured';
    rows.set(match[1]!,{name:match[1]!,state});if(rows.size>=100)break;
  }
  if(!rows.size&&clean.trim()&&!/no (?:configured )?(?:mcp )?servers|not configured|none configured/i.test(clean))throw new Error('Unsupported native MCP status format.');
  return [...rows.values()];
}
export function mcpWebUrl(raw:string):string {
  const url=new URL(raw);
  if(url.username||url.password||!(url.protocol==='https:'||(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw new Error('Use HTTPS, or HTTP on loopback for a local MCP server. URLs cannot contain user/password credentials.');
  return url.href;
}
export function mcpArguments(request:McpRequest):string[] {
  const {agent,action,name}=request;
  if(action==='list')return ['mcp','list',...(agent==='codex'?['--json']:[])];
  if(!name||!namePattern.test(name))throw new Error('Enter a server name using letters, numbers, dots, hyphens or underscores.');
  if(action==='login'){
    if(agent==='antigravity')throw new Error('Antigravity has no MCP sign-in command. Add the server with its headers, or sign in from the agy CLI.');
    return ['mcp','login',name,'--no-browser'];
  }
  // agy mcp has no scopes: its servers are always global.
  const scoped=agent==='claude'?['--scope','user']:[];
  if(action==='remove'){
    if(!request.confirmed)throw new Error('Confirm removal of this provider connection first.');
    return ['mcp','remove',...scoped,name];
  }
  if(action==='enable'||action==='disable'){
    if(agent!=='antigravity')throw new Error('Use the native provider configuration to toggle this server.');
    return ['mcp',action,name];
  }
  if(action!=='add')throw new Error('Unsupported MCP operation.');
  if(!request.confirmed)throw new Error('Review and confirm this MCP connection before adding it.');
  if(!request.target?.trim())throw new Error('Enter a command or server URL.');
  if(request.transport==='http'){
    const url=mcpWebUrl(request.target);
    return agent==='codex'?['mcp','add',name,'--url',url]:agent==='antigravity'?['mcp','add','--type','http',name,url]:['mcp','add',...scoped,'--transport','http',name,url];
  }
  if(request.transport!=='stdio'||/[\0\r\n]/.test(request.target)||request.target.startsWith('-'))throw new Error('Choose HTTP or a single executable name/path for stdio.');
  return agent==='codex'?['mcp','add',name,'--',request.target,...(request.args??[])]:['mcp','add',...scoped,name,'--',request.target,...(request.args??[])];
}
export class McpManager {
  private readonly lifetime=new AbortController();
  private working=false;private canceled=false;
  private pending:{child:ChildProcessWithoutNullStreams;agent:AgentId;name:string;authorizing:boolean;cancel():void}|undefined;
  constructor(private readonly path:(agent:AgentId)=>string,private readonly cwd:string,private readonly auth:(state:McpAuthState)=>void,private readonly resolveLaunch?: (agent:AgentId)=>Promise<Launch>){}
  config(agent:AgentId){
    if(agent==='claude'&&process.env.CLAUDE_CONFIG_DIR)throw new Error('A custom Claude configuration directory is active. Use its native CLI for advanced edits.');
    return agent==='codex'?join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml')
      :agent==='claude'?join(homedir(),'.claude.json')
      :join(homedir(),'.gemini','config','mcp_config.json');
  }
  private async launch(agent:AgentId):Promise<Launch>{if(this.resolveLaunch)return this.resolveLaunch(agent);return launcher(await locate(this.path(agent), 'Install this provider CLI before managing its MCP servers.'));}
  async list(agent:AgentId):Promise<McpServer[]>{
    const launch=await this.launch(agent);const env={...process.env};delete env.CLAUDECODE;
    try{
      const {stdout}=await exec(launch.file,[...launch.args,...mcpArguments({agent,action:'list'})],{cwd:this.cwd,env,timeout:20_000,maxBuffer:1_000_000,signal:this.lifetime.signal});
      return mcpServers(agent,stdout);
    }catch{throw new Error('Could not read '+agent+' MCP status. Check its CLI in a terminal; raw configuration/output is not forwarded to chat.');}
  }
  async change(request:McpRequest){
    if(this.working)throw new Error('Finish or cancel the current MCP operation.');
    this.working=true;this.canceled=false;
    try{await this.performChange(request);}finally{this.working=false;}
  }
  private async performChange(request:McpRequest){
    const args=mcpArguments(request);const launch=await this.launch(request.agent);
    if(this.canceled||this.lifetime.signal.aborted)throw new Error('MCP operation canceled.');
    const env={...process.env};delete env.CLAUDECODE;
    // Add may initiate native OAuth too; the same ephemeral link/callback UI handles it.
    await new Promise<void>((resolve,reject)=>{
      const child=spawn(launch.file,[...launch.args,...args],{cwd:this.cwd,env,stdio:'pipe',windowsHide:true});
      let output='';let last='';let settled=false;let cancelError:Error|undefined;let force:ReturnType<typeof setTimeout>|undefined;
      const finish=(error?:Error)=>{
        if(settled)return;settled=true;clearTimeout(timer);if(force)clearTimeout(force);this.lifetime.signal.removeEventListener('abort',abort);
        this.pending=undefined;this.auth({agent:request.agent,name:request.name!,busy:false});if(error)reject(error);else resolve();
      };
      const cancel=(error:Error)=>{
        if(settled||cancelError)return;cancelError=error;child.kill();
        force=setTimeout(()=>{child.kill('SIGKILL');},3000);force.unref();
      };
      const abort=()=>cancel(new Error('MCP operation canceled.'));
      const timer=setTimeout(()=>cancel(new Error('MCP operation timed out. Retry or use the native CLI.')),300_000);
      this.pending={child,agent:request.agent,name:request.name!,authorizing:false,cancel:abort};
      this.auth({agent:request.agent,name:request.name!,busy:true});
      this.lifetime.signal.addEventListener('abort',abort,{once:true});
      if(this.lifetime.signal.aborted)abort();
      const data=(chunk:Buffer)=>{
        if(settled||cancelError)return;
        output=(output+chunk.toString()).slice(-16_000);
        if(request.action!=='login'&&!/auth|sign.?in|login|browser/i.test(output))return;
        for(const match of output.matchAll(/https?:\/\/[^\s<>"\x1b]+/g)){
          try{const url=mcpWebUrl(match[0]);if(url!==last){last=url;if(this.pending)this.pending.authorizing=true;this.auth({agent:request.agent,name:request.name!,busy:true,url});}}catch{/* not an allowed web link */}
        }
      };
      child.stdout.on('data',data);child.stderr.on('data',data);
      child.stdin.on('error',()=>cancel(new Error('Provider authentication input closed. Retry through its native CLI.')));
      child.on('error',()=>finish(new Error('Could not launch the provider MCP command.')));
      child.on('close',code=>finish(cancelError??(code===0?undefined:new Error('The provider could not complete this MCP operation. Check its native CLI.'))));
    });
  }
  callback(agent:AgentId,value:string){
    if(this.canceled||!this.pending||!this.pending.authorizing||this.pending.agent!==agent)throw new Error('No matching MCP authentication is waiting.');
    if(/[\r\n\0]/.test(value))throw new Error('Paste one complete callback URL.');
    const url=mcpWebUrl(value);this.pending.child.stdin.write(url+'\n');
  }
  cancel(){this.canceled=true;this.pending?.cancel();}
  dispose(){this.lifetime.abort();this.cancel();}
}
