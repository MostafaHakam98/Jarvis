import type { AgentId } from './agents/types.js';
import type { ClientMessage, McpRequest } from './protocol.js';
import type { McpAuthState, McpServer } from './mcp-manager.js';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const item=document.createElement(tag);item.textContent=text;return item;};
export class McpView {
  readonly body=node('div');
  private readonly agent=node('select');
  private readonly rows=node('div');
  private readonly status=node('p');
  private readonly auth=node('section');
  private authBusy=false;
  private mutationButtons:HTMLButtonElement[]=[];
  constructor(private readonly post:(message:ClientMessage)=>void,initial:AgentId){
    this.body.className='checkpointBody mcpBody';
    this.body.append(node('p','Provider CLIs own these connections and credentials. User-scoped add/remove is supported; project/managed entries may require native configuration. Finish active work before changing connections.'));
    for(const id of ['claude','codex','antigravity']){const option=node('option',id);option.value=id;this.agent.append(option);}
    this.agent.value=initial;this.agent.setAttribute('aria-label','MCP provider');
    this.agent.addEventListener('change',()=>{this.rows.replaceChildren();this.send({action:'list'});});
    this.body.append(this.agent,this.button('Refresh',()=>this.send({action:'list'})),this.button('Reload provider connections',()=>this.send({action:'reload'}),true),
      this.button('Open provider config',()=>this.send({action:'config'})),this.status,this.rows,this.auth);
    this.auth.hidden=true;
    const form=node('section');form.className='mcpAdd';form.append(node('h3','Add user connection'));
    const name=node('input');name.placeholder='Server name';name.setAttribute('aria-label','MCP server name');
    const transport=node('select');transport.setAttribute('aria-label','MCP transport');
    for(const value of ['http','stdio']){const option=node('option',value==='http'?'HTTP server':'Local command (stdio)');option.value=value;transport.append(option);}
    const target=node('input');target.placeholder='https://service.example/mcp';target.setAttribute('aria-label','MCP URL or command');
    const args=node('textarea');args.placeholder='One command argument per line';args.setAttribute('aria-label','MCP command arguments');args.hidden=true;
    transport.addEventListener('change',()=>{args.hidden=transport.value!=='stdio';target.placeholder=transport.value==='stdio'?'npx or an executable path':'https://service.example/mcp';});
    const add=this.button('Add connection',()=>{
      const server=name.value.trim();const values=args.value.split('\n').filter(Boolean);
      if(!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(server)||!target.value.trim()){this.status.textContent='Enter a valid server name and a URL or command.';return;}
      if(values.length>30||values.some(value=>value.length>2000)){this.status.textContent='Use at most 30 command arguments, each up to 2,000 characters.';return;}
      this.send({action:'add',name:server,transport:transport.value as 'http'|'stdio',target:target.value.trim(),
        ...(transport.value==='stdio'?{args:values}:{}),confirmed:true});
    },true);
    form.append(name,transport,target,args,add,node('p','Use native CLI/configuration for secret headers, environment variables and advanced options. Adding a server can start its native OAuth flow.'));
    this.body.append(form);this.send({action:'list'});
  }
  private current(){return this.agent.value as AgentId;}
  private send(request:Omit<McpRequest,'agent'>){this.post({type:'mcp',request:{agent:this.current(),...request}});}
  private button(label:string,action:()=>void,mutation=false){const button=node('button',label);button.className='secondary';button.addEventListener('click',action);if(mutation){button.disabled=this.authBusy;this.mutationButtons.push(button);}return button;}
  result(agent:AgentId,servers:McpServer[],error?:string){
    if(agent!==this.current())return;
    this.status.textContent=error??(servers.length?'Configured tool connections':'No configured connections reported by this provider.');
    if(error)return;
    this.rows.replaceChildren();this.mutationButtons=this.mutationButtons.filter(button=>this.body.contains(button));
    for(const server of servers){
      const row=node('div');row.className='mcpServer';row.append(node('strong',server.name),node('span',server.state));
      if(agent!=='antigravity')row.append(this.button('Authenticate '+server.name,()=>this.send({action:'login',name:server.name}),true));
      if(agent==='antigravity')row.append(this.button((server.state==='disabled'?'Enable ':'Disable ')+server.name,()=>this.send({action:server.state==='disabled'?'enable':'disable',name:server.name}),true));
      let confirmed=false;
      const remove=this.button('Remove '+server.name,()=>{
        if(!confirmed){confirmed=true;remove.textContent='Confirm remove '+server.name;return;}
        this.send({action:'remove',name:server.name,confirmed:true});
      },true);
      row.append(remove);this.rows.append(row);
    }
    if(agent==='antigravity')this.rows.append(node('p','Antigravity has no MCP sign-in command. Use headers when adding a server, or sign in from the agy CLI.'));
  }
  authentication(state:McpAuthState){
    if(state.agent!==this.current())return;
    this.authBusy=state.busy;this.agent.disabled=state.busy;
    for(const button of this.mutationButtons)button.disabled=state.busy;
    this.auth.hidden=!state.busy;this.auth.replaceChildren();
    if(!state.busy)return;
    this.auth.append(node('p','Native MCP operation in progress: '+state.name));
    if(state.url){
      this.auth.append(this.button('Continue authentication in browser',()=>this.post({type:'openExternal',url:state.url!})));
      const callback=node('input');callback.type='password';callback.required=true;callback.maxLength=16000;callback.autocomplete='off';callback.spellcheck=false;callback.setAttribute('aria-label','MCP callback URL');callback.placeholder='Paste the complete callback URL after sign-in';
      this.auth.append(callback,this.button('Submit callback URL',()=>{if(!callback.reportValidity())return;const value=callback.value;callback.value='';this.send({action:'callback',callback:value});}));
    }
    this.auth.append(this.button('Cancel MCP operation',()=>this.send({action:'cancel'})));
  }
  close(){if(this.authBusy)this.send({action:'cancel'});}
}
