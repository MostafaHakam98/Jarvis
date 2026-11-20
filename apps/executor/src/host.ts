import { nativePowerProbe, powerReadiness } from '../../vscode/src/power-readiness.js';
import { realpathSync, statSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Agent, AgentId } from '../../vscode/src/agents/types.js';
import type { Platform, Secrets, Memento } from '../../vscode/src/platform.js';
import { JarvisPanel } from '../../vscode/src/panel.js';
import { ChatWorkspace } from '../../vscode/src/workspace.js';
import { TelegramConnection } from '../../vscode/src/connections/telegram.js';
import { DesktopSettings } from '../../desktop/src/settings.js';
import { JsonFile, memento } from '../../desktop/src/store.js';
import type { DesktopState } from '../../desktop/src/platform.js';
import { TurnWatcher } from '../../desktop/src/turns.js';
import { routineSession } from '../../desktop/src/remote/routine-session.js';
import { RemoteSpeech } from '../../desktop/src/remote/speech.js';
import { RemoteReplies, encodeVoice } from '../../desktop/src/remote/replies.js';
import { LocalSpeech } from '../../vscode/src/local-speech.js';
import { Speaker, NaturalVoice, type ReplyVoice } from '../../vscode/src/speaker.js';
import { SystemSpeech } from '../../vscode/src/system-speech.js';
import { TELEGRAM_TOKEN_ENV, TELEGRAM_TOKEN_KEY, type RemoteControlOptions } from '../../desktop/src/remote/controller.js';

