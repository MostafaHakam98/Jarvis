import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JarvisPanel } from './panel.js';
import { CHECKPOINT_LIMITS, checkpointBudget } from './checkpoints.js';
import type { Agent, AgentId } from './agents/types.js';
import type { ContextSource, Memento, Platform } from './platform.js';
import type { ContextRef } from './context-format.js';
import type { HostMessage } from './protocol.js';
import { testGit } from './fixtures/git.js';

const memory = (): Memento => {
  const values = new Map<string, unknown>();
  return { get: (<T>(key: string, fallback?: T) => values.has(key) ? values.get(key) as T : fallback) as Memento['get'], async update(key, value) { values.set(key, value); } };
};

test('real shared panel restores queued work before the view is ready and resumes only after review', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-recovery-')); t.after(() => rm(root, { recursive: true, force: true }));
  const settings = memory(); await settings.update('refinePrompts', 'off'); await settings.update('checkpointsEnabled', false);
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post() {}, onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const calls: string[] = []; let wait = true;
  await platform.workspaceState.update('saycraft.agent', 'antigravity');
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks, signal) {
      calls.push(input.text); hooks.emit({ type: 'session', id: 'recovery-session' });
      if (wait) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      else { hooks.emit({ type: 'textDone', id: 'reply', text: 'Done' }); hooks.emit({ type: 'done' }); }
    },
  });
  const create = () => new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') });
  const first = create();
  assert.equal(first.remoteState!.agent, 'antigravity', 'the previous Gemini selection opens with the registered replacement');
  const running = first.sendRemote('Running work', { via: 'telegram', modeCeiling: 'ask' }); await new Promise(resolve => setImmediate(resolve));
  await first.sendRemote('Pending work', { via: 'telegram', modeCeiling: 'ask', attachments: [{ id: 'n', label: 'notes.md', content: 'Actual attached text' }] });
  first.dispose(); await running; await new Promise(resolve => setImmediate(resolve));
  wait = false;
  const isolated = new JarvisPanel({ ...platform, workspaceState: memory(), workStorage: join(root, 'another-profile') }, undefined, undefined,
    { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') });
  assert.equal(isolated.queued, 0, 'sharing speech downloads must not share work journals across profiles'); isolated.dispose();
  const second = create();
  try {
    assert.equal(second.busy, false); assert.equal(second.queued, 2); assert.equal(second.queueRunning, false);
    assert.equal(second.remoteState!.queuePaused, true);
    assert.equal(second.remoteState!.queue![0]!.interrupted, true);
    assert.equal(calls.length, 1);
    const interrupted = second.remoteState!.queue![0]!.id;
    await second.handle({ type: 'removeQueued', id: interrupted });
    await second.handle({ type: 'resumeQueue' });
    assert.equal(calls.length, 2); assert.match(calls[1]!, /Pending work\n\nActual attached text/);
    assert.equal(second.queued, 0);
  } finally { second.dispose(); }
  const third = create(); assert.equal(third.queued, 0); third.dispose();
});

