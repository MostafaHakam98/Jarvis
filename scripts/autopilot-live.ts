// A real Autopilot run against your real Claude Code and Codex logins, in a throwaway Git repository under .tmp.
// It plans, edits, verifies, reviews (with Codex), commits, opens a gate by its check and runs the endpoint check, using
// the same engine and background sessions as the desktop app, VS Code and the executor. It uses some of your plan quota.
//   node --import tsx scripts/autopilot-live.ts            (Claude works, Codex reviews)
//   node --import tsx scripts/autopilot-live.ts codex      (Codex works, Claude reviews)
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ClaudeAgent, type ClaudeSdk } from '../apps/vscode/src/agents/claude.js';
import { CodexAgent } from '../apps/vscode/src/agents/codex.js';
import { AntigravityAgent } from '../apps/vscode/src/agents/antigravity.js';
import type { AgentId } from '../apps/vscode/src/agents/types.js';
import type { Platform, Secrets } from '../apps/vscode/src/platform.js';
import { DesktopSettings } from '../apps/desktop/src/settings.js';
import { JsonFile, memento } from '../apps/desktop/src/store.js';
import type { DesktopState } from '../apps/desktop/src/platform.js';
import { routineSession } from '../apps/desktop/src/remote/routine-session.js';
import { Missions, type MissionSpec } from '../apps/desktop/src/remote/missions.js';
import { Autopilots } from '../apps/desktop/src/remote/autopilot.js';
import { Outbox } from '../apps/desktop/src/remote/outbox.js';
import { presetRules, DEFAULT_LIMITS } from '../apps/desktop/src/remote/autopilot-policy.js';

const worker = (process.argv[2] === 'codex' ? 'codex' : 'claude') as AgentId;
const reviewer: AgentId = worker === 'claude' ? 'codex' : 'claude';
const started = Date.now();
const root = resolve('.tmp/autopilot-live', `run-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const repo = join(root, 'calc'); const data = join(root, 'data');
await mkdir(repo, { recursive: true }); await mkdir(data, { recursive: true });
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'calc', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
await writeFile(join(repo, 'math.js'), '// Small math helpers.\n');
await writeFile(join(repo, 'AGENTS.md'), '# Agent notes\n\nPlain ES modules, no dependencies. Tests use node:test and live next to the code as *.test.js.\n');
await mkdir(join(repo, 'docs'));
await writeFile(join(repo, 'docs/roadmap.md'), `# Calc roadmap

## M0 Ideas
- [ ] Not this milestone

## M1 Basics
- [ ] Add \`add(a, b)\` to \`math.js\` with a test in \`math.test.js\`
  Export it as a named export.
- [ ] Gate: Confirm the add helper exists (until \`test -f math.test.js\`)
- [ ] Add \`multiply(a, b)\` to \`math.js\` with a test

**Acceptance criteria**
- [ ] \`npm test\` passes with tests for both helpers
`);
git('init', '-q', '-b', 'main'); git('add', '-A'); git('-c', 'user.name=Jarvis Live', '-c', 'user.email=live@jarvis.local', 'commit', '-q', '-m', 'Start');
git('config', 'user.name', 'Jarvis Live'); git('config', 'user.email', 'live@jarvis.local');

const bundledSdk = () => import(pathToFileURL(resolve('apps/vscode/dist/claude-agent-sdk.mjs')).href) as Promise<ClaudeSdk>;
// Fresh agents per session, like the hosts: closing a session's chat closes its agents.
const agents = () => ({ antigravity: new AntigravityAgent(() => 'agy', () => ''), claude: new ClaudeAgent(() => 'claude', () => '', bundledSdk), codex: new CodexAgent(() => 'codex', () => '') });
const state = new JsonFile<DesktopState>(join(data, 'state.json'), { global: {}, folders: {} });
const settings = new DesktopSettings(new JsonFile<Record<string, unknown>>(join(data, 'settings.json'), {}));
await settings.update('remoteModeCeiling', 'auto');
const inert = () => ({ dispose() {} });
const secrets: Secrets = { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: inert };
const platform = (path: string, scope: { workspace: Record<string, unknown>; global: Record<string, unknown> }): Platform => ({
  folder: { path, name: basename(path) }, storage: join(data, 'resources'), workStorage: data, resource: (name: string) => join(resolve('apps/vscode/resources'), name), remote: true,
  settings, workspaceState: memento(state, () => scope.workspace), globalState: memento(state, () => scope.global), secrets,
  post() {}, onMessage: inert, onHidden: inert, async copy() {}, async pick() { return undefined; }, async chooseFiles() { return []; }, async saveFile() { return undefined; },
  async openSettings() {}, async voiceKey() { return undefined; }, progress: (_: unknown, task: () => unknown) => task(),
} as unknown as Platform);
const pairing = { userId: 'live', chatId: 'live', pairedAt: 0 };
const reports: string[] = [];
const outbox = new Outbox({ state, send: async delivery => { reports.push(`${delivery.subject}\n${delivery.text}`); return undefined; } });
let autopilots!: Autopilots;
const turns: { spec: string; agent: AgentId; ms: number; ok: boolean }[] = [];
/** One real agent turn in its own background session, exactly as the hosts run mission steps. */
const run = async (spec: MissionSpec, signal: AbortSignal) => {
  const scope = { workspace: {}, global: {} };
  // The same per-provider mapping as the hosts (controller.ts): Claude and Codex run unattended in full mode, so Jarvis
  // answers their requests within its refusal list (Codex in its sandbox without network); only Gemini, which cannot ask
  // Jarvis, drops to auto. In auto mode nobody here would answer Codex's requests, so its turn would wait until it times out.
  const mode = spec.mode === 'full' && spec.agent === 'antigravity' ? 'auto' : spec.mode;
  // The session works where the mission works: its branch worktree when it has one, as the host's worktreeOf() resolves it.
  const session = routineSession({ id: spec.session, name: spec.name, agent: spec.agent, mode, prompt: spec.prompt, ...(spec.allow ? { allow: spec.allow } : {}) } as never,
    platform(spec.workdir ?? spec.repositoryPath, scope), () => 'auto', () => {}, agents());
  const began = Date.now(); let ok = false;
  process.stdout.write(`  … ${spec.name} (${spec.agent}, ${mode})\n`);
  try { const reply = await session.run(signal); ok = true; return reply; }
  finally { autopilots.usage(spec.agent, session.usage?.(), ok); turns.push({ spec: spec.name, agent: spec.agent, ms: Date.now() - began, ok }); session.dispose(); }
};
const missions = new Missions({ state, outbox, pairing: () => pairing, available: () => true, resolve: () => ({ path: repo }), run,
  provider: mission => autopilots.provider(mission), limited: (mission, resetsAt) => autopilots.limited(mission, resetsAt), blocked: () => autopilots.busy });