interface Options {
  folder: string; data: string; resources: string;
  env?: NodeJS.ProcessEnv; ownerDirectory?: string;
  agents?(): Record<AgentId, Agent>;
  adapter?: RemoteControlOptions['adapter'];
  status?(text: string): void;
}
const inert = () => ({ dispose() {} });
/** No HTTP listener or GUI. Telegram authentication/ceilings/ownership use the existing bridge. */
export class ExecutorHost {
  readonly state: JsonFile<DesktopState>;
  readonly settings: DesktopSettings;
  readonly connection: TelegramConnection;
  private workspace: ChatWorkspace | undefined;
  private readonly speech: RemoteSpeech;
  private readonly replies: RemoteReplies;
  private folder: string;
  private watcher: { dispose(): void } | undefined;
  private retry: ReturnType<typeof setInterval> | undefined;
  private stopping = false;
  private lastStatus = '';
  private readonly secrets: Secrets;
  constructor(private readonly options: Options) {
    this.folder = realpathSync(options.folder);
    if (!statSync(this.folder).isDirectory()) throw new Error('Choose a repository folder.');
    mkdirSync(options.data, { recursive: true, mode: 0o700 });
    this.state = new JsonFile(join(options.data, 'state.json'), { global: {}, folders: {} });
    this.settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(options.data, 'settings.json'), {}));
    const env = options.env ?? process.env;
    this.secrets = {
      get: async key => key === TELEGRAM_TOKEN_KEY ? env[TELEGRAM_TOKEN_ENV] : undefined,
      store: async (key, value) => { if (key !== TELEGRAM_TOKEN_KEY || value !== env[TELEGRAM_TOKEN_ENV]) throw new Error('Executor secrets must be supplied through its private environment file.'); },
      delete: async () => { throw new Error('Remove executor credentials from its private environment file and restart it.'); }, onDidChange: inert,
    };
    const storage = join(options.data, 'resources');
    const resource = (name: string) => join(options.resources, name);
    this.speech = new RemoteSpeech(new LocalSpeech(storage, resource('speech-worker.py'), () => this.settings.get('localSpeechModel','small')), () => this.settings.get('speechLanguage',''));
    this.replies = new RemoteReplies(() => new Speaker(new NaturalVoice(storage,resource('voice-worker.py')),new SystemSpeech(resource('speak.py')),
      () => this.settings.get<ReplyVoice>('replyVoice','natural'),true,()=>this.settings.get('kokoroVoice','af_heart')),
      (wav,signal)=>encodeVoice(wav,storage,resource('encode-voice.py'),signal),()=>this.settings.get('speechLanguage',''));
    this.connection = new TelegramConnection({
      awayHost: { label: 'Jarvis executor', inspect: () => powerReadiness(nativePowerProbe({ remote: true, desktop: false, inhibited: false })),
        lifecycle: () => ({ id: 'lifecycle', label: 'Executor lifetime', level: 'warning', detail: 'Keep this executor running under its configured service and verify host sleep/power settings.' }) },
      settings:this.settings,secrets:this.secrets,state:this.state,userData:options.data,env,
      speech:this.speech,replies:this.replies,changed:()=>{void this.report();},
      openRepository:path=>this.open(path),
      routineSession:(task,path)=>{
        const data=(this.state.data.folders[path]??={});
        const scope=(data['routine.'+task.id]??={workspace:{},global:{}}) as {workspace:Record<string,unknown>;global:Record<string,unknown>};
        return routineSession(task,{...this.platform(path),workspaceState:memento(this.state,()=>scope.workspace),globalState:memento(this.state,()=>scope.global)},
          ()=>this.settings.get<string>('remoteModeCeiling','ask')==='auto'?'auto':'ask',()=>{},options.agents?.());
      },
      ...(options.adapter?{adapter:options.adapter}:{}),
    },{label:'Jarvis executor',busy:()=>!!this.workspace?.busy || !!this.workspace?.queued,...(options.ownerDirectory?{directory:options.ownerDirectory}:{})});
  }
  private platform(path:string):Platform {
    const folder=(this.state.data.folders[path]??={});
    const globalState=memento(this.state,()=>this.state.data.global);
    const workspaceState: Memento=memento(this.state,()=>folder);
    return {
      folder:{path,name:basename(path)},storage:join(this.options.data,'resources'),workStorage:this.options.data,resource:name=>join(this.options.resources,name),remote:true,
      settings:this.settings,workspaceState,globalState,secrets:this.secrets,
      post(){},onMessage:inert,onHidden:inert,async copy(){throw new Error('No clipboard on the executor.');},
      async pick(){throw new Error('This executor has no graphical picker. Configure its host directly.');},
      async chooseFiles(){return[];},async saveFile(){throw new Error('Export files from the executor host directly.');},
      async openSettings(){throw new Error('Edit the executor settings file on its host.');},
      async voiceKey(){throw new Error('Use local speech or configure credentials on the executor host.');},progress:(_,task)=>task(),
    };
  }
  private async open(path:string) {
    if(this.stopping)throw new Error('Executor is stopping.');
    if(this.workspace?.busy || this.workspace?.queued || this.connection.control.routines.busy)throw new Error('Stop active work and clear queues before switching repositories.');
    const folder=realpathSync(path);if(!statSync(folder).isDirectory())throw new Error('Repository is not a folder.');
    this.watcher?.dispose();this.workspace?.dispose();this.folder=folder;
    this.workspace=new ChatWorkspace(this.platform(folder),()=>{},()=>{},(platform,changed,canOpen)=>new JarvisPanel(platform,changed,canOpen,this.options.agents?.()));
    const turns=new TurnWatcher(event=>this.connection.control.turn(event));
    this.watcher=this.workspace.observe((id,message)=>turns.observe(id,message));
    this.connection.control.attach(this.workspace.remote,folder);
    this.state.data.global.executorFolder=folder;await this.state.save();
  }
  private async report() {
    if(this.stopping)return;
    const sheet=await this.connection.control.sheet();
    if(sheet.status!==this.lastStatus){this.lastStatus=sheet.status;this.options.status?.(sheet.status);}
  }
  async start(pair=false) {
    if(!((this.options.env??process.env)[TELEGRAM_TOKEN_ENV]?.trim()))throw new Error('Set JARVIS_TELEGRAM_BOT_TOKEN in a private environment file before starting the executor.');
    if(this.workspace || this.retry)throw new Error('Executor is already started.');
    this.stopping=false;
    const check=()=>{if(this.stopping)throw new Error('Executor startup was canceled.');};
    if(this.state.data.global.executorUnclean)this.options.status?.('Previous executor shutdown was interrupted. Inspect saved chats/checkpoints; interrupted requests are not automatically resubmitted.');
    this.state.data.global.executorUnclean=true;await this.state.save();
    await this.open(this.folder);check();
    await this.connection.control.repositories.allow(this.folder);
    check();await this.settings.update('remoteEnabled',true);check();
    // Refresh acquires ownership; it does not request a handoff from an active desktop/extension.
    await this.connection.control.refresh();check();
    if(pair){await this.connection.control.pair();const code=(await this.connection.control.sheet()).code;if(code)this.options.status?.('Pair in Telegram with /start '+code);}
    check();await this.report();check();
    this.retry=setInterval(()=>{if(!this.stopping && !this.connection.control.running)void this.connection.control.refresh().catch(error=>this.options.status?.(String(error)));},15_000);
  }
  async stop() {
    this.stopping=true;if(this.retry)clearInterval(this.retry);this.retry=undefined;
    this.connection.dispose();this.watcher?.dispose();this.workspace?.dispose();this.workspace=undefined;
    this.speech.dispose();this.replies.dispose();await this.connection.owner.disposed();
    this.state.data.global.executorUnclean=false;await this.state.save();
  }
}
