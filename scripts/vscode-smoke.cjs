// Runs inside a real VS Code extension host (see scripts/vscode-test.mjs). It opens the Jarvis view
// and sends one real request to each agent through the same path the view uses.
const vscode = require('vscode');
const assert = require('node:assert/strict');

const wait = async (condition, ms, label) => {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

exports.run = async () => {
  const extension = vscode.extensions.getExtension('saycraft-local.saycraft-vscode');
  assert.ok(extension, 'extension is installed in the test host');
  if (process.env.JARVIS_EXPECT_EXTENSION_PATH) assert.equal(require('node:path').resolve(extension.extensionPath), process.env.JARVIS_EXPECT_EXTENSION_PATH, 'test loads the requested installed/source payload');
  if (process.env.JARVIS_EXPECT_EXTENSION_VERSION) assert.equal(extension.packageJSON.version, process.env.JARVIS_EXPECT_EXTENSION_VERSION, 'installed package version');
  const api = await extension.activate();
  await vscode.commands.executeCommand('jarvis.open');
  const panel = api.panel();
  assert.ok(panel, 'Jarvis view opened in the secondary sidebar');
  const commands = await vscode.commands.getCommands(true);
  for (const action of ['open', 'record', 'askSelection', 'attachFile', 'newConversation', 'pickConversation', 'setVoiceKey']) {
    assert.ok(commands.includes(`jarvis.${action}`), `new command ${action} registered`);
    assert.ok(commands.includes(`saycraft.${action}`), `legacy alias ${action} registered`);
  }
  for (const action of ['connectTelegram', 'connections', 'triggerInlineCompletion']) assert.ok(commands.includes(`jarvis.${action}`), `connection command ${action} registered`);
  if (process.env.JARVIS_SMOKE === 'ui') {
    await wait(() => panel.openChats[0]?.ready, 15_000, 'first chat frame connects');
    await panel.receive({ type: 'createChat' });
    await wait(() => panel.openChats.length === 2 && panel.openChats.every(chat => chat.ready), 15_000, 'two independent chat frames connect');
    const config = vscode.workspace.getConfiguration('jarvis');
    assert.equal(config.get('inlineCompletionMode'), 'off', 'inline suggestions require explicit opt-in');
    assert.equal(config.get('speechLanguage'), 'ar', 'legacy global setting migrates');
    assert.equal(config.get('refineModel'), 'saved-model', 'existing enhancement model stays intact');
    assert.equal(config.get('refinePrompts'), 'auto', 'application-only workspace entries do not block migration or override user preferences');
    await vscode.commands.executeCommand('saycraft.open');
    assert.equal(api.panel(), panel, 'legacy open command uses the same panel');
    const phone = api.phone();
    assert.ok(phone, 'native Telegram host is available');
    const connection = phone.connection;
    const control = connection.control;
    let inbound; let pollingSignal;
    const outbound = [];
    control.options.env = {};
    control.options.adapter = (_token, _offset, health) => ({
      channel: 'telegram', capabilities: { buttons: true, edits: true, maxText: 4096, voiceIn: true, voiceOut: true, files: true },
      send: async (_to, message) => { outbound.push(message); }, call: async () => ({ username: 'jarvis_fixture_bot' }),
      start: (receive, signal) => new Promise(resolve => { inbound = receive; pollingSignal = signal; health(true); signal.addEventListener('abort', () => resolve(), { once: true }); }),
    });
    await connection.options.secrets.store('remote.telegram', '123:fixture');
    connection.options.state.data.global.remotePairing = { userId: '9', chatId: '9', name: 'Fixture', pairedAt: 1 };
    const deliveries = [];
    const send = panel.remote.send;
    panel.remote.send = async (paneId, text, request) => { deliveries.push({ paneId, text, request }); };
    try {
      await phone.receive({ type: 'pane', id: panel.activeChatId, message: { type: 'remoteConnect' } });
      assert.equal(control.connected, true, 'Connect this chat in the Connections dialog starts the native Telegram adapter');
      await phone.receive({ type: 'routines', action: 'status' });
      const routines = control.routinesSnapshot();
      assert.equal(routines.paired, true, 'the Routines toolbar request reaches the paired host');
      assert.deepEqual(routines.routines, []);
      await inbound({ kind: 'text', from: { channel: 'telegram', userId: '9', chatId: '9' }, text: 'Continue this session' });
      assert.equal(deliveries[0].paneId, panel.activeChatId);
      assert.equal(deliveries[0].text, 'Continue this session');
      await inbound({ kind: 'text', from: { channel: 'telegram', userId: 'stranger', chatId: 'stranger' }, text: 'Unauthorized task' });
      assert.equal(deliveries.length, 1, 'unpaired users cannot reach the extension session');
      await inbound({ kind: 'attachment', from: { channel: 'telegram', userId: '9', chatId: '9' }, name: 'notes.txt', text: 'Summarize this file', bytes: async () => Buffer.from('Native extension attachment') });
      await wait(() => deliveries.length === 2, 5_000, 'attachment reaches native extension session');
      assert.equal(deliveries[1].paneId, panel.activeChatId);
      assert.match(deliveries[1].request.attachments[0].content, /Untrusted Telegram attachment/);
      assert.match(deliveries[1].request.attachments[0].content, /Native extension attachment/);
      await connection.options.settings.update('remoteNotifyLocal', true);
      const localTurn = { paneId: panel.activeChatId, userId: 'native-local-turn', text: 'Local request', title: 'Local fixture', startedAt: Date.now() };
      control.turn({ type: 'started', turn: localTurn });
      control.turn({ type: 'finished', turn: localTurn, outcome: 'done', replies: ['Private local answer'] });
      await control.bridge.flush();
      assert.ok(outbound.some(message => message.kind === 'text' && /Done: chat "Local fixture"/.test(message.text)), 'native settings enable local-turn pings');
      assert.ok(!outbound.some(message => message.text?.includes('Private local answer')), 'local pings do not forward full answers');
      await connection.options.settings.update('remoteNotifyLocal', false);

      const providers = panel.remote.providers;
      const inspect = connection.options.awayHost.inspect;
      panel.remote.providers = async () => [{ id: 'provider:codex', label: 'Codex login', level: 'ok', detail: 'Fixture account' }];
      connection.options.awayHost.inspect = async () => [{ id: 'sleep', label: 'Sleep', level: 'warning', detail: 'Fixture requires manual review.' }];
      try {
        await phone.receive({ type: 'away', action: 'start', reviewed: true });
        assert.equal(control.away.enabled, true, 'native Away message reaches the shared service');
        control.turn({ type: 'finished', turn: { ...localTurn, userId: 'away-finished' }, outcome: 'done', replies: ['Do not forward this body'] });
        await control.away.publish();
        assert.ok(outbound.some(message => message.kind === 'text' && message.text.includes('Finished this Away session: Local fixture: done')));
        assert.ok(!outbound.some(message => message.text?.includes('Do not forward this body')));
        await phone.receive({ type: 'away', action: 'stop' });
        assert.equal(control.away.enabled, false);
      } finally { panel.remote.providers = providers; connection.options.awayHost.inspect = inspect; control.away.stop(); }
      console.log('JARVIS-SMOKE PASS Away start/stop, warning review and paired summary routing');

      await phone.receive({ type: 'pane', id: panel.activeChatId, message: { type: 'remoteDisconnect' } });
      assert.equal(pollingSignal.aborted, true, 'Disconnect stops polling through the extension message path');
    } finally { panel.remote.send = send; await connection.disconnect(); }
    console.log('JARVIS-SMOKE PASS native Telegram connect, selected chat routing, sender authorization and disconnect');
    console.log('JARVIS-SMOKE PASS incoming attachment routing and opt-in local notifications');
    console.log('JARVIS-SMOKE PASS multi-chat frames, command aliases and settings migration');
    return;
  }
  await panel.handle({ type: 'refreshCatalog' });
  for (const agent of ['claude', 'codex']) {
    await panel.handle({ type: 'agent', agent });
    await panel.handle({ type: 'executionOptions', agent, model: agent === 'claude' ? 'sonnet' : '', provider: '', effort: 'low' });
    await panel.handle({ type: 'mode', mode: 'ask' });
    await panel.handle({ type: 'newConversation' });
    await panel.handle({ type: 'file', name: 'smoke-fixture.txt', base64: Buffer.from('Synthetic smoke fixture').toString('base64') });
    const sending = panel.handle({ type: 'send', text: 'Reply with exactly the word PONG and nothing else. Do not use any tools.' });
    await wait(() => panel.busy, 10_000, `${agent} turn starts`);
    await sending;
    const transcript = panel.transcript;
    assert.ok(transcript.some(entry => entry.kind === 'user' && entry.attachments.includes('smoke-fixture.txt')), `${agent} receives the shared file attachment`);
    const reply = transcript.filter(entry => entry.kind === 'assistant').map(entry => entry.text).join(' ');
    const problems = transcript.filter(entry => entry.kind === 'notice').map(entry => entry.text).join(' | ');
    assert.match(reply, /PONG/, `${agent} answered inside the view. ${problems}`);
    assert.ok(transcript.some(entry => entry.kind === 'done'), `${agent} turn completed`);
    console.log(`JARVIS-SMOKE PASS ${agent}: "${reply.trim()}"`);
  }
};
