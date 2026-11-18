import { emptyCatalog, selectedSkills, checkOptions } from './composer-options.js';
import type { AgentCatalog, RunOptions, Effort } from './agents/types.js';
import { join } from 'node:path';
import { HistoryStore, importHistory } from './history.js';
import { realpathSync } from 'node:fs';
import { ActionFailure } from '@jarvis/audio/errors';
import { Chat, type ChatMemory, type ConversationRef, type RemoteRequest } from './chat.js';
import { ClaudeAgent } from './agents/claude.js';
import { CodexAgent } from './agents/codex.js';
import { GeminiAgent } from './agents/gemini.js';
import { AGENT_IDS } from './agents/types.js';
import type { Agent, AgentId, Mode } from './agents/types.js';
import { ClientMessageSchema, type ClientMessage, type HostMessage, type ViewState } from './protocol.js';
import { Voice } from './voice.js';
import { LocalSpeech } from './local-speech.js';
import { imageInput, attachPickedFiles, attachmentBytes, type PickedFile } from './attachments.js';
import { SystemSpeech } from './system-speech.js';
import { NaturalVoice, Speaker, type ReplyVoice } from './speaker.js';
import { AgentRefiner, type RefineMode, type RefineSettings } from './refine.js';
import type { Disposable, Platform } from './platform.js';
import { localTarget } from './links.js';
import type { Attachment } from './chat.js';

