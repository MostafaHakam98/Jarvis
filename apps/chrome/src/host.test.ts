import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Agent, AgentId } from '../../vscode/src/agents/types.js';
import type { PickItem, PickOptions } from '../../vscode/src/platform.js';
import { browseFolder, subfolders } from './folders.js';
import { ChromeHost } from './host.js';
import { CHROME_HIDDEN_SETTINGS, freeName } from './platform.js';

const agents = () => {
  const agent = (id: AgentId): Agent => ({ id, label: id, async check() {}, async list() { return []; }, async history() { return []; }, async complete() { return ''; }, async run() {}, dispose() {} });
  return { claude: agent('claude'), codex: agent('codex'), antigravity: agent('antigravity') };
};
const wait = async (check: () => boolean) => { for (let tries = 0; !check() && tries < 200; tries++) await new Promise(done => setTimeout(done, 10)); assert.ok(check()); };
type Sent = { type?: string; id?: string; jarvisChrome?: string; message?: { type?: string; [key: string]: unknown }; [key: string]: unknown };

test('the folder browser goes into subfolders and up, lists only visible folders, and can be dismissed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-chrome-folders-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['beta', 'alpha', '.hidden', join('alpha', 'inner')]) await mkdir(join(root, name));
  await writeFile(join(root, 'file.txt'), '');
  assert.deepEqual(await subfolders(root), ['alpha', 'beta']);
  assert.deepEqual(await subfolders(join(root, 'missing')), []);
  const answers = ['alpha/', '.. (parent folder)', 'beta/', 'Open beta'];
  const shown: string[][] = [];
  const pick = async <T>(options: PickOptions<T>): Promise<PickItem<T> | undefined> => {
    const items = [options.first, ...(await options.load()).items];
    shown.push(items.map(item => item.label));
    const answer = answers.shift();
    return items.find(item => item.label === answer);
  };
  assert.equal(await browseFolder(pick, { title: 'Open', start: root, home: root }), join(root, 'beta'));
  assert.ok(shown[0]!.includes('alpha/') && !shown[0]!.includes('.hidden/') && !shown[0]!.includes('file.txt/'));
  assert.ok(shown[1]!.includes('inner/') && shown[1]!.includes('~ (home folder)'));
  assert.equal(await browseFolder(async () => undefined, { title: 'Open', start: root, home: root }), undefined);
});

test('exports never overwrite a file', () => {
  const taken = new Set(['/d/chat.json', '/d/chat (1).json']);
  assert.equal(freeName('/d', 'chat.json', path => taken.has(path)), '/d/chat (2).json');
  assert.equal(freeName('/d', 'notes', () => false), '/d/notes');
});

test('the Chrome host runs the shared workspace over messages: layout, Chrome settings, folder change and hidden', async t => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-chrome-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, 'first'), second = join(root, 'second'), data = join(root, 'data');
  await mkdir(first); await mkdir(second); await mkdir(data);
  await writeFile(join(data, 'state.json'), JSON.stringify({ global: { lastFolder: first }, folders: {} }));
  await writeFile(join(data, 'settings.json'), JSON.stringify({ refinePrompts: 'off' }));
  const sent: Sent[] = [];
  const host = new ChromeHost({ data, resources: resolve('apps/vscode/resources'), send: message => sent.push(message as Sent), env: {}, agents });
  t.after(() => host.dispose());
  assert.equal(host.folder, first);

  await host.receive({ type: 'workspaceReady' });
  await wait(() => sent.some(message => message.type === 'workspace'));
  const chat = (sent.find(message => message.type === 'workspace') as { chats: { id: string }[] }).chats[0]!.id;
  const pane = (message: object) => host.receive({ type: 'pane', id: chat, message });
  const fromPane = (type: string) => sent.filter(message => message.type === 'pane' && message.message?.type === type).map(message => message.message!);

  await pane({ type: 'ready' });
  await pane({ type: 'settings' });
  await wait(() => fromPane('settingsForm').length > 0);
  const keys = (fromPane('settingsForm')[0]!.fields as { key: string }[]).map(field => field.key);
  assert.ok(keys.includes('claudePath'));
  for (const hidden of CHROME_HIDDEN_SETTINGS) assert.ok(!keys.includes(hidden), `${hidden} is not offered in Chrome`);

  // Remote-only features answer with a pointer to the hosts that run them.
  await pane({ type: 'remotePair' });
  await wait(() => fromPane('toast').some(toast => String(toast.text).includes('desktop app or VS Code')));

  // Open folder: the in-view picker browses from the parent of the open folder; choosing reloads the page.
  await pane({ type: 'openFolder' });
  await wait(() => fromPane('picker').some(picker => !picker.loading));
  let picker = fromPane('picker').filter(picker => !picker.loading).at(-1)!;
  const index = (label: string) => (picker.items as { label: string }[]).findIndex(item => item.label === label);
  assert.equal(picker.title, 'Open a project folder');
  await pane({ type: 'picked', id: picker.id, index: index('second/') });
  await wait(() => fromPane('picker').filter(next => !next.loading && next.id !== picker.id).length > 0);
  picker = fromPane('picker').filter(next => !next.loading).at(-1)!;
  await pane({ type: 'picked', id: picker.id, index: 0 });
  await wait(() => sent.some(message => message.jarvisChrome === 'reload'));
  assert.equal(host.folder, second);
  assert.equal(JSON.parse(await readFile(join(data, 'state.json'), 'utf8')).global.lastFolder, second);

  // Closing the panel stops voice and speech; it is not passed to the workspace as a view message.
  await host.receive({ jarvisChrome: 'hidden' });
});