autopilots = new Autopilots({ state, outbox, missions, pairing: () => pairing, available: () => true, autoAllowed: () => true, resolve: () => ({ path: repo }), run,
  ask: async (_autopilot, decision) => { console.log(`  ? asked the owner: ${decision.kind}: ${decision.text.split('\n')[0]}`); } });
await autopilots.define({ name: 'calc-live', repository: 'calc', endpoint: 'Milestone M1 of docs/roadmap.md is done: add and multiply exist with passing tests.', acceptance: [],
  doneWhen: 'npm test', roadmapFile: 'docs/roadmap.md', roadmapSection: 'M1', playbook: 'Keep changes minimal. Do not add dependencies.', agent: worker, fallbacks: [reviewer], reviewer, mode: 'full',
  rules: presetRules('hands-off'), answerWithinHours: 0, whileWaiting: 'continue', digestHours: 0, destinations: ['telegram'], commit: true, branch: 'FT-calc-m1-HA', afterItem: undefined,
  limits: { ...DEFAULT_LIMITS, itemMinutes: 25, hours: 1 } }, repo);
const { checks } = await autopilots.start('calc-live');
console.log(`Autopilot started in ${repo} (${worker} works, ${reviewer} reviews). Checks: ${checks.map(check => `${check.label}=${check.level}`).join(', ')}`);
let shown = 0;
const deadline = started + 45 * 60_000;
while (Date.now() < deadline) {
  await missions.tick(); await autopilots.tick();
  const autopilot = autopilots.find('calc-live');
  for (const entry of autopilot.log.slice(shown)) console.log(`  ${new Date(entry.at).toISOString().slice(11, 19)} ${entry.text}`);
  shown = autopilot.log.length;
  if (autopilot.state === 'done' || autopilot.state === 'stopped') break;
  // The gate checks every 5 minutes in production; the live run does not wait that long.
  for (const item of autopilot.items) if (item.kind === 'gate' && item.state === 'waiting') delete item.polledAt;
  await new Promise(done => setTimeout(done, 1500));
}
const autopilot = autopilots.find('calc-live');
console.log('\n== Result');
console.log(`State ${autopilot.state}, endpoint ${autopilot.verdict ?? 'not evaluated'}, ${Math.round((Date.now() - started) / 60_000)} min, ${turns.length} real agent turns (${turns.filter(turn => !turn.ok).length} failed).`);
for (const item of autopilot.items) console.log(`  ${item.state.padEnd(8)} ${item.kind === 'gate' ? 'Gate: ' : ''}${item.text}${item.commit ? `  [${item.commit}]` : ''}${item.verdict ? `  (${item.verdict})` : ''}${item.note ? `  ${item.note}` : ''}`);
console.log(`Branch ${git('rev-parse', '--abbrev-ref', 'HEAD')}; commits:\n${git('log', '--oneline', 'main..HEAD') || '  (none)'}`);
console.log(`Roadmap file now:\n${(await readFile(join(repo, 'docs/roadmap.md'), 'utf8')).split('\n').filter(line => /\[.\]/.test(line)).join('\n')}`);
let tests = '';
try { tests = execFileSync('npm', ['test'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { tests = String((error as { stdout?: string }).stdout ?? error); }
// node --test prints "ℹ pass 4" (spec reporter) or "# pass 4" (TAP), depending on the version and terminal.
console.log(`npm test now: ${/(?:#|ℹ) fail 0\b/.test(tests) ? 'passes' : 'FAILS'} (${(/(?:#|ℹ) pass (\d+)/.exec(tests) ?? [])[1] ?? '?'} passing)`);
console.log(`Quota observed: ${JSON.stringify(state.data.global.autopilotQuota)}`);
console.log(`Final report sent: ${reports.length ? 'yes' : 'no'}`);
await writeFile(join(root, 'result.json'), JSON.stringify({ worker, reviewer, state: autopilot.state, verdict: autopilot.verdict, items: autopilot.items, log: autopilot.log, turns, reports }, null, 2));
process.exit(autopilot.state === 'done' && autopilot.verdict === 'reached' ? 0 : 1);