const ago = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`;
};

/** Everything behind one Jarvis view: the agents, the conversation, voice input and editor context. Shared by VS Code and the desktop app. */
export class JarvisPanel {
  private ready = false;
  private attaching = 0;
  private readonly queue: HostMessage[] = [];
  private readonly observers = new Set<(message: HostMessage) => void>();
  private readonly chat: Chat | undefined;
  private readonly voice: Voice;
  private readonly agents: Record<AgentId, Agent>;
  private readonly health: ViewState['agents'] = { claude: { ready: false }, codex: { ready: false }, gemini: { ready: false } };
  private readonly disposables: Disposable[] = [];
  private readonly folder: Platform['folder'];
  private readonly cwd: string;
  private readonly speaker: Speaker;
  private hostAudio = false;
  private readonly refiner: AgentRefiner;
  private readonly history: HistoryStore;
  private catalogs: Record<AgentId, AgentCatalog> = { claude: emptyCatalog(), codex: emptyCatalog(), gemini: emptyCatalog() };
  private catalogLoading = false;
  private catalogWork: Promise<void> | undefined;
  private authentication: AbortController | undefined;
  private healthGeneration = 0;
  private lastArchive: string | undefined;

  constructor(private readonly platform: Platform, private readonly busyChanged: (busy: boolean, recording: boolean) => void = () => {},
    private readonly canOpen: (agent: AgentId, id: string) => boolean = () => true, agents?: Record<AgentId, Agent>) {
    const config = platform.settings;
    this.folder = platform.folder;
    const resource = (name: string) => platform.resource(name);
    this.speaker = new Speaker(NaturalVoice.acquire(platform.storage, resource('voice-worker.py')), new SystemSpeech(resource('speak.py')),
      () => config.get<ReplyVoice>('replyVoice', 'natural'), platform.remote, () => config.get('kokoroVoice', 'af_heart'));
    void this.speaker.canPlay().then(value => { this.hostAudio = value; this.update(); });
    this.cwd = this.folder ? realpathSync(this.folder.path) : '';
    this.history = new HistoryStore(join(platform.storage, 'chats'), this.cwd, text => this.post({ type: 'toast', text }));
    this.agents = agents ?? {
      claude: new ClaudeAgent(() => config.get('claudePath', '') || 'claude', () => config.get('claudeModel', '')),
      gemini: new GeminiAgent(() => config.get('geminiPath', '') || 'gemini', () => config.get('geminiModel', '')),
      codex: new CodexAgent(() => config.get('codexPath', '') || 'codex', () => config.get('codexModel', ''), undefined, this.cwd || undefined),
    };
    this.refiner = new AgentRefiner(this.agents, (): RefineSettings => ({
      mode: config.get<RefineMode>('refinePrompts', 'auto'), agent: config.get<RefineSettings['agent']>('refineWith', 'claude'), model: config.get('refineModel', ''), provider: config.get('refineProvider', '') }));
    const memoryKey = (agent: AgentId) => `saycraft.conversation.${agent}`;
    const memory: ChatMemory = {
      conversation: agent => { const value = platform.workspaceState.get<ConversationRef>(memoryKey(agent)); return value && this.canOpen(agent, value.id) ? value : undefined; },
      remember: (agent, conversation) => void platform.workspaceState.update(memoryKey(agent), conversation),
    };
    if (this.folder) {
      this.chat = new Chat(this.agents, this.cwd, memory, patch => { this.post(patch); this.observed(patch); this.saveHistory(); if (patch.type === 'state') this.update(); },
        platform.workspaceState.get<AgentId>('saycraft.agent', 'claude'), platform.globalState.get<Mode>('saycraft.mode', 'ask'), this.refiner, this.folder.name, () => this.execution(this.chat?.state.agent ?? 'claude'));
    }
    this.voice = new Voice(platform.secrets, config, new LocalSpeech(platform.storage, resource('speech-worker.py'), () => config.get('localSpeechModel', 'small')), {
      changed: () => this.update(),
      capture: action => this.post({ type: 'capture', action }),
      transcript: text => this.post({ type: 'transcript', text, send: this.autoSend }),
      problem: text => this.post({ type: 'toast', text }),
      level: value => this.post({ type: 'level', value }),
      progress: (title, task, cancel) => platform.progress(title, task, cancel),
    });
    // Voice starts on demand; several open text chats should not each load a Whisper model.

    this.disposables.push(
      platform.onMessage(raw => void this.receive(raw)),
      platform.onHidden(() => { this.voice.cancel(); this.speaker.stop(); }),
      config.onDidChange(affects => {
        if (['claudePath', 'codexPath', 'geminiPath'].some(affects)) { void this.checkAgents(); void this.refreshCatalog(); }
        else this.update();
      }),
      platform.secrets.onDidChange(() => void this.voice.refreshKey()),
    );
    void this.checkAgents();
    if (this.folder) void this.refreshCatalog();
    const last = platform.workspaceState.get<string>('saycraft.archive');
    const saved = last ? this.history.get(last) : undefined;
    if (saved && this.chat && (!saved.conversation || this.canOpen(saved.agent, saved.conversation.id))) this.chat.restore(saved); else void this.chat?.open();
  }

  private get autoSend() { return this.platform.globalState.get('saycraft.autoSend', true); }

  // Commands from the editor, status bar and keyboard shortcut.
  toggleVoice() { void this.run(() => this.voice.toggle()); }
  attach(kind: 'selection' | 'file') { void this.run(async () => this.attachFrom(kind)); }
  newConversation() { void this.run(async () => this.chat?.select(undefined)); }
  pickConversation() { void this.run(() => this.pick()); }
  focusComposer() { this.post({ type: 'focus' }); }
  get transcript() { return this.chat?.transcript ?? []; }
  get busy() { return !!this.chat?.state.busy; }
  get queued() { return this.chat?.state.queue?.length ?? 0; }
  /** Remote controls must not depend on an iframe having painted its first view state. */
  get remoteState() { return this.chat?.state; }
  /** Queued requests that start without the user. A paused queue waits for Resume. */
  get queueRunning() { return !!this.queued && !this.chat?.state.queuePaused; }
  holdQueue() { this.chat?.holdQueue(); }
  get archiveId() { return this.chat?.snapshot.id; }
  get session() { return this.chat?.state.conversation?.id ? { agent: this.chat.state.agent, id: this.chat.state.conversation.id } : undefined; }

  private async receive(raw: unknown) {
    const parsed = ClientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      if (raw && typeof raw === 'object' && 'type' in raw && (raw.type === 'file' || raw.type === 'image')) {
        const name = 'name' in raw && typeof raw.name === 'string' ? raw.name.slice(0, 200) : 'File';
        this.post({ type: 'toast', text: `${name}: Invalid file name or attachment data.`, attachment: true });
      }
      return;
    }
    await this.run(() => this.handle(parsed.data));
  }
  /** Handles one message from the view. Public so the in-editor smoke test can drive it. */
  async handle(message: ClientMessage): Promise<void> {
    const chat = this.chat;
    switch (message.type) {
      case 'account': return this.account(message);
      case 'refreshConnection':
        if (this.busy || this.queueRunning) throw new ActionFailure('Finish active and queued requests before refreshing account connections.');
        for (const agent of Object.values(this.agents)) agent.resetConnection?.();
        await this.checkAgents(); await this.catalogWork; return this.refreshCatalog();
      case 'ready':
        this.ready = true;
        this.post({ type: 'view', state: this.state() });
        if (chat) this.post({ type: 'entries', entries: chat.transcript });
        for (const queued of this.queue.splice(0)) this.platform.post(queued);
        return;
      case 'mic': return this.voice.toggle();
      case 'cancelVoice': return this.voice.cancel();
      case 'audio': return this.voice.receive(Buffer.from(message.base64, 'base64'), message.mimeType);
      case 'captureFailed': return this.voice.failed(message.reason);
      case 'voiceKey': await this.platform.voiceKey(); return this.voice.refreshKey();
      case 'autoSend': await this.platform.globalState.update('saycraft.autoSend', message.value); return this.update();
      case 'refine': await this.platform.settings.update('refinePrompts', message.mode); return this.update();
      case 'refreshCatalog': return this.refreshCatalog();
      case 'subagents': {
        if (chat?.state.agent === 'gemini') throw new ActionFailure('Gemini ACP does not expose subagent controls in Jarvis.');
        await this.platform.workspaceState.update('saycraft.subagents', message.mode);
        this.update(); return;
      }
      case 'executionOptions': {
        checkOptions(this.catalogs[message.agent], message.provider, message.model, message.effort);
        if (message.agent === 'claude' && message.provider) throw new ActionFailure('Claude uses its existing configured provider. Configure its gateway in Claude Code first.');
        if (message.activate && chat && message.agent !== chat.state.agent) { await chat.setAgent(message.agent); await this.platform.workspaceState.update('saycraft.agent', message.agent); }
        await this.platform.settings.update(`${message.agent}Model`, message.model);
        await this.platform.settings.update(`${message.agent}Effort`, message.effort);
        if (message.agent === 'codex') await this.platform.settings.update('codexProvider', message.provider);
        this.update(); return;
      }
      case 'enhancerOptions': {
        const agent = message.agent === 'same' ? chat?.state.agent ?? 'claude' : message.agent;
        if (agent === 'gemini') throw new ActionFailure('Choose Claude or Codex for prompt enhancement. Gemini ACP does not provide a tool-free enhancement request.');
        checkOptions(this.catalogs[agent], message.provider, message.model, '');
        if (agent === 'claude' && message.provider) throw new ActionFailure('Claude uses its existing configured provider.');
        await this.platform.settings.update('refineWith', message.agent);
        await this.platform.settings.update('refineModel', message.model);
        await this.platform.settings.update('refineProvider', message.provider);
        this.update(); return;
      }
      case 'settings': return this.platform.openSettings();
      case 'copy': await this.platform.copy(message.text); this.post({ type: 'toast', text: 'Copied.' }); return;
      case 'openExternal': return this.platform.openExternal?.(message.url);
      case 'openFile': {
        if (!this.platform.openFile) throw new ActionFailure('This view cannot open files.');
        return this.platform.openFile(await localTarget(message.path, this.cwd || process.cwd()));
      }
      case 'speak':
        try {
          if (this.hostAudio) {
            await this.speaker.speak(message.text, message.language, {
              part: (text, envelope) => this.post({ type: 'speaking', id: message.id, text, envelope }),
              notice: text => this.post({ type: 'toast', text }),
            });
            this.post({ type: 'speech', id: message.id, done: true });
          } else this.post({ type: 'speech', id: message.id, base64: await this.speaker.renderAll(message.text, message.language) });
        } catch (error) { this.post({ type: 'speech', id: message.id, error: error instanceof Error ? error.message : 'Speech output failed.' }); }
        return;
      case 'cancelSpeech': return this.speaker.stop();
      case 'warmVoice': this.voice.warm(); void this.speaker.warm(); return;
    }
    if (!chat) throw new ActionFailure('Open a folder first. Jarvis works inside a workspace folder.');
    switch (message.type) {
      case 'send': return chat.send(message.text, message.voice, { skills: selectedSkills(message.text, this.catalogs[chat.state.agent].skills, message.skill) });
      case 'stop': return chat.stop();
      case 'removeQueued': return chat.removeQueued(message.id);
      case 'forceQueued': return chat.forceQueued(message.id);
      case 'editQueued': return chat.editQueued(message.id);
      case 'saveQueued': return chat.saveQueued(message.id, message.text);
      case 'cancelQueued': return chat.cancelQueued(message.id);
      case 'resumeQueue': return chat.resumeQueue();
      case 'answer': return chat.answer(message.id, message.answer);
      case 'agent': await chat.setAgent(message.agent); return this.platform.workspaceState.update('saycraft.agent', message.agent);
      case 'mode': await this.platform.globalState.update('saycraft.mode', message.mode); return chat.setMode(message.mode);
      case 'pickConversation': return this.pick();
      case 'newConversation': return chat.select(undefined);
      case 'attach': return this.attachFrom(message.kind, message.queued);
      case 'file': {
        let file: PickedFile;
        try { file = { name: message.name, bytes: attachmentBytes(message.base64) }; }
        catch (error) { file = { name: message.name, error: error instanceof Error ? error.message : String(error) }; }
        const errors = attachPickedFiles([file], this.attacher(message.queued));
        if (errors.length) this.post({ type: 'toast', text: errors.join('\n'), attachment: true });
        return;
      }
      case 'history': return this.showHistory();
      case 'loadEarlier': return chat.loadEarlier();
      case 'importHistory': {
        if (chat.state.busy || chat.state.queue?.length) throw new ActionFailure('Finish or remove queued requests before importing history.');
        const files = await this.platform.chooseFiles('history');
        const imported = files.map(file => {
          if ('error' in file) throw new ActionFailure(`${file.name}: ${file.error}`);
          return importHistory(file.bytes, this.cwd, file.name);
        });
        for (const value of imported) this.history.save(value);
        this.history.flush(); this.showHistory(); return;
      }
      case 'importNative': return this.importNative(message.agent);
      case 'openHistory': {
        const value = this.history.get(message.id);
        if (!value) throw new ActionFailure('This chat archive could not be read.');
        if (value.conversation && !this.canOpen(value.agent, value.conversation.id)) return;
        chat.restore(value);
        await this.platform.workspaceState.update('saycraft.agent', value.agent); return;
      }
      case 'exportHistory': {
        const value = this.history.get(message.id);
        if (!value) throw new ActionFailure('This chat archive could not be read.');
        await this.platform.saveFile(`Jarvis-${value.id.slice(0, 12)}.json`, Buffer.from(JSON.stringify(value, null, 2))); return;
      }
      case 'image': return this.attacher(message.queued)({ id: crypto.randomUUID().slice(0, 8), label: message.name, content: '', image: imageInput(message.base64, message.mimeType) });
      case 'detach': return message.queued ? chat.detachQueued(message.queued, message.id) : chat.detach(message.id);
    }
  }

  private async pick() {
    const chat = this.chat;
    if (!chat) throw new ActionFailure('Open a folder first.');
    const agent = this.agents[chat.state.agent];
    await agent.check();
    const chosen = await this.platform.pick<ConversationRef | undefined>({
      title: `${agent.label} conversations in ${this.folder?.name}`,
      placeholder: 'Continue a conversation, or start a new one',
      first: { label: 'New conversation', value: undefined },
      load: async () => {
        try {
          const conversations = await agent.list(this.cwd);
          return { items: conversations.map(item => ({ label: item.title, description: ago(item.updatedAt), value: { id: item.id, title: item.title } })),
            ...(conversations.length ? {} : { placeholder: `No ${agent.label} conversations in this folder yet. Start a new one.` }) };
        } catch (error) {
          return { items: [], placeholder: error instanceof Error ? error.message : 'Could not list conversations.' };
        }
      },
    });
    if (chosen && (!chosen.value || this.canOpen(chat.state.agent, chosen.value.id))) await chat.select(chosen.value);
  }

  private async account(message: Extract<ClientMessage, { type: 'account' }>) {
    if (message.action === 'cancel') { this.authentication?.abort(); return; }
    if (this.authentication) throw new ActionFailure('Finish or cancel the current account change first.');
    // A paused queue (for example after a usage limit) may change accounts: switching accounts is how people get past a limit.
    if (this.busy || this.queueRunning) throw new ActionFailure('Stop active work and finish or remove queued requests before changing accounts.');
    this.holdQueue();
    const agent = this.agents[message.agent];
    const controller = new AbortController(); this.authentication = controller;
    const state = { agent: message.agent, busy: true, action: message.action };
    this.post({ type: 'account', state });
    try {
      if (message.action === 'login') {
        if (!agent.login) throw new ActionFailure('This agent does not support sign-in from Jarvis.');
        await agent.login({ signal: controller.signal, link: url => this.post({ type: 'account', state: { ...state, url } }) });
      } else {
        if (!agent.logout) throw new ActionFailure('This agent does not support sign-out from Jarvis.');
        await agent.logout();
      }
      this.post({ type: 'account', state: { ...state, busy: false } });
    } catch (error) {
      this.post({ type: 'account', state: { ...state, busy: false, error: controller.signal.aborted ? 'Sign-in cancelled.' : error instanceof Error ? error.message : 'Account change failed.' } });
    } finally { this.authentication = undefined; }
  }

  /** Where a new attachment goes: the composer, or the queued request being edited. */
  private attacher(queued?: string): (attachment: Attachment) => void {
    const chat = this.chat!;
    return queued ? attachment => chat.attachQueued(queued, attachment) : attachment => chat.attach(attachment);
  }
  private async attachFrom(kind: 'selection' | 'file' | 'browse', queued?: string) {
    if (!this.chat) throw new ActionFailure('Open a folder first.');
    if (kind === 'browse') {
      this.attaching++; this.post({ type: 'attaching', active: true });
      try {
        const errors = attachPickedFiles(await this.platform.chooseFiles(), this.attacher(queued));
        if (errors.length) this.post({ type: 'toast', text: errors.join('\n'), attachment: true });
      } finally { this.attaching--; this.post({ type: 'attaching', active: this.attaching > 0 }); }
      return;
    }
    if (!this.platform.editor) throw new ActionFailure('Use the paperclip to attach files.');
    const editor = this.platform.editor();
    if (!editor) throw new ActionFailure('Open a file in the editor first.');
    const { path } = editor;
    if (kind === 'file') {
      this.attacher(queued)({ id: crypto.randomUUID().slice(0, 8), label: path, content: `Attached file: ${path}` });
      return;
    }
    const selection = editor.selection;
    if (!selection) throw new ActionFailure('Select some code in the editor first.');
    if (selection.text.length > 32_000) throw new ActionFailure('That selection is too large. Attach the file instead.');
    const lines = `${selection.startLine}-${selection.endLine}`;
    this.attacher(queued)({ id: crypto.randomUUID().slice(0, 8), label: `${path}:${lines}`,
      content: `Selected code from ${path} (lines ${lines}):\n\`\`\`${editor.languageId}\n${selection.text}\n\`\`\`` });
  }

  private saveHistory() {
    if (!this.chat) return;
    const value = this.chat.snapshot;
    const activeId = value.entries.length ? value.id : undefined;
    if (activeId !== this.lastArchive) { this.lastArchive = activeId; void this.platform.workspaceState.update('saycraft.archive', activeId); }
    if (!value.entries.length) return;
    this.history.save(value);
  }
  private showHistory() { this.post({ type: 'history', items: this.history.list() }); }
  private async importNative(agentId: AgentId) {
    const chat = this.chat!;
    if (chat.state.busy || chat.state.queue?.length) throw new ActionFailure('Finish or remove queued requests before importing history.');
    const agent = this.agents[agentId];
    const picked = await this.platform.pick<ConversationRef | undefined>({
      title: `Import from ${agent.label}`, placeholder: 'Choose a session in this workspace to copy into Jarvis history', first: { label: 'Cancel import', value: undefined },
      load: async () => {
        try { return { items: (await agent.list(this.cwd)).map(value => ({ label: value.title, description: ago(value.updatedAt), value: { id: value.id, title: value.title } })) }; }
        catch (error) { return { items: [], placeholder: error instanceof Error ? error.message : 'Could not read provider sessions.' }; }
      },
    });
    if (!picked?.value) { this.showHistory(); return; }
    const messages = await agent.history(this.cwd, picked.value.id);
    if (!messages.length) throw new ActionFailure('This session contains no messages to import.');
    const value = { ...chat.snapshot, id: crypto.randomUUID(), conversation: undefined, title: picked.value.title, source: agentId, agent: agentId,
      entries: messages.map((message, index) => message.role === 'user'
        ? { kind: 'user' as const, id: `import-${index}`, text: message.text, attachments: [] }
        : { kind: 'assistant' as const, id: `import-${index}`, text: message.text }) };
    const { conversation: _, ...archive } = value;
    this.history.save(archive); this.history.flush(); this.showHistory();
  }

  private async checkAgents() {
    const generation = ++this.healthGeneration;
    await Promise.all((Object.keys(this.agents) as AgentId[]).map(async id => {
      try {
        await this.agents[id].check();
        const connection = await this.agents[id].connection?.();
        if (generation === this.healthGeneration) this.health[id] = { ready: true, ...(connection ? { connection: connection.label, ...(connection.usage ? { usage: connection.usage } : {}) } : {}) };
      } catch (error) {
        if (generation === this.healthGeneration) this.health[id] = { ready: false, problem: error instanceof Error ? error.message : 'Not available' };
      }
    }));
    this.update();
  }

  private execution(agent: AgentId): RunOptions {
    const config = this.platform.settings;
    const effort = config.get<string>(`${agent}Effort`, '');
    return { model: config.get(`${agent}Model`, ''), provider: agent === 'codex' ? config.get('codexProvider', '') : '', ...(effort ? { effort: effort as Effort } : {}),
      ...(agent !== 'gemini' ? { subagents: this.platform.workspaceState.get<import('./agents/types.js').SubagentMode>('saycraft.subagents', 'auto') } : {}) };
  }
  private refreshCatalog(): Promise<void> {
    if (!this.folder) return Promise.resolve();
    this.catalogWork ??= this.loadCatalog().finally(() => { this.catalogWork = undefined; });
    return this.catalogWork;
  }
  private async loadCatalog() {
    this.catalogLoading = true; this.update();
    try {
      await Promise.all(AGENT_IDS.map(async id => {
        try { this.catalogs[id] = await this.agents[id].catalog!(this.cwd); }
        catch (error) { this.catalogs[id] = { ...emptyCatalog(), problem: error instanceof Error ? error.message : 'CLI discovery failed.' }; }
      }));
    } finally { this.catalogLoading = false; this.update(); }
  }

  private state(): ViewState {
    const chat = this.chat?.state ?? { agent: 'claude' as const, mode: 'ask' as const, busy: false, attachments: [] };
    return {
      ...(this.folder ? { workspace: this.folder.name } : {}), composer: { catalogs: this.catalogs, loading: this.catalogLoading, execution: { claude: this.execution('claude'), codex: this.execution('codex'), gemini: this.execution('gemini') },
        enhance: { agent: this.platform.settings.get<AgentId | 'same'>('refineWith', 'claude'), model: this.platform.settings.get('refineModel', ''), provider: this.platform.settings.get('refineProvider', '') } }, chat, agents: this.health, autoSend: this.autoSend,
      refine: { mode: this.refiner.mode, by: this.refiner.label(chat.agent) },
      voice: { phase: this.voice.phase, ...(this.voice.startedAt ? { startedAt: this.voice.startedAt } : {}), hasKey: this.voice.hasKey, stopsOnSilence: this.voice.stopsOnSilence, language: this.voice.language, hostAudio: this.hostAudio },
    };
  }
  private update() {
    // The voice controller reports changes while it is being constructed.
    if (!this.voice) return;
    this.busyChanged(!!this.chat?.state.busy, this.voice.phase === 'recording');
    this.post({ type: 'view', state: this.state() });
  }
  /** Every chat change and toast of this pane, whether or not its view is loaded: for the desktop's notifications and remote control. */
  observe(listener: (message: HostMessage) => void): Disposable {
    this.observers.add(listener);
    return { dispose: () => this.observers.delete(listener) };
  }
  private observed(message: HostMessage) {
    for (const observer of this.observers) {
      try { observer(message); } catch (error) { console.error('Jarvis: a chat observer failed.', error); }
    }
  }
  /** A request from another channel (the phone): queued like a typed one, with its origin and a mode ceiling. Throws like Send does. */
  async sendRemote(text: string, remote: RemoteRequest): Promise<void> {
    const chat = this.chat;
    if (!chat) throw new ActionFailure('No project folder is open on the desktop.');
    return chat.send(text, remote.voice === true, { skills: selectedSkills(text, this.catalogs[chat.state.agent].skills) }, remote);
  }
  private post(message: HostMessage) {
    if (message.type === 'toast') this.observed(message);
    if (this.ready) this.platform.post(message);
    else if (message.type !== 'view' && message.type !== 'entries' && message.type !== 'entry' && message.type !== 'append' && message.type !== 'state' && message.type !== 'level') this.queue.push(message);
  }
  private async run(action: () => Promise<unknown> | unknown) {
    try { await action(); } catch (error) {
      this.post({ type: 'toast', text: error instanceof ActionFailure ? error.message : `Something went wrong: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  dispose() { this.authentication?.abort(); this.voice.dispose(); this.speaker.dispose(); this.chat?.dispose(); if (!this.chat) for (const agent of Object.values(this.agents)) agent.dispose(); this.saveHistory(); this.history.dispose(); for (const item of this.disposables) item.dispose(); }
}