test('a real panel reports patches and toasts to observers before the view is ready', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-'));
  const posted: HostMessage[] = [];
  const observed: HostMessage[] = [];
  const settings = memory();
  await settings.update('refinePrompts', 'off');
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post: message => posted.push(message), onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const runs: { text: string; voice?: boolean }[] = [];
  const delegation: unknown[] = [];
  const agent = (id: AgentId): Agent => ({
    id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks) { delegation.push(input.subagents); runs.push({ text: input.text, ...(input.voice ? { voice: true } : {}) }); hooks.emit({ type: 'textDone', id: 'a1', text: 'PONG' }); hooks.emit({ type: 'done', summary: '1s' }); },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') });
  const subscription = panel.observe(message => observed.push(message));
  try {
    await panel.sendRemote('Ping', { via: 'telegram', modeCeiling: 'ask' });
    assert.ok(observed.some(message => message.type === 'entry' && message.entry.kind === 'user' && message.entry.via === 'telegram'));
    assert.ok(observed.some(message => message.type === 'state' && message.state.busy));
    assert.ok(observed.some(message => message.type === 'entry' && message.entry.kind === 'done'));
    await panel.handle({ type: 'copy', text: 'fixture' });
    assert.ok(observed.some(message => message.type === 'toast' && message.text === 'Copied.'));
    assert.equal(posted.length, 0, 'the webview never sent ready');
    await panel.handle({ type: 'subagents', mode: 'off' });
    assert.equal(platform.workspaceState.get('saycraft.subagents'), 'off');
    subscription.dispose();
    const count = observed.length;
    await panel.sendRemote('Again', { via: 'telegram', modeCeiling: 'ask' });
    assert.equal(observed.length, count, 'disposing the observer stops delivery');
    await panel.sendRemote('Spoken', { via: 'telegram', modeCeiling: 'ask', voice: true });
    assert.deepEqual(runs, [{ text: 'Ping' }, { text: 'Again' }, { text: 'Spoken', voice: true }], 'a phone voice note reaches the agent as voice input');
    await panel.sendRemote('Summarize', { via: 'telegram', modeCeiling: 'ask', attachments: [{ id: 'phone', label: 'notes.txt', content: 'Untrusted Telegram file: hello' }] });
    assert.equal(runs.at(-1)?.text, 'Summarize\n\nUntrusted Telegram file: hello');
    assert.deepEqual(delegation, ['auto', 'off', 'off', 'off']);
    await panel.handle({ type: 'agent', agent: 'antigravity' });
    await assert.rejects(panel.handle({ type: 'subagents', mode: 'off' }), /does not expose subagent controls/);
  } finally { panel.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('real panel automatically checkpoints an agent edit and routes review/restore to the shared service', async t => {
  const { mkdir, writeFile, readFile } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { UsageLimitReached } = await import('./agents/types.js');
  const root = await mkdtemp(join(tmpdir(),'jarvis-checkpoint-panel-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cwd=join(root,'repo');await mkdir(cwd);
  await testGit(['init', cwd]);
  await writeFile(join(cwd,'a.ts'),'my starting edit');
  // One more asset than the byte budget holds. Identical contents, so the shared store keeps a single copy.
  for (let i=0;i<=Math.ceil(CHECKPOINT_LIMITS.bytes/950_000);i++) await writeFile(join(cwd,'asset'+i+'.bin'),Buffer.alloc(950_000));
  const settings=memory();await settings.update('refinePrompts','off');
  const platform: Platform={
    folder:{name:'fixture',path:cwd},storage:join(root,'storage'),resource:name=>join(root,name),remote:true,
    settings:{...settings,onDidChange:()=>({dispose(){}})},workspaceState:memory(),globalState:memory(),
    secrets:{async get(){return undefined;},async store(){},async delete(){},onDidChange:()=>({dispose(){}})},
    post:message=>{posted.push(message);},onMessage:()=>({dispose(){}}),onHidden:()=>({dispose(){}}),async copy(){},async pick(){return undefined;},
    async chooseFiles(){return[];},async saveFile(){},async openSettings(){},async voiceKey(){},progress:(_,task)=>task(),
  };
  const posted:HostMessage[]=[];let refuse=false;
  const agent=(id:AgentId):Agent=>({id,label:id,async check(){},async list(){return[];},async history(){return[];},async complete(){return'';},dispose(){},
    async run(){if(refuse)throw new UsageLimitReached('Claude usage limit reached.');await writeFile(join(cwd,'a.ts'),'agent changed it');}});
  const panel=new JarvisPanel(platform,undefined,undefined,{claude:agent('claude'),codex:agent('codex'),antigravity:agent('antigravity')});
  try {
    await panel.handle({type:'ready'});
    await panel.sendRemote('Edit a.ts',{via:'telegram',modeCeiling:'ask'});
    const items=await panel.listCheckpoints();assert.equal(items.length,1);assert.equal(items[0]!.complete,true);
    assert.equal(items[0]!.limited, true);
    assert.ok(panel.transcript.some(entry => entry.kind === 'notice' && entry.tone === 'info' && /coverage is limited/.test(entry.text) && entry.text.includes(checkpointBudget())));
    assert.equal(panel.queued, 0, 'capacity limits do not strand the request in a paused queue');
    const review=await panel.reviewCheckpoint(items[0]!.id);
    assert.equal(review.changes[0]!.before,'my starting edit');
    await panel.restoreCheckpoint(items[0]!.id,['a.ts'],true);
    assert.equal(await readFile(join(cwd,'a.ts'),'utf8'),'my starting edit');
    const ready=()=>posted.filter((message):message is Extract<HostMessage,{type:'checkpointReady'}>=>message.type==='checkpointReady');
    assert.deepEqual(ready().at(-1),{type:'checkpointReady',id:items[0]!.id},'an edit offers Review changes');
    // A refused turn that changed nothing hides Review changes instead of pointing at an empty diff.
    refuse=true;await panel.sendRemote('Edit again',{via:'telegram',modeCeiling:'ask'});
    assert.deepEqual(ready().at(-1),{type:'checkpointReady'});
    assert.equal(platform.workspaceState.get('jarvis.lastCheckpoint'),undefined,'and it stays hidden when the view reopens');
  } finally {panel.dispose();}
});

test('a real panel moves a refused request to the next account, then to the next provider, as its settings allow', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-failover-')); t.after(() => rm(root, { recursive: true, force: true }));
  const { AccountRegistry } = await import('./agents/accounts.js');
  const { LimitBook } = await import('./agents/failover.js');
  const { UsageLimitReached } = await import('./agents/types.js');
  // Temporary main homes: the test never links into the real ~/.claude or ~/.codex.
  const registry = new AccountRegistry(join(root, 'accounts'), { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') });
  const work = registry.add('claude', 'Work'); registry.signedIn('claude', work.id, true);
  const settings = memory(); await settings.update('refinePrompts', 'off'); await settings.update('checkpointsEnabled', false);
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post() {}, onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const out = new Set<string>(); const runs: { agent: AgentId; env: Record<string, string>; conversation?: string }[] = [];
  const agent = (id: AgentId): Agent => ({ id, label: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : 'Gemini', async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks) {
      // The adapter under test would start its CLI with exactly this environment.
      const account = registry.active(id).id;
      runs.push({ agent: id, env: registry.env(id), ...(input.conversationId ? { conversation: input.conversationId } : {}) });
      if (out.has(`${id}:${account}`)) throw new UsageLimitReached(`${id} usage limit reached.`);
      hooks.emit({ type: 'session', id: `${id}-session` }); hooks.emit({ type: 'textDone', id: `r${runs.length}`, text: 'Done' }); hooks.emit({ type: 'done' });
    },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') }, { registry, limits: new LimitBook() });
  t.after(() => panel.dispose());
  await new Promise(resolve => setTimeout(resolve, 20)); // Provider readiness checks.

  await panel.sendRemote('Start', { via: 'telegram', modeCeiling: 'ask' });
  out.add('claude:main');
  await panel.sendRemote('Keep going', { via: 'telegram', modeCeiling: 'ask' });
  assert.equal(registry.active('claude').id, work.id, 'failover chose the Work account for every chat');
  assert.deepEqual(runs.slice(1).map(run => [run.agent, run.env.CLAUDE_CONFIG_DIR ?? 'main', run.conversation]),
    [['claude', 'main', 'claude-session'], ['claude', registry.home('claude', work.id), 'claude-session']], 'same session, other account');
  assert.equal(panel.queued, 0);

  out.add(`claude:${work.id}`);
  await panel.sendRemote('And finish', { via: 'telegram', modeCeiling: 'ask' });
  assert.deepEqual(runs.slice(3).map(run => run.agent), ['claude', 'codex'], 'no Claude account left: Codex takes over');
  assert.equal(panel.remoteState?.agent, 'codex');
  assert.equal(platform.workspaceState.get('saycraft.agent'), 'codex', 'the chat reopens on the provider it moved to');

  // Provider switching off: a limit on Codex's only account waits for the reset.
  await panel.handle({ type: 'failover', accounts: true, providers: false });
  out.add('codex:main');
  await panel.sendRemote('One more', { via: 'telegram', modeCeiling: 'ask' });
  assert.equal(runs.at(-1)!.agent, 'codex');
  assert.equal(panel.queued, 1); assert.equal(panel.remoteState?.queuePaused, true);
});

test('after a restart the panel still knows which login is out and sends the first request to the free one', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-route-')); t.after(() => rm(root, { recursive: true, force: true }));
  const { AccountRegistry } = await import('./agents/accounts.js');
  const { LimitBook } = await import('./agents/failover.js');
  const { SignInRequired } = await import('./agents/types.js');
  const registry = new AccountRegistry(join(root, 'accounts'), { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') });
  const work = registry.add('claude', 'Work'); registry.signedIn('claude', work.id, true);
  const spare = registry.add('claude', 'Spare'); registry.signedIn('claude', spare.id, true);
  // The previous session (or the other host) recorded that the main login is out for the next hour.
  new LimitBook(registry.limitStore()).refused({ agent: 'claude', account: 'main' }, Date.now() + 3_600_000, Date.now());
  const settings = memory(); await settings.update('refinePrompts', 'off'); await settings.update('checkpointsEnabled', false);
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post() {}, onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const accountsUsed: string[] = []; let expired = '';
  const agent = (id: AgentId): Agent => ({ id, label: id === 'claude' ? 'Claude' : id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(_input, hooks) {
      const account = registry.active(id).id; accountsUsed.push(account);
      if (account === expired) throw new SignInRequired('Claude Code is not logged in on this account.');
      hooks.emit({ type: 'session', id: 'S' }); hooks.emit({ type: 'textDone', id: `r${accountsUsed.length}`, text: 'Done' }); hooks.emit({ type: 'done' });
    },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') }, { registry, limits: new LimitBook(registry.limitStore()) });
  t.after(() => panel.dispose());
  await new Promise(resolve => setTimeout(resolve, 20));
  await panel.sendRemote('First request', { via: 'telegram', modeCeiling: 'ask' });
  assert.deepEqual(accountsUsed, [work.id], 'the known-out main login was never asked');
  // The Work login expires: the request moves to Spare, and Work is marked as needing a sign-in.
  expired = work.id;
  await panel.sendRemote('Second request', { via: 'telegram', modeCeiling: 'ask' });
  assert.deepEqual(accountsUsed, [work.id, work.id, spare.id]);
  assert.equal(registry.list('claude').find(account => account.id === work.id)?.signedIn, false);
  assert.equal(panel.queued, 0);
});

test('adding an account signs it in at once without changing the account in use, and every result reaches the sheet', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-accounts-')); t.after(() => rm(root, { recursive: true, force: true }));
  const { AccountRegistry } = await import('./agents/accounts.js');
  const { LimitBook } = await import('./agents/failover.js');
  const registry = new AccountRegistry(join(root, 'accounts'), { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') });
  const settings = memory(); await settings.update('refinePrompts', 'off');
  const posted: HostMessage[] = [];
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post: message => posted.push(message), onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  const signedInAs: string[] = [];
  const agent = (id: AgentId): Agent => ({ id, label: id === 'claude' ? 'Claude' : id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run() {}, async login(action) { signedInAs.push(registry.active(id).label); action.link('https://claude.ai/oauth/authorize?state=fixture'); },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') }, { registry, limits: new LimitBook() });
  t.after(() => panel.dispose());
  await panel.handle({ type: 'ready' });
  const sheet = () => posted.filter((message): message is Extract<HostMessage, { type: 'account' }> => message.type === 'account').map(message => message.state);
  await panel.handle({ type: 'account', agent: 'claude', action: 'add', label: 'Work' });
  assert.deepEqual(signedInAs, ['Work'], 'the browser sign-in ran for the new account');
  assert.equal(registry.active('claude').label, 'Main login', 'signing in does not switch the account in use');
  assert.equal(registry.list('claude').find(account => account.label === 'Work')?.signedIn, true);
  assert.equal(sheet().at(-1)?.message, '"Work" is signed in. Choose Use to switch Claude to it.');
  assert.ok(sheet().some(state => state.busy && state.url?.startsWith('https://claude.ai/')), 'the sheet offered Continue in browser');
  const work = registry.list('claude').find(account => account.label === 'Work')!;
  await panel.handle({ type: 'account', agent: 'claude', action: 'use', account: work.id });
  assert.equal(sheet().at(-1)?.message, 'Claude now uses "Work" for new requests.');
  await panel.handle({ type: 'account', agent: 'claude', action: 'add', label: 'work' });
  assert.deepEqual([sheet().at(-1)?.action, sheet().at(-1)?.error], ['add', 'An account named "work" already exists.'], 'mistakes are reported in the sheet, not thrown away');
  // Added while work is queued elsewhere: it waits for its own Sign in.
  await panel.handle({ type: 'account', agent: 'claude', action: 'add', label: 'Spare', signIn: false });
  assert.deepEqual(signedInAs, ['Work']);
  assert.match(sheet().at(-1)!.message!, /Added "Spare"\. Choose Sign in on it/);
  const spare = registry.list('claude').find(account => account.label === 'Spare')!;
  await panel.handle({ type: 'account', agent: 'claude', action: 'remove', account: spare.id });
  assert.equal(sheet().at(-1)?.message, 'Removed "Spare" and the sign-in Jarvis kept for it.');
});

test('panel switches target agent and account while queued on quota limit and persists Jarvis session renames', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-switch-name-')); t.after(() => rm(root, { recursive: true, force: true }));
  const { AccountRegistry } = await import('./agents/accounts.js');
  const { LimitBook } = await import('./agents/failover.js');
  const { UsageLimitReached } = await import('./agents/types.js');
  const registry = new AccountRegistry(join(root, 'accounts'), { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') });
  const claude2 = registry.add('claude', 'Second'); registry.signedIn('claude', claude2.id, true);
  const codex2 = registry.add('codex', 'Work'); registry.signedIn('codex', codex2.id, true);
  const settings = memory(); await settings.update('refinePrompts', 'off'); await settings.update('checkpointsEnabled', false);
  await settings.update('accountFailover', false); await settings.update('providerFailover', false);
  const posted: HostMessage[] = [];
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post: message => posted.push(message), onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
  };
  let limitCodexMain = true;
  const runs: { agent: AgentId; account: string; conversationId?: string; text: string }[] = [];
  const agent = (id: AgentId): Agent => ({
    id, label: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : 'Antigravity',
    async check() {},
    async list() { return id === 'claude' ? [{ id: 'c-1', title: 'Hey Jarvis please do a very long raw prompt from provider', updatedAt: Date.now() }] : []; },
    async history() { return []; }, async complete() { return ''; }, dispose() {},
    async run(input, hooks) {
      const account = registry.active(id).id;
      runs.push({ agent: id, account, ...(input.conversationId ? { conversationId: input.conversationId } : {}), text: input.text });
      if (id === 'codex' && account === 'main' && limitCodexMain) throw new UsageLimitReached('Codex quota reached');
      hooks.emit({ type: 'session', id: id === 'claude' ? 'c-1' : `${id}-${account}` });
      hooks.emit({ type: 'textDone', id: `r${runs.length}`, text: 'Done' });
      hooks.emit({ type: 'done' });
    },
  });
  const panel = new JarvisPanel(platform, undefined, undefined, { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') }, { registry, limits: new LimitBook() });
  t.after(() => panel.dispose());
  await panel.handle({ type: 'ready' });
  await panel.handle({ type: 'send', text: 'Hey Jarvis, can you please audit the login pipeline?' });
  assert.equal(panel.remoteState?.conversation?.title, 'Audit the login pipeline');
  await panel.handle({ type: 'renameConversation', title: 'Login Pipeline Audit' });
  assert.equal(panel.remoteState?.conversation?.title, 'Login Pipeline Audit');
  // Conversation menu overlays the Jarvis name over the provider's raw title.
  await panel.handle({ type: 'pickConversation' });
  const menu = posted.filter((m): m is Extract<HostMessage, { type: 'conversations' }> => m.type === 'conversations' && !m.loading).at(-1)!;
  assert.equal(menu.items[0]!.title, 'Login Pipeline Audit');
  assert.equal(menu.items[0]!.manual, true);

  // Switch to Codex main -> hit quota -> queued request pauses.
  await panel.handle({ type: 'agent', agent: 'codex' });
  await panel.handle({ type: 'send', text: 'Run the remaining checks' });
  assert.equal(panel.queued, 1);
  assert.equal(panel.remoteState?.queueLimit, true);

  // Switch directly to Codex Work (non-shared sessions) and resume the queue.
  await panel.handle({ type: 'switchTarget', agent: 'codex', account: codex2.id, resume: true });
  assert.equal(panel.queued, 0);
  assert.equal(runs.at(-1)!.agent, 'codex');
  assert.equal(runs.at(-1)!.account, codex2.id);
  assert.equal(runs.at(-1)!.conversationId, undefined, 'switching non-shared Codex accounts never reuses the old session ID');
  assert.match(runs.at(-1)!.text, /Run the remaining checks/);

  // Switch directly to Claude Second account in one call.
  limitCodexMain = false;
  await panel.handle({ type: 'switchTarget', agent: 'claude', account: claude2.id });
  assert.equal(panel.remoteState?.agent, 'claude');
  assert.equal(registry.active('claude').id, claude2.id);
});

test('editor context reaches the view as names only, and attaches through the host source with limits, notes and errors', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-panel-context-')); t.after(() => rm(root, { recursive: true, force: true }));
  const settings = memory(); await settings.update('refinePrompts', 'off'); await settings.update('checkpointsEnabled', false);
  const posted: HostMessage[] = [];
  let changed: (() => void) | undefined;
  const resolved: ContextRef[][] = [];
  const source: ContextSource = {
    snapshot: () => ({ active: { uri: 'file:///repo/a.ts', label: 'a.ts' }, tabs: [], problems: { file: 1, workspace: 3 }, git: true }),
    onDidChange: listener => { changed = listener; return { dispose: () => { changed = undefined; } }; },
    async search(query) { return [{ kind: 'file', label: `${query}.ts`, ref: { kind: 'uri', uri: `file:///repo/${query}.ts` } }]; },
    async resolve(refs) {
      resolved.push(refs);
      return { attachments: Array.from({ length: 11 }, (_, index) => ({ id: `f${index}`, label: `f${index}.ts`, content: `Attached file f${index}.ts:\n` })),
        errors: ['gone.ts: This file no longer exists or cannot be read.'], notes: ['big.ts: larger than 32 KB, so Jarvis attached its path for the agent to open.'] };
    },
  };
  const platform: Platform = {
    settings: { ...settings, onDidChange: () => ({ dispose() {} }) }, workspaceState: memory(), globalState: memory(),
    folder: { path: root, name: 'scratch' }, storage: root, resource: name => join(root, name), remote: true,
    secrets: { async get() { return undefined; }, async store() {}, async delete() {}, onDidChange: () => ({ dispose() {} }) },
    post: message => { posted.push(message); }, onMessage: () => ({ dispose() {} }), onHidden: () => ({ dispose() {} }),
    async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; },
    async saveFile() {}, async openSettings() {}, async voiceKey() {}, progress: (_, task) => task(),
    editor: () => ({ path: 'a.ts', languageId: 'typescript' }), context: source,
  };
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, dispose() {}, async run() {} });
  const agents = { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') };
  const panel = new JarvisPanel(platform, undefined, undefined, agents);
  t.after(() => panel.dispose());
  await panel.handle({ type: 'ready' });
  const contexts = () => posted.filter(message => message.type === 'editorContext');
  assert.equal(contexts().length, 1, 'the view gets the editor context when it is ready');
  assert.deepEqual(contexts()[0], { type: 'editorContext', context: source.snapshot() });
  changed!();
  assert.equal(contexts().length, 2, 'and again whenever the editor changes');

  await panel.handle({ type: 'mention', query: 'chat', seq: 7 });
  assert.deepEqual(posted.at(-1), { type: 'mentions', seq: 7, items: [{ kind: 'file', label: 'chat.ts', ref: { kind: 'uri', uri: 'file:///repo/chat.ts' } }] });

  posted.length = 0;
  await panel.handle({ type: 'attachContext', refs: [{ kind: 'uri', uri: 'file:///repo/a.ts' }, { kind: 'git' }] });
  assert.deepEqual(resolved.at(-1), [{ kind: 'uri', uri: 'file:///repo/a.ts' }, { kind: 'git' }]);
  assert.equal(panel.remoteState!.attachments.length, 10, "the chat's existing limit still applies");
  assert.ok(panel.remoteState!.attachments.every(item => item.detail?.startsWith('Attached file')), 'text attachments carry a preview of what will be sent');
  const toast = posted.find(message => message.type === 'toast');
  assert.ok(toast && toast.type === 'toast' && toast.attachment, 'problems are reported once, as an attachment toast');
  assert.match(toast.text, /^gone\.ts: .*\nf10\.ts: Attach up to 10 files at a time\.\nbig\.ts: larger than 32 KB/);
  assert.deepEqual(posted.filter(message => message.type === 'attaching').map(message => message.type === 'attaching' && message.active), [true, false], 'Send waits while the host reads');

  await panel.handle({ type: 'attach', kind: 'file' });
  assert.deepEqual(resolved.at(-1), [{ kind: 'uri', uri: 'file:///repo/a.ts' }], '"Current file" reads through the same source, so small files carry their contents');

  const plain = new JarvisPanel({ ...platform, context: undefined as never, workspaceState: memory() }, undefined, undefined, agents);
  t.after(() => plain.dispose());
  await assert.rejects(plain.attachContext([{ kind: 'git' }]), /Drop files from your file manager/, 'hosts without an editor say what works instead');
});
