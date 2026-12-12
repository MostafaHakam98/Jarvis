// Live end-to-end check against the real Claude Code and Codex CLIs, using your existing logins.
// It runs a few small turns in a throwaway folder and uses a little of your plan's usage.
//   npm run test:live            (both agents)
//   npm run test:live -- codex   (one agent)
import { mkdtemp, mkdir, writeFile, readFile, realpath, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Chat, type ConversationRef, type Entry } from '../apps/vscode/src/chat.js';
import { ClaudeAgent, type ClaudeSdk } from '../apps/vscode/src/agents/claude.js';
import { AntigravityAgent } from '../apps/vscode/src/agents/antigravity.js';
import { CodexAgent } from '../apps/vscode/src/agents/codex.js';
import type { AgentId } from '../apps/vscode/src/agents/types.js';

const only = process.argv[2] as AgentId | undefined;
const bundledSdk = () => import(pathToFileURL(resolve('apps/vscode/dist/claude-agent-sdk.mjs')).href) as Promise<ClaudeSdk>;
const agents = { antigravity: new AntigravityAgent(() => 'agy', () => ''), claude: new ClaudeAgent(() => 'claude', () => '', bundledSdk), codex: new CodexAgent(() => 'codex', () => '') };
let failures = 0;
const check = (ok: boolean, label: string, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`); if (!ok) failures++; };
const exists = (path: string) => access(path).then(() => true, () => false);

for (const id of (only ? [only] : ['claude', 'codex']) as AgentId[]) {
  console.log(`\n== ${id}`);
  const cwd = await realpath(await mkdtemp(join(tmpdir(), `jarvis-live-${id}-`)));
  const memory = new Map<AgentId, ConversationRef | undefined>();
  let autoAnswer: 'allow' | 'deny' = 'allow';
  const asked: string[] = [];
  const chat: Chat = new Chat(agents, cwd, { conversation: agent => memory.get(agent), remember: (agent, value) => memory.set(agent, value) }, patch => {
    // Play the user: answer approvals as they appear in the view.
    if (patch.type === 'entry' && patch.entry.kind === 'ask' && patch.entry.state === 'pending') {
      const entry = patch.entry;
      asked.push(entry.ask.kind === 'permission' ? entry.ask.title : entry.ask.kind);
      queueMicrotask(() => chat.answer(entry.id, entry.ask.kind === 'plan' ? { kind: 'plan', approve: false } : entry.ask.kind === 'questions' ? { kind: 'questions', answers: ['skip'] } : { kind: 'permission', decision: autoAnswer }));
    }
  }, id, 'ask');
  const errors = () => chat.transcript.filter((entry): entry is Extract<Entry, { kind: 'notice' }> => entry.kind === 'notice').map(entry => entry.text).join(' | ');
  const replies = (from: number) => chat.transcript.slice(from).filter(entry => entry.kind === 'assistant').map(entry => (entry as { text: string }).text).join('\n');

  const creating = chat.send('Create a file named hello.txt in the current folder containing exactly the text: hi from jarvis. Then reply with the single word DONE.');
  await chat.send('What is the exact name of the file you just created? Reply with only the file name.');
  check(chat.state.queue?.length === 1, 'follow-up queues while agent is working');
  await creating;
  check(chat.transcript.filter(entry => entry.kind === 'done').length === 2, 'both queued turns finish without interruption', errors());
  const followup = chat.transcript.findIndex((entry, index) => index > 0 && entry.kind === 'user');
  check(/hello\.txt/i.test(replies(followup)), 'queued follow-up remembers the file', `${replies(followup)} ${errors()}`);
  check(!!chat.state.conversation?.id, 'new conversation gets an id', errors());
  check(asked.length > 0, `asks before changing files (asked: ${asked.join('; ') || 'nothing'})`);
  const content = await readFile(join(cwd, 'hello.txt'), 'utf8').catch(() => '');
  check(content.includes('hi from jarvis'), 'file created after approval', errors());
  check(chat.transcript.some(entry => entry.kind === 'tool'), 'tool activity shown in the view');
  check(chat.transcript.some(entry => entry.kind === 'done'), 'turn finished', errors());

  const first = chat.state.conversation?.id;
  const before = chat.transcript.length;
  await chat.send('What is the exact name of the file you just created? Reply with only the file name.');
  check(/hello\.txt/i.test(replies(before)), 'follow-up resumes the same conversation (remembers the file)', `${replies(before)} ${errors()}`);
  check(chat.state.conversation?.id === first, 'conversation id is stable across turns', `${first} -> ${chat.state.conversation?.id}`);

  const listed = await agents[id].list(cwd).catch(error => { check(false, 'list conversations', String(error)); return []; });
  check(listed.some(item => item.id === first), `conversation appears in the picker (${listed.length} listed)`);
  const history = await agents[id].history(cwd, first!).catch(() => []);
  check(history.some(item => item.role === 'user' && item.text.includes('hello.txt')), `history loads (${history.length} messages)`);

  // A synthetic project skill verifies discovery and actual headless invocation, without using personal skill contents.
  const skillDirectory = join(cwd, id === 'codex' ? '.agents' : '.claude', 'skills', 'jarvis-fixture');
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(join(skillDirectory, 'SKILL.md'), '---\nname: jarvis-fixture\ndescription: A synthetic Jarvis integration test skill.\n---\nFor this test, reply with exactly SKILLPONG and nothing else. Do not change files or run commands.\n');
  const catalog = await agents[id].catalog(cwd);
  const skill = catalog.skills.find(item => item.name === 'jarvis-fixture');
  check(!!skill, 'discovers a synthetic workspace skill through the native CLI');
  if (skill) {
    const start = chat.transcript.length;
    await chat.send('/jarvis-fixture run the fixture', false, { skills: [skill] });
    check(/SKILLPONG/.test(replies(start)), 'native skill invocation loads the fixture instructions', `${replies(start)} ${errors()}`);
  }

  chat.setMode('plan'); autoAnswer = 'deny'; asked.length = 0;
  await chat.send('Delete hello.txt.');
  check(await exists(join(cwd, 'hello.txt')), 'plan mode leaves files untouched', errors());
  console.log(`      folder: ${cwd}`);
}
for (const agent of Object.values(agents)) agent.dispose();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll live checks passed');
process.exit(failures ? 1 : 0);
