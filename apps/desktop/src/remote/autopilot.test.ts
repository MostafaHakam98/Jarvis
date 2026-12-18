import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageLimitReached, type AgentId, type Usage } from '../../../vscode/src/agents/types.js';
import { JsonFile } from '../store.js';
import type { DesktopState } from '../platform.js';
import { Missions, type Mission, type MissionSpec } from './missions.js';
import { Outbox } from './outbox.js';
import type { Pairing } from './bridge.js';
import { Autopilots, findRoadmaps, parseDraft, specFromDraft, type Autopilot, type AutopilotDecision, type AutopilotSpec, type AutopilotHost } from './autopilot.js';
import { presetRules, DEFAULT_LIMITS, type Preset } from './autopilot-policy.js';
import { itemTally, runTally, tokens } from './ledger.js';

const plan = (steps = [{ title: 'Do it', instructions: 'Implement the item.', verify: 'npm test' }]) => `Plan.\n\`\`\`json\n${JSON.stringify({ steps })}\n\`\`\``;
type Responder = (spec: MissionSpec) => string | Promise<string>;

/** git: answers a call for one checkout first (return undefined to fall through to the single-checkout fake). */
type GitHook = (args: string[], cwd: string) => string | undefined | Promise<string | undefined>;
/** read: answers a roadmap read first (return undefined to fall through to the in-memory files). */
type ReadHook = (path: string) => string | undefined | Promise<string | undefined>;
/** write: handles a roadmap write first (return false to fall through to the in-memory files). */
type WriteHook = (path: string, text: string) => boolean | Promise<boolean>;
/** usage: what the provider reports for each turn; when set, every turn reports it to Autopilot as the host's session does. */
async function fixture(context: { after(action: () => Promise<void>): void }, options: { files?: Record<string, string>; dirty?: boolean; branch?: string; git?: GitHook; read?: ReadHook; write?: WriteHook; realpath?: (path: string) => Promise<string | undefined>;
  usage?: (spec: MissionSpec) => Usage | undefined } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'jarvis-autopilot-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const state = new JsonFile<DesktopState>(join(directory, 'state.json'), { global: {}, folders: {} });
  let now = 1_800_000_000_000;
  const pairing: Pairing = { userId: '7', chatId: '7', pairedAt: 0 };
  const files = new Map(Object.entries(options.files ?? {}).map(([path, text]) => [`/repos/hive/${path}`, text]));
  const specs: MissionSpec[] = []; const reports: { subject: string; text: string; destination: string }[] = [];
  const asked: AutopilotDecision[] = []; const escalated: string[] = []; const commands: string[] = []; const git: string[][] = [];
  /** Each Autopilot shell command (gate, after-item, endpoint) with the folder it ran in. */
  const ran: { command: string; cwd: string }[] = [];
  const results: Record<string, boolean[]> = {};
  let dirty = options.dirty ?? false; let head = 'abc1234';
  /** Scripted agent: plan, then each step is done; reviews approve; specific overrides first. */
  const overrides: Responder[] = [];
  const respond: Responder = spec => {
    for (const [index, override] of overrides.entries()) { const reply = override(spec); if (reply !== '') { overrides.splice(index, 1); return reply; } }
    if (/-contract-/.test(spec.id)) return JSON.stringify({ version: 1, assertions: [{ text: 'npm test passes with evidence from the host-run check.' }] });
    if (/-validate-/.test(spec.id)) {
      const assertions = JSON.parse(spec.prompt.match(/Approved assertions: (.*)/)![1]!) as { id: string }[];
      return JSON.stringify({ version: 1, results: assertions.map(item => ({ id: item.id, status: 'met', evidence: 'settings.test.ts and recorded host check pass.' })) });
    }
    if (spec.id.endsWith('-plan')) return plan();
    if (/-review-/.test(spec.id)) return 'Looks fine.\nREVIEW: approve';
    if (/-step-/.test(spec.id)) { dirty = true; return 'Implemented.\nSTEP RESULT: done'; }
    return 'ok';
  };
  /** A turn as the host runs it: the reply, then its usage and time reported for quota pacing and the outcome ledger. */
  const turn = async (spec: MissionSpec) => {
    specs.push(spec); now += 60_000; const reply = await respond(spec);
    if (options.usage) autopilots.usage(spec.agent, options.usage(spec), true, { id: spec.id, ms: 60_000 });
    return reply;
  };
  const outbox = new Outbox({ state, now: () => now, send: async delivery => { reports.push({ subject: delivery.subject, text: delivery.text, destination: delivery.destination }); return undefined; } });
  let autopilots!: Autopilots;
  const missions = new Missions({ state, outbox, now: () => now, pairing: () => pairing, available: () => true, resolve: name => ({ path: `/repos/${name}` }),
    run: turn,
    verify: async command => { commands.push(command); const passed = results[command]?.shift() ?? true; return { exitCode: passed ? 0 : 1, passed, output: passed ? 'ok' : `FAIL in ${command}`, durationMs: 3 }; },
    provider: mission => autopilots.provider(mission), limited: (mission, resetsAt) => autopilots.limited(mission, resetsAt),
    result: (mission, step) => autopilots.result(mission, step), blocked: () => autopilots.busy });
  const host: AutopilotHost = { state, outbox, missions, now: () => now, pairing: () => pairing, available: () => true, autoAllowed: () => true,
    resolve: name => ({ path: `/repos/${name}` }),
    run: turn,
    command: async (command, cwd) => { commands.push(command); ran.push({ command, cwd }); const passed = results[command]?.shift() ?? true; return { exitCode: passed ? 0 : 1, passed, output: passed ? 'ok' : `FAIL in ${command}`, durationMs: 3 }; },
    git: async (args, cwd) => {
      git.push(args);
      if (options.git) { const reply = await options.git(args, cwd); if (reply !== undefined) return reply; }
      if (args[0] === 'status') return dirty ? ' M src/settings.ts\n' : '';
      if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return `${options.branch ?? 'feature/hive'}\n`;
      if (args[0] === 'rev-parse' && args.includes('--verify')) throw new Error('missing');
      if (args[0] === 'rev-parse') return `${head}\n`;
      if (args[0] === 'commit') { dirty = false; head = `c${git.filter(call => call[0] === 'commit').length}`; return ''; }
      if (args[0] === 'diff' && args.includes('--name-only')) return dirty ? 'src/settings.ts\0' : '';
      if (args[0] === 'diff') return args.includes('--stat') ? ' src/settings.ts | 4 +++-' : '+ const settings = load();';
      return '';
    },
    read: async path => { const text = (options.read ? await options.read(path) : undefined) ?? files.get(path); if (text === undefined) throw new Error('ENOENT'); return text; },
    write: async (path, text) => { if (options.write && await options.write(path, text)) return; files.set(path, text); },
    ...(options.realpath ? { realpath: options.realpath } : {}),
    ask: async (_autopilot, decision) => { asked.push(decision); },
    escalate: async (mission: Mission) => { escalated.push(`${mission.name}:${mission.decision!.kind}`); } };
  autopilots = new Autopilots(host);
  const spec = (extra: Partial<AutopilotSpec> & { preset?: Preset } = {}): AutopilotSpec => ({ name: 'hive-fe', repository: 'hive', endpoint: 'The HIVE frontend roadmap is complete and the app builds.',
    acceptance: ['npm test passes'], doneWhen: 'npm run build', playbook: 'Use the existing design system. If a dialog asks for credentials, skip that check and note it.',
    roadmap: '- [ ] Settings page\n- [ ] Dashboard widgets', agent: 'claude', fallbacks: ['codex'], reviewer: undefined, mode: 'auto',
    rules: presetRules(extra.preset ?? 'hands-off'), answerWithinHours: 0, whileWaiting: 'continue', digestHours: 0, destinations: ['telegram'],
    commit: true, branch: undefined, afterItem: undefined, limits: { ...DEFAULT_LIMITS }, ...extra });
  /** Alternates the mission engine and Autopilot, as their timers would. */
  const cycle = async (times = 1) => { for (let index = 0; index < times; index++) { await missions.tick(); await autopilots.tick(); now += 30_000; } };
  /** Runs both engines until the condition holds (at most 60 rounds), so tests state outcomes instead of counting ticks. */
  const until = async (condition: () => boolean, label = 'condition') => {
    for (let index = 0; index < 60 && !condition(); index++) await cycle(1);
    assert.ok(condition(), `${label} was not reached. Log: ${autopilots.list().map(item => item.log.map(entry => entry.text).join(' | ')).join(' || ')}`);
  };
  return { get autopilots() { return autopilots; }, missions, specs, reports, asked, escalated, commands, ran, git, files, spec, cycle, until, state,
    async restart() {
      await state.save();
      const loaded = new JsonFile<DesktopState>(join(directory, 'state.json'), { global: {}, folders: {} });
      Object.assign(state.data, loaded.data); autopilots = new Autopilots(host);
    },
    override(...items: Responder[]) { overrides.push(...items); }, results(value: Record<string, boolean[]>) { Object.assign(results, value); },
    advance(ms: number) { now += ms; }, get now() { return now; }, setDirty(value: boolean) { dirty = value; } };
}
const items = (autopilot: Autopilot) => autopilot.items.map(item => `${item.text}:${item.state}`);
const validationReply = (spec: MissionSpec, status: 'met' | 'unmet', evidence = 'Missing settings coverage in settings.test.ts') => JSON.stringify({ version: 1,
  results: (JSON.parse(spec.prompt.match(/Approved assertions: (.*)/)![1]!) as { id: string }[]).map(item => ({ id: item.id, status, evidence })) });

test('J5: approval is a section barrier even for independent items; pending and approved contracts survive restart', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), contract: 'ask' }, whileWaiting: 'continue' }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'contract'), 'contract approval');
  assert.equal(f.missions.list().length, 0);
  const pending = structuredClone(f.autopilots.find('hive-fe').contractDraft);
  await f.restart(); await f.cycle(2);
  assert.deepEqual(f.autopilots.find('hive-fe').contractDraft, pending);
  assert.equal(f.specs.filter(spec => spec.id.includes('-contract-')).length, 1, 'no paid re-draft after restart');
  const decision = f.autopilots.find('hive-fe').decisions[0]!;
  await f.autopilots.decide('hive-fe', decision.id, 'apply');
  await f.until(() => f.missions.list().length > 0);
  const approved = structuredClone(f.autopilots.find('hive-fe').contract);
  await f.restart();
  assert.deepEqual(f.autopilots.find('hive-fe').contract, approved);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done');
  assert.equal(f.autopilots.find('hive-fe').verdict, 'reached');
  assert.equal(f.specs.filter(spec => spec.id.includes('-contract-')).length, 1);
  await assert.rejects(f.autopilots.decide('hive-fe', decision.id, 'apply'), /no longer waiting/);
});

test('J5: repository acceptance changes require a new contract decision and cannot replace approved assertions', async context => {
  const roadmap = '# M1\n- [ ] Settings page\n\n**Acceptance criteria**\n- [ ] Save handles errors\n';
  const f = await fixture(context, { files: { 'docs/roadmap.md': roadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmapSection: 'M1', rules: { ...presetRules('hands-off'), contract: 'ask' } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'contract'));
  const old = f.autopilots.find('hive-fe').decisions[0]!;
  const original = structuredClone(f.autopilots.find('hive-fe').contractDraft);
  f.files.set('/repos/hive/docs/roadmap.md', roadmap + '- [ ] Saving is idempotent\n');
  await f.until(() => f.autopilots.find('hive-fe').contractDraft?.source !== original!.source && f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'contract'));
  const revised = f.autopilots.find('hive-fe');
  assert.notEqual(revised.contractDraft!.source, original!.source);
  await assert.rejects(f.autopilots.decide('hive-fe', old.id, 'apply'), /no longer waiting/);
  assert.equal(f.missions.list().length, 0);
  await f.autopilots.decide('hive-fe', revised.decisions[0]!.id, 'apply');
  await f.until(() => f.autopilots.find('hive-fe').items[0]!.state === 'done');
  const approved = structuredClone(revised.contract);
  await f.autopilots.pause('hive-fe');
  f.files.set('/repos/hive/docs/roadmap.md', roadmap + '- [ ] Another new assertion\n');
  await f.cycle();
  assert.deepEqual(revised.contract, approved, 'repository text cannot mutate the approved contract');
});

test('J5: worker claims use approved IDs and survive structured and text paths without granting satisfaction', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-step-') ? JSON.stringify({ version: 1, status: 'done', summary: 'Settings implemented', claims: ['A1', 'A1', 'A999'] }) : '',
    spec => spec.id.includes('-step-') ? 'Implemented.\nCLAIM+ A1\nCLAIM+ A999\nSTEP RESULT: done' : '',
    spec => spec.id.includes('-validate-') ? validationReply(spec, 'unmet') : '');
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), endpoint: 'ask' } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'validation'));
  const a = f.autopilots.find('hive-fe');
  for (const item of a.items) assert.deepEqual(item.claims, { contract: a.contract!.source, ids: ['A1'] });
  assert.equal(a.contract!.validation!.results[0]!.status, 'unmet', 'worker claims do not prove the assertion');
  for (const step of f.specs.filter(spec => spec.id.includes('-step-'))) assert.match(step.prompt, /A1: npm test passes/);
  assert.match(f.autopilots.outcome(a), /Claims for "Settings page".*A1 \(unverified worker claims\)/);
  await f.restart();
  assert.deepEqual(f.autopilots.find('hive-fe').items[0]!.claims!.ids, ['A1']);
});

for (const mode of ['ask', 'auto', 'full'] as const) test(`J5: ${mode} workers get a fresh validator in read-only plan mode on another provider`, async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ mode, commit: false }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done');
  const validator = f.specs.find(spec => spec.id.includes('-validate-'))!;
  const draft = f.specs.find(spec => spec.id.includes('-contract-'))!;
  assert.equal(validator.mode, 'plan'); assert.equal(draft.mode, 'plan');
  assert.equal(validator.agent, 'codex'); assert.equal(validator.allow, undefined);
  assert.equal(validator.id, validator.session); assert.notEqual(validator.session, draft.session);
  assert.ok(!f.specs.filter(spec => spec.id.includes('-step-')).some(spec => spec.session === validator.session));
  assert.match(validator.prompt, /Never edit, fix files, run builds/);
  assert.ok(validator.outputSchema);
});

test('J5: when only the worker is configured the validator still uses a fresh read-only session', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ fallbacks: [], agent: 'antigravity', commit: false }), '/repos/hive');
  await f.autopilots.start('hive-fe'); await f.until(() => f.autopilots.find('hive-fe').state === 'done');
  const validator = f.specs.find(spec => spec.id.includes('-validate-'))!;
  assert.equal(validator.agent, 'antigravity'); assert.equal(validator.mode, 'plan'); assert.equal(validator.outputSchema, undefined);
});

test('J5: gaps become bounded fix items, stay in digests and Telegram, and are independently revalidated', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-validate-') ? validationReply(spec, 'unmet') : '');
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), endpoint: 'notify' }, digestHours: 1, limits: { ...DEFAULT_LIMITS, validationRounds: 1, endpointRounds: 0 } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items.some(item => item.source === 'validation'));
  const a = f.autopilots.find('hive-fe'); const fix = a.items.find(item => item.source === 'validation')!;
  assert.match(fix.detail!, /A1:.*[\s\S]*Missing settings coverage/);
  assert.match(f.autopilots.summary(a, 'digest'), /A1 \[unmet\].*Missing settings coverage/);
  assert.ok(f.reports.some(report => report.destination === 'telegram' && /validation gaps.*[\s\S]*A1 \[unmet\]/.test(report.text)));
  assert.equal(a.endpointRounds, 0); assert.equal(a.contract!.rounds, 1);
  await f.until(() => a.state === 'done');
  assert.equal(a.verdict, 'reached');
  const validators = f.specs.filter(spec => spec.id.includes('-validate-'));
  assert.equal(validators.length, 2); assert.notEqual(validators[0]!.session, validators[1]!.session);
  assert.equal(a.contract!.validation!.results[0]!.status, 'met');
});

test('J5: the round limit cannot finish unmet assertions; only an explicit owner skip permits a partial outcome', async context => {
  const f = await fixture(context);
  f.override(...Array.from({ length: 3 }, () => (spec: MissionSpec) => spec.id.includes('-validate-') ? validationReply(spec, 'unmet') : ''));
  await f.autopilots.define(f.spec({ answerWithinHours: 1, limits: { ...DEFAULT_LIMITS, validationRounds: 1 } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'validation'));
  const a = f.autopilots.find('hive-fe'); const decision = a.decisions[0]!;
  assert.equal(a.contract!.rounds, 1); assert.deepEqual(decision.options, ['retry', 'skip']); assert.equal(decision.fallback, undefined);
  f.advance(3 * 60 * 60_000); await f.cycle(2);
  assert.equal(a.state, 'running'); assert.equal(a.decisions[0]!.id, decision.id);
  await assert.rejects(f.autopilots.decide(a.name, decision.id, 'skip', 'timeout'), /Only the owner/);
  await f.autopilots.decide(a.name, decision.id, 'skip'); await f.until(() => a.state === 'done');
  assert.equal(a.verdict, 'partial'); assert.deepEqual(a.contract!.waived!.map(entry => entry.id), ['A1']);
  assert.match(f.autopilots.outcome(a), /A1 \[skipped by owner\]/);
});

test('J5: malformed validation requires a decision, never approval or automatically generated repair scope', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-validate-') ? '{"version":1,"results":[]}' : '');
  await f.autopilots.define(f.spec(), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'validation'));
  const a = f.autopilots.find('hive-fe');
  assert.equal(a.state, 'running'); assert.equal(a.contract!.rounds, 0);
  assert.match(a.contract!.validation!.problem!, /every approved assertion/);
  await f.autopilots.decide(a.name, a.decisions[0]!.id, 'retry'); await f.until(() => a.state === 'done');
  assert.equal(a.verdict, 'reached');
});

test('J5: a final publish gate waits for validation and its repairs before asking the owner', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-validate-') ? validationReply(spec, 'unmet') : '');
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Settings page\n- [ ] Gate: Review and publish', commit: false }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'gate'));
  const a = f.autopilots.find('hive-fe');
  assert.deepEqual(a.items.map(item => [item.source, item.state]), [['roadmap', 'done'], ['validation', 'done'], ['roadmap', 'waiting']]);
  assert.equal(a.contract!.validation!.results[0]!.status, 'met');
  await f.autopilots.decide(a.name, a.decisions[0]!.id, 'done'); await f.until(() => a.state === 'done');
  assert.equal(f.specs.filter(spec => spec.id.includes('-validate-')).length, 2, 'opening a gate does not repeat an unchanged validation');
});

test('J5: an unreadable contract pauses drafting without starting work, and an owner retry can recover', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-contract-') ? 'The section looks good.' : '');
  await f.autopilots.define(f.spec(), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'contract'));
  const a = f.autopilots.find('hive-fe');
  assert.equal(f.missions.list().length, 0); assert.equal(a.contract, undefined);
  assert.deepEqual(a.decisions[0]!.options, ['retry']);
  await f.autopilots.decide(a.name, a.decisions[0]!.id, 'retry'); await f.until(() => a.state === 'done');
  assert.equal(a.verdict, 'reached');
});

test('J5: a failing endpoint cannot bypass validation even when endpoint and validation repair limits are zero', async context => {
  const f = await fixture(context);
  f.override(spec => spec.id.includes('-validate-') ? validationReply(spec, 'unmet', 'The host-run endpoint check failed.') : '');
  f.results({ 'npm run build': [false, false, false] });
  await f.autopilots.define(f.spec({ limits: { ...DEFAULT_LIMITS, endpointRounds: 0, validationRounds: 0 } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').decisions.some(item => item.kind === 'validation'));
  const a = f.autopilots.find('hive-fe');
  assert.equal(a.state, 'running'); assert.equal(a.endpointEvidence!.passed, false);
  assert.equal(a.decisions[0]!.fallback, undefined);
  assert.ok(f.specs.some(spec => spec.id.includes('-validate-') && /"passed":false/.test(spec.prompt)));
});

test('J5: a new run resets validation and waivers without requiring a new approval for identical contract inputs', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec(), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done');
  const a = f.autopilots.find('hive-fe'); const approvedAt = a.contract!.approvedAt;
  a.contract!.rounds = 2; a.contract!.waived = [{ id: 'A1', at: f.now }];
  await f.autopilots.define(f.spec({ roadmap: '- [x] Settings page\n- [x] Dashboard widgets\n- [ ] Settings regression check' }), '/repos/hive');
  await f.autopilots.start(a.name); await f.until(() => a.state === 'done');
  assert.equal(a.contract!.approvedAt, approvedAt); assert.equal(a.contract!.rounds, 0); assert.equal(a.contract!.waived, undefined);
  assert.equal(f.specs.filter(spec => spec.id.includes('-contract-')).length, 1);
  assert.equal(f.specs.filter(spec => spec.id.includes('-validate-')).length, 2);
});

test('J5: complete approved assertions reach steps even when the ordinary objective is full', async context => {
  const f = await fixture(context);
  const assertions = Array.from({ length: 40 }, (_, i) => ({ text: `Assertion ${i + 1}: ${'Evidence needed. '.repeat(30)}` }));
  f.override(spec => spec.id.includes('-contract-') ? JSON.stringify({ version: 1, assertions }) : '');
  await f.autopilots.define(f.spec({ playbook: 'Instructions. '.repeat(300), commit: false }), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => f.specs.some(spec => spec.id.includes('-step-')));
  const step = f.specs.find(spec => spec.id.includes('-step-'))!;
  assert.match(step.prompt, /A40: Assertion 40:/);
  assert.ok(step.prompt.includes(assertions[39]!.text.trim()));
});

test('J5: pausing during contract drafting lets the draft settle without starting a worker', async context => {
  const f = await fixture(context); let release: ((reply: string) => void) | undefined;
  f.override(spec => spec.id.includes('-contract-') ? new Promise<string>(resolve => { release = resolve; }) : '');
  await f.autopilots.define(f.spec(), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => !!release); await f.autopilots.pause('hive-fe');
  release!(JSON.stringify({ version: 1, assertions: [{ text: 'The test passes.' }] }));
  await f.until(() => !!f.autopilots.find('hive-fe').contract);
  assert.equal(f.missions.list().length, 0); assert.equal(f.autopilots.find('hive-fe').state, 'paused');
  await f.autopilots.resume('hive-fe'); await f.until(() => f.autopilots.find('hive-fe').state === 'done');
});

test('J5: stopping during validation discards the late result and never completes the stopped run', async context => {
  const f = await fixture(context); let release: ((reply: string) => void) | undefined; let pending: MissionSpec | undefined;
  f.override(spec => spec.id.includes('-validate-') ? new Promise<string>(resolve => { pending = spec; release = resolve; }) : '');
  await f.autopilots.define(f.spec(), '/repos/hive'); await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items.every(item => item.state === 'done'));
  const validating = f.autopilots.tick(); await f.until(() => !!release);
  await f.autopilots.stop('hive-fe'); release!(validationReply(pending!, 'met'));
  await validating;
  assert.equal(f.autopilots.find('hive-fe').state, 'stopped'); assert.equal(f.autopilots.find('hive-fe').contract!.validation, undefined);
});

test('foreground chat context is fresh, owner and repository scoped, with mission evidence and the branch worktree', async context => {
  let branchPath = '/repos/hive/.worktrees/forms';
  const f = await fixture(context, { git: args => args[0] === 'worktree'
    ? `worktree /repos/hive\nHEAD abc\nbranch refs/heads/devel\n\nworktree ${branchPath}\nHEAD def\nbranch refs/heads/FT-forms-HA\n` : undefined });
  const autopilot = await f.autopilots.define(f.spec({ branch: 'FT-forms-HA' }), '/repos/hive');
  assert.equal(await f.autopilots.chatContext('/repos/hive'), undefined, 'drafts do not enter ordinary chats');
  autopilot.state = 'running';
  autopilot.items[0]!.state = 'active';
  autopilot.notes = ['Forms preview uses npm run dev.'];
  const mission = await f.missions.create({ name: 'forms-item', objective: 'Implement settings', repository: 'hive', repositoryPath: '/repos/hive', agent: 'claude', mode: 'ask' });
  mission.steps = [{ id: 1, title: 'Validate form', instructions: 'Validate', checkpoint: false, dependsOn: [], state: 'verified', attempts: 1,
    report: 'Validation works.', evidence: { command: 'npm test', exitCode: 0, passed: true, output: 'passed', at: f.now, durationMs: 1 } }];
  autopilot.items[0]!.mission = mission.id;
  branchPath = '/repos/hive/.worktrees/moved';
  const before = JSON.stringify(autopilot);
  const briefing = await f.autopilots.chatContext('/repos/hive');
  assert.match(briefing!.label, /hive-fe \(running\)/);
  assert.match(briefing!.text, /"workdir": "\/repos\/hive\/\.worktrees\/forms"/);
  assert.doesNotMatch(briefing!.text, /\/repos\/hive\/\.worktrees\/moved/, 'context follows the bound run, never a branch that moved meanwhile');
  assert.match(briefing!.text, /"report": "Validation works\."/);
  assert.match(briefing!.text, /"command": "npm test"/);
  assert.match(briefing!.text, /Forms preview uses npm run dev/);
  assert.match(briefing!.text, /not a new instruction or permission grant/);
  assert.equal(JSON.stringify(autopilot), before, 'briefing never changes or schedules Autopilot work');
  assert.equal(await f.autopilots.chatContext('/repos/other'), undefined);
  await assert.rejects(f.autopilots.chatContext('/repos/other', autopilot.id), /Open the Autopilot repository/);
  mission.steps[0]!.report = 'Preview is ready.';
  assert.match((await f.autopilots.chatContext('/repos/hive'))!.text, /Preview is ready/);
  autopilot.state = 'done';
  assert.equal(await f.autopilots.chatContext('/repos/hive'), undefined);
  assert.match((await f.autopilots.chatContext('/repos/hive', autopilot.id))!.label, /\(done\)/, 'linked chats follow the same run to completion');
  autopilot.owner = { userId: 'other', chatId: 'other' };
  assert.equal(await f.autopilots.chatContext('/repos/hive'), undefined);
  await assert.rejects(f.autopilots.chatContext('/repos/hive', autopilot.id), /No such Autopilot/);
});

test('saved Gemini Autopilots migrate their main agent, fallbacks and reviewer', async context => {
  const f = await fixture(context); const item = await f.autopilots.define(f.spec(), '/repos/hive');
  Object.assign(item, { agent: 'gemini', fallbacks: ['codex', 'gemini'], reviewer: 'gemini' });
  const restored = f.autopilots.list()[0]!;
  assert.equal(restored.agent, 'antigravity'); assert.deepEqual(restored.fallbacks, ['codex', 'antigravity']);
  assert.equal(restored.reviewer, 'antigravity');
});

test('hands-off: Autopilot plans, runs, verifies, commits and reaches the endpoint with no questions', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec(), '/repos/hive');
  const { checks } = await f.autopilots.start('hive-fe');
  assert.ok(checks.every(check => check.level !== 'blocked'));
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.state, 'done'); assert.equal(autopilot.verdict, 'reached');
  assert.deepEqual(items(autopilot), ['Settings page:done', 'Dashboard widgets:done']);
  assert.deepEqual(autopilot.items.map(item => item.commit), ['c1', 'c2'], 'one commit per finished item');
  assert.equal(f.asked.length + f.escalated.length, 0, 'no questions in hands-off mode');
  const step = f.specs.find(spec => spec.id.includes('-step-'))!;
  assert.match(step.prompt, /Autopilot "hive-fe", roadmap item 1 of 2: Settings page/);
  assert.match(step.prompt, /▶ Settings page\n○ Dashboard widgets/, 'every step sees the roadmap');
  assert.match(step.prompt, /If a dialog asks for credentials, skip that check/, 'the playbook travels with each step');
  assert.ok(f.commands.includes('npm run build'), 'the endpoint check ran');
  assert.match(f.reports.at(-1)!.text, /endpoint reached[\s\S]*✓ Settings page \(verified, c1\)/);
  assert.ok(!f.missions.list().some(mission => f.reports.some(report => report.subject.startsWith(`Jarvis mission ${mission.name}`))), 'item missions do not send their own reports');
});

test('a gate waits for you, opens by itself when its check passes, and nothing passes it before', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Settings page\n- [ ] Gate: Merge the MR on GitLab (until `git branch -r --merged`)\n- [ ] Dashboard widgets' }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  f.results({ 'git branch -r --merged': [false, true] });
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'waiting' && f.commands.includes('git branch -r --merged'), 'gate waiting and polled');
  let autopilot = f.autopilots.find('hive-fe');
  assert.deepEqual(items(autopilot), ['Settings page:done', 'Merge the MR on GitLab:waiting', 'Dashboard widgets:todo']);
  assert.equal(f.asked.at(-1)!.kind, 'gate'); assert.match(f.asked.at(-1)!.text, /checks `git branch -r --merged` every 5 minutes/);
  await f.cycle(3);
  assert.equal(f.autopilots.find('hive-fe').items[2]!.state, 'todo', 'the next item waits behind the gate');
  f.advance(6 * 60_000); await f.cycle(1);
  autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.items[1]!.state, 'done'); assert.match(autopilot.items[1]!.note!, /passed/);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
});

test('rules: "ask" escalates one item while others continue, and a timeout takes the default', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ preset: 'balanced', rules: { ...presetRules('balanced'), contract: 'auto' }, answerWithinHours: 2 }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  f.override(spec => spec.id.includes('-step-') && spec.name.startsWith('hive-fe-1') ? 'I need the API key for the settings service.\nSTEP RESULT: blocked - missing API key' : '');
  await f.until(() => f.escalated.length > 0, 'escalation');
  let autopilot = f.autopilots.find('hive-fe');
  assert.deepEqual(f.escalated, ['hive-fe-1:step-failed'], 'blocked is "ask" in Balanced');
  assert.equal(autopilot.items[0]!.state, 'waiting');
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'done', 'second item done');
  autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.items[0]!.state, 'waiting', 'the next item ran while the first waited');
  f.advance(2 * 60 * 60_000); await f.cycle(1);
  autopilot = f.autopilots.find('hive-fe');
  assert.ok(autopilot.log.some(entry => /No answer within 2 h; Jarvis told the agent to choose a reasonable assumption/.test(entry.text)));
  const retried = f.missions.list().find(mission => mission.name === 'hive-fe-1')!;
  assert.match(retried.steps[0]!.problem ?? '', /choose the most reasonable assumption/);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
});

test('rules: "stop" pauses the whole Autopilot until you answer the mission decision', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), plan: 'stop' } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => !!f.autopilots.find('hive-fe').hold, 'hold');
  await f.cycle(3);
  let autopilot = f.autopilots.find('hive-fe');
  assert.match(autopilot.hold!, /Waiting for you: plan/); assert.equal(f.escalated.length, 1);
  assert.equal(f.missions.list().length, 1, 'nothing else starts');
  const mission = f.missions.list()[0]!;
  await f.missions.decide(mission.name, mission.decision!.id, 'approve');
  await f.until(() => f.autopilots.find('hive-fe').items[0]!.state === 'done', 'first item done');
  autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.hold, undefined); assert.equal(autopilot.items[0]!.state, 'done');
});

test('a stop hold stays while any stop question is open, and ticks do not rewrite unchanged state', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), plan: 'stop', roadmap: 'stop' } }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? 'Done.\nROADMAP+ Extra item\nSTEP RESULT: done' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => !!f.autopilots.find('hive-fe').hold, 'hold for the plan');
  const mission = f.missions.list()[0]!;
  await f.missions.decide(mission.name, mission.decision!.id, 'approve');
  await f.until(() => f.autopilots.decisions().some(item => item.decision.kind === 'roadmap'), 'roadmap question');
  assert.match(f.autopilots.find('hive-fe').hold!, /Waiting for you: The agent proposes roadmap changes/);
  // Nothing changes while everything waits: the state file is not rewritten on every tick.
  const saves: number[] = []; const original = f.state.save.bind(f.state); f.state.save = async () => { saves.push(1); return original(); };
  await f.cycle(4);
  assert.equal(saves.length, 0, 'idle ticks do not save');
  const roadmap = f.autopilots.decisions()[0]!.decision;
  await f.autopilots.decide('hive-fe', roadmap.id, 'apply');
  assert.equal(f.autopilots.find('hive-fe').hold, undefined);
  await f.until(() => f.autopilots.find('hive-fe').items.some(item => item.text === 'Extra item'), 'the proposal applied');
});

test('a roadmap file is the source of truth: ticks, agent proposals and your own edits', async context => {
  const roadmap = '# Roadmap\n- [ ] Settings page\n- [ ] Dashboard widgets\n';
  const f = await fixture(context, { files: { 'docs/roadmap.md': roadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, rules: { ...presetRules('hands-off'), item: 'stop' } }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? 'Built settings.\nROADMAP+ Settings validation errors\nSTEP RESULT: done' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.decisions().length > 0, 'item decision');
  const file = () => f.files.get('/repos/hive/docs/roadmap.md')!;
  assert.equal(file(), '# Roadmap\n- [x] Settings page\n- [ ] Settings validation errors\n- [ ] Dashboard widgets\n', 'ticked, and the proposal inserted after the item');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:done', 'Settings validation errors:todo', 'Dashboard widgets:todo']);
  // While Autopilot waits for your OK, you edit the roadmap: drop one item and add another.
  f.files.set('/repos/hive/docs/roadmap.md', file().replace('- [ ] Dashboard widgets', '- [-] Dashboard widgets\n- [ ] Dark mode'));
  const decision = f.autopilots.decisions()[0]!.decision; assert.equal(decision.kind, 'item');
  await f.autopilots.decide('hive-fe', decision.id, 'continue');
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'active', 'next item started');
  assert.deepEqual(items(f.autopilots.find('hive-fe')).slice(1), ['Settings validation errors:active', 'Dashboard widgets:skipped', 'Dark mode:todo']);
});

test('a usage limit never fails a step: Autopilot switches to the fallback, then waits when everyone is out', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec(), '/repos/hive');
  await f.autopilots.start('hive-fe');
  f.override(spec => spec.agent === 'claude' && spec.id.includes('-step-') ? Promise.reject(new UsageLimitReached('Claude usage limit reached.', f.now + 3 * 60 * 60_000)) as never : '');
  await f.until(() => f.specs.some(spec => spec.agent === 'codex' && spec.id.includes('-step-')), 'fallback step');
  const mission = f.missions.list()[0]!;
  assert.equal(mission.agent, 'codex', 'continued with the fallback');
  assert.equal(mission.steps[0]!.attempts, 1, 'the refused attempt was not counted');
  assert.ok(f.specs.some(spec => spec.agent === 'codex' && spec.id.includes('-step-')));
  // Both out: nothing starts until the earliest reset.
  const book = f.state.data.global.autopilotQuota as Record<AgentId, { limitedUntil?: number }>;
  book.codex = { ...book.codex, limitedUntil: f.now + 60 * 60_000 } as never;
  const before = f.missions.list().length;
  await f.cycle(3);
  assert.equal(f.missions.list().length, before, 'no new item while every provider is out');
  assert.match(f.autopilots.find('hive-fe').log.map(entry => entry.text).join('\n'), /Every provider is out of quota/);
});

test('review and endpoint loops add fix items by the rules, then the run finishes', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ reviewer: 'codex', roadmap: '- [ ] Settings page' }), '/repos/hive');
  f.override(spec => /-review-/.test(spec.id) ? '1. The save button ignores errors.\nREVIEW: changes' : '');
  f.results({ 'npm run build': [false, true] });
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.deepEqual(items(autopilot), ['Settings page:done', 'Address the review of "Settings page":done', 'Make the endpoint check pass (round 1):done']);
  assert.match(autopilot.items[1]!.detail!, /save button ignores errors/);
  const fix = f.specs.find(spec => spec.id.includes('-step-') && spec.prompt.includes('Address the review'))!;
  assert.match(fix.prompt, /Details for this item:\n1\. The save button ignores errors/);
  assert.equal(autopilot.state, 'done'); assert.equal(autopilot.verdict, 'reached'); assert.equal(autopilot.endpointRounds, 1);
  const review = f.specs.find(spec => /-review-/.test(spec.id))!;
  assert.equal(review.agent, 'codex'); assert.equal(review.mode, 'plan', 'the reviewer runs read-only in plan mode, whatever the Autopilot mode'); assert.match(review.prompt, /read-only review[\s\S]*const settings = load/);
});

test('readiness blocks unsafe starts: protected branches, a busy checkout; earlier changes only warn', async context => {
  const f = await fixture(context, { dirty: true, branch: 'devel' });
  await f.autopilots.define(f.spec(), '/repos/hive');
  await assert.rejects(f.autopilots.start('hive-fe'), /Branch: Autopilot does not commit to devel/);
  const dirty = (await f.autopilots.readiness(f.autopilots.find('hive-fe'))).find(check => check.id === 'git')!;
  assert.equal(dirty.level, 'warning', 'commits leave earlier changes out, so a dirty tree no longer blocks');
  assert.match(dirty.detail, /leaves them out of its commits/);
  await assert.rejects(f.autopilots.define(f.spec({ name: 'other', branch: 'main' }), '/repos/hive'), /does not commit to main/);
  f.setDirty(false);
  await f.autopilots.define(f.spec({ branch: 'FT-hive-roadmap-HA' }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  assert.deepEqual(f.git.find(call => call[0] === 'checkout'), ['checkout', '-b', 'FT-hive-roadmap-HA']);
  await f.autopilots.define(f.spec({ name: 'second' }), '/repos/hive');
  const checks = await f.autopilots.readiness(f.autopilots.find('second'));
  assert.equal(checks.find(check => check.id === 'conflict')!.level, 'blocked');
  await f.autopilots.stop('hive-fe');
  assert.equal(f.autopilots.find('hive-fe').state, 'stopped');
});

test('a drafted workflow is parsed from the agent\'s JSON', () => {
  const draft = parseDraft('I read the repo.\n```json\n{"roadmap":["Settings page","Gate: Merge on GitLab"],"doneWhen":"npm run build","acceptance":["Builds"],"playbook":"Small commits.","questions":["Which API?"]}\n```');
  assert.deepEqual(draft.roadmap, ['Settings page', 'Gate: Merge on GitLab']); assert.equal(draft.doneWhen, 'npm run build');
  assert.deepEqual(draft.questions, ['Which API?']); assert.equal(draft.notes, 'I read the repo.');
  assert.throws(() => parseDraft('no json here'), /usable suggestion/);
});

test('a roadmap section: only its checklist is work, its acceptance criteria brief every step, and ticks stay inside it', async context => {
  const file = '# Plan\n\n## M1 \u2014 Done already\n- [x] Old work\n\n## M2 \u2014 Settings\n- [ ] **Split to #9** handled elsewhere\n- [~] Settings page, partly built\n  Use the existing form kit.\n- [ ] Settings validation\n\n**Acceptance criteria**\n- [ ] Saving shows field errors\n\n## M3 \u2014 Later\n- [ ] Not now\n';
  const f = await fixture(context, { files: { 'docs/plan.md': file } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/plan.md', roadmapSection: 'm2 settings', roadmap: undefined }), '/repos/hive');
  let autopilot = f.autopilots.find('hive-fe');
  assert.deepEqual(items(autopilot), ['Settings page, partly built:todo', 'Settings validation:todo'], 'work from M2 only; the delegated item is not work');
  assert.deepEqual(autopilot.criteria, [{ text: 'Saving shows field errors', mark: 'todo' }]);
  const preview = await f.autopilots.preview('/repos/hive', 'docs/plan.md', 'M3');
  assert.deepEqual(preview.work.map(item => item.text), ['Not now']);
  assert.equal((await f.autopilots.preview('/repos/hive', 'docs/plan.md', 'M9')).found, false);
  await f.autopilots.start('hive-fe');
  await f.until(() => f.specs.some(spec => spec.id.includes('-step-')), 'first step');
  const step = f.specs.find(spec => spec.id.includes('-step-'))!;
  assert.match(step.prompt, /Open acceptance criteria of this roadmap section \(m2 settings\):\n- Saving shows field errors/);
  assert.match(step.prompt, /Use the existing form kit/, 'the item\'s indented details reach the agent');
  await f.until(() => f.autopilots.find('hive-fe').items[0]!.state === 'done', 'first item done');
  assert.match(f.files.get('/repos/hive/docs/plan.md')!, /- \[x\] Settings page, partly built/);
  assert.match(f.files.get('/repos/hive/docs/plan.md')!, /## M3 \u2014 Later\n- \[ \] Not now/, 'other sections untouched');
  await f.autopilots.stop('hive-fe');
  autopilot = f.autopilots.find('hive-fe');
  await assert.rejects(f.autopilots.define(f.spec({ roadmapFile: 'docs/plan.md', roadmapSection: 'M9', roadmap: undefined, name: 'missing' }), '/repos/hive').then(async () => {
    const checks = await f.autopilots.readiness(f.autopilots.find('missing'));
    const roadmap = checks.find(check => check.id === 'roadmap')!;
    if (roadmap.level === 'blocked' && /No heading matching "M9"/.test(roadmap.detail)) throw new Error('blocked as expected');
  }), /blocked as expected/);
});

test('a section name picks the exact heading; one that matches several headings warns in the preview and in readiness', async context => {
  const file = '# Plan\n\n## M10 - Later\n- [ ] Not now\n\n## M1 - Foundations\n- [ ] Settings page\n\n## M2 - Old\n- [ ] Old work\n\n## M2 - New\n- [ ] New work\n';
  const f = await fixture(context, { files: { 'docs/plan.md': file } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/plan.md', roadmapSection: 'M1', roadmap: undefined }), '/repos/hive');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:todo'], '"M1" is the M1 heading, not the earlier M10');
  let checks = await f.autopilots.readiness(f.autopilots.find('hive-fe'));
  assert.equal(checks.find(check => check.id === 'section'), undefined, 'a single exact match does not warn');
  assert.equal(checks.find(check => check.id === 'roadmap')!.level, 'ok');
  const one = await f.autopilots.preview('/repos/hive', 'docs/plan.md', 'M1');
  assert.deepEqual(one.work.map(item => item.text), ['Settings page']); assert.equal(one.warning, undefined);
  const twin = await f.autopilots.preview('/repos/hive', 'docs/plan.md', 'M2');
  assert.match(twin.warning!, /"M2 - Old"[\s\S]*"M2 - New"/); assert.match(twin.warning!, /uses "M2 - Old"/);
  assert.deepEqual(twin.work.map(item => item.text), ['Old work'], 'the first of the matching headings is used');
  await f.autopilots.define(f.spec({ name: 'twin', roadmapFile: 'docs/plan.md', roadmapSection: 'M2', roadmap: undefined }), '/repos/hive');
  checks = await f.autopilots.readiness(f.autopilots.find('twin'));
  const section = checks.find(check => check.id === 'section')!;
  assert.equal(section.level, 'warning'); assert.match(section.detail, /M2 - Old[\s\S]*M2 - New/);
  assert.equal(checks.find(check => check.id === 'roadmap')!.level, 'ok', 'the roadmap check is unchanged');
  assert.ok(!checks.some(check => check.level === 'blocked'), 'an ambiguous section warns, it does not block');
});

test('suggestions cover every field, are validated, and become a draft spec', async () => {
  const draft = parseDraft('Found the roadmap.\n```json\n' + JSON.stringify({ name: 'HIVE M5!', endpoint: 'M5 done.', roadmapFile: 'docs/architecture/frontend-roadmap.md', roadmapSection: 'M5', roadmap: [], doneWhen: 'make check',
    acceptance: ['e2e green'], playbook: 'One module per item.', branch: 'FT-frontend-m5-HA', preset: 'balanced', rules: { roadmap: 'ask', bogus: 'stop', plan: 'never' }, reasons: ['Ask before changing the design record.'],
    reviewer: 'codex', fallbacks: ['codex', 'gpt'], answerWithinHours: 999, digestHours: 6, itemMinutes: 5, hours: 72, questions: ['Which module first?'] }) + '\n```');
  assert.equal(draft.name, 'hive-m5'); assert.equal(draft.roadmapSection, 'M5'); assert.deepEqual(draft.rules, { roadmap: 'ask' }, 'unknown rules and actions are dropped');
  assert.deepEqual(draft.fallbacks, ['codex']); assert.equal(draft.answerWithinHours, 168); assert.equal(draft.itemMinutes, 10);
  assert.throws(() => parseDraft('```json\n{"roadmapFile":"../outside.md","roadmap":[]}\n```'), /usable suggestion/, 'a file outside the repository is refused');
  assert.equal(parseDraft('```json\n{"roadmap":["a"],"branch":"main"}\n```').branch, undefined, 'never a protected branch');
  const spec = specFromDraft(draft, { repository: 'hive', agent: 'claude', autoAllowed: true });
  assert.equal(spec.name, 'hive-m5'); assert.equal(spec.reviewer, 'codex'); assert.equal(spec.rules.roadmap, 'ask'); assert.equal(spec.rules.blocked, 'ask');
  assert.equal(spec.commit, true); assert.equal(spec.mode, 'auto'); assert.equal(spec.limits.itemMinutes, 10);
});

test('roadmap discovery finds checklists in Markdown roadmaps and skips dependencies', async context => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'jarvis-roadmaps-')); context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs/architecture'), { recursive: true }); await mkdir(join(root, 'node_modules/pkg'), { recursive: true });
  await writeFile(join(root, 'docs/architecture/frontend-roadmap.md'), '# R\n## M1\n- [ ] Do it\n');
  await writeFile(join(root, 'node_modules/pkg/roadmap.md'), '# R\n## X\n- [ ] Not ours\n');
  await writeFile(join(root, 'docs/notes.md'), '- [ ] not a roadmap file name\n');
  const found = await findRoadmaps(root);
  assert.deepEqual(found.map(item => item.file), ['docs/architecture/frontend-roadmap.md']);
  assert.equal(found[0]!.sections.find(section => section.title === 'M1')!.todo, 1);
});

/**
 * Two checkouts: the main one (on its own branch, with a change from before the run) and a worktree on the Autopilot's branch.
 * With `roadmap`, each checkout's status also reports the roadmap file as changed once its text differs from the last
 * committed one (`texts` holds the starting text per checkout; `read` gives the fixture's current text of a full path).
 */
function worktrees(options: { roadmap?: { file: string; texts: Record<string, string>; read: (path: string) => string | undefined } } = {}) {
  const tree: Record<string, { head: string; branch: string; dirty: string }> = {
    '/repos/hive': { head: 'm1', branch: 'FT-leaves-HA', dirty: ' D services/uploads/x.pdf\n' },
    '/repos/hive/.wt/forms': { head: 'f1', branch: 'FT-forms-HA', dirty: '' },
  };
  const calls: string[] = [];
  /** The paths each `add` and `commit` was limited to, read from its pathspec file. */
  const pathspecs: { at: string; command: string; paths: string[] }[] = [];
  const committed = { ...options.roadmap?.texts };
  const roadmapLine = (cwd: string) => {
    const roadmap = options.roadmap; if (!roadmap) return '';
    return roadmap.read(`${cwd}/${roadmap.file}`) !== committed[cwd] ? ` M ${roadmap.file}\n` : '';
  };
  const hook: GitHook = (args, cwd) => {
    const at = tree[cwd]; const name = cwd === '/repos/hive' ? 'main' : 'forms'; calls.push(`${name}: ${args.join(' ')}`);
    const spec = args.find(arg => arg.startsWith('--pathspec-from-file='));
    if (spec) pathspecs.push({ at: name, command: args[0]!, paths: readFileSync(spec.slice('--pathspec-from-file='.length), 'utf8').split('\0').map(path => path.replace(/^:\(literal\)/, '')) });
    if (args[0] === 'worktree') return Object.entries(tree).map(([path, entry]) => `worktree ${path}\nHEAD ${entry.head}\nbranch refs/heads/${entry.branch}\n`).join('\n');
    if (!at) return undefined;
    if (args[0] === 'status') return at.dirty + roadmapLine(cwd);
    if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return `${at.branch}\n`;
    if (args[0] === 'rev-parse') return `${at.head}\n`;
    if (args[0] === 'diff' && args.includes('--cached')) return at.dirty ? 'src/forms.ts\n' : '';
    if (args[0] === 'diff' && args.includes('--name-only')) return roadmapLine(cwd) ? `${options.roadmap!.file}\n` : '';
    if (args[0] === 'diff') return cwd === '/repos/hive' ? '' : args.includes('--stat') ? ' src/forms.ts | 2 +-' : '+ export const forms = true;';
    if (args[0] === 'commit') {
      // A commit limited to the roadmap file leaves the checkout's other changes uncommitted.
      const only = pathspecs.at(-1)?.paths;
      at.head = `${at.head}c`; if (!(only?.length === 1 && only[0] === options.roadmap?.file)) at.dirty = '';
      if (options.roadmap) committed[cwd] = options.roadmap.read(`${cwd}/${options.roadmap.file}`)!;
      return '';
    }
    return '';
  };
  /** Commits made in one checkout, in order: the message's first line and the paths the commit was limited to. */
  const commits = (at: 'main' | 'forms' = 'forms') => {
    const titles = calls.filter(call => call.startsWith(`${at}: commit -q -m `)).map(call => call.slice(`${at}: commit -q -m `.length).split('\n')[0]!);
    const limited = pathspecs.filter(entry => entry.at === at && entry.command === 'commit');
    return titles.map((title, index) => ({ title, paths: [...limited[index]?.paths ?? []].sort() }));
  };
  return { tree, calls, pathspecs, hook, commits };
}
/** A roadmap file in the branch worktree (.wt/forms on FT-forms-HA) and a different one in the main checkout. */
async function worktreeRoadmap(context: Parameters<typeof fixture>[0], roadmap: string, extra: Partial<AutopilotSpec> & { preset?: Preset } = {}) {
  const forms = '/repos/hive/.wt/forms'; const mainRoadmap = '# Roadmap\n- [ ] Main checkout item\n';
  let f!: Awaited<ReturnType<typeof fixture>>;
  const w = worktrees({ roadmap: { file: 'docs/roadmap.md', texts: { '/repos/hive': mainRoadmap, [forms]: roadmap }, read: path => f.files.get(path) } });
  f = await fixture(context, { git: w.hook, files: { '.wt/forms/docs/roadmap.md': roadmap, 'docs/roadmap.md': mainRoadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA', ...extra }), '/repos/hive');
  /** A step that changes src/forms.ts in the worktree and succeeds. */
  const step = (text: string) => (spec: MissionSpec) => spec.id.includes('-step-') ? (w.tree[forms]!.dirty = ' M src/forms.ts\n', `${text}\nSTEP RESULT: done`) : '';
  /** The main checkout is never staged, committed or checked out, and its roadmap stays byte-identical. */
  const mainUntouched = () => {
    assert.equal(f.files.get('/repos/hive/docs/roadmap.md'), mainRoadmap, 'the main checkout\'s roadmap is byte-identical');
    assert.ok(!w.calls.some(call => /^main: (add|commit|checkout)\b/.test(call)), 'nothing is staged, committed or checked out in the main checkout');
  };
  return { f, w, forms, step, mainUntouched, file: () => f.files.get(`${forms}/docs/roadmap.md`)! };
}

test('work in a worktree is reviewed and committed there; the main checkout and its earlier change are left alone', async context => {
  const w = worktrees();
  const f = await fixture(context, { git: w.hook });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Forms finish', reviewer: 'codex', branch: 'FT-forms-HA' }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? (w.tree['/repos/hive/.wt/forms']!.dirty = ' M src/forms.ts\n', 'Finished Forms in its worktree.\nSTEP RESULT: done') : '');
  const { checks } = await f.autopilots.start('hive-fe');
  assert.match(checks.find(check => check.id === 'git')!.detail, /Clean[\s\S]*worktree \.wt\/forms; the main checkout is left alone/);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.ok(!f.git.some(call => call[0] === 'checkout'), 'the main checkout is never switched to the worktree\'s branch');
  assert.ok(w.calls.some(call => call.startsWith('forms: commit -q -m Forms finish\n\nAutopilot hive-fe: roadmap item (verified) --pathspec-from-file=')), 'the commit is made in the worktree, limited to the item\'s paths');
  assert.ok(!w.calls.some(call => call.startsWith('main: add') || call.startsWith('main: commit')), 'nothing is staged or committed in the main checkout');
  assert.equal(autopilot.items[0]!.commit, 'f1c');
  assert.equal(w.tree['/repos/hive']!.dirty, ' D services/uploads/x.pdf\n', 'the change from before the run is untouched');
  const review = f.specs.find(spec => /-review-/.test(spec.id))!;
  assert.match(review.prompt, /## worktree \.wt\/forms \(FT-forms-HA, since f1\)[\s\S]*export const forms = true/);
  assert.match(review.prompt, /REVIEW: cannot-review/);
  assert.ok(autopilot.log.some(entry => /FT-forms-HA is checked out in \.wt\/forms/.test(entry.text)));
});

test('branch worktree: missions run there and roadmap ticks are read, written and committed there', async context => {
  const forms = '/repos/hive/.wt/forms';
  const worktreeRoadmap = '# Roadmap\n- [ ] Forms finish\n'; const mainRoadmap = '# Roadmap\n- [ ] Main checkout item\n';
  let f!: Awaited<ReturnType<typeof fixture>>;
  const w = worktrees({ roadmap: { file: 'docs/roadmap.md', texts: { '/repos/hive': mainRoadmap, [forms]: worktreeRoadmap }, read: path => f.files.get(path) } });
  f = await fixture(context, { git: w.hook, files: { '.wt/forms/docs/roadmap.md': worktreeRoadmap, 'docs/roadmap.md': mainRoadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA' }), '/repos/hive');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Forms finish:todo'], 'items come from the worktree file');
  f.override(spec => spec.id.includes('-step-') ? (w.tree[forms]!.dirty = ' M src/forms.ts\n', 'Finished Forms in its worktree.\nSTEP RESULT: done') : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const steps = f.specs.filter(spec => spec.id.includes('-step-'));
  assert.ok(steps.length > 0, 'a step ran');
  for (const step of steps) assert.equal(step.workdir, forms, 'every step runs in the branch worktree');
  assert.equal(f.files.get(`${forms}/docs/roadmap.md`), '# Roadmap\n- [x] Forms finish\n', 'the tick is written in the worktree');
  assert.equal(f.files.get('/repos/hive/docs/roadmap.md'), mainRoadmap, 'the main checkout\'s roadmap is byte-identical');
  const commit = w.pathspecs.find(entry => entry.at === 'forms' && entry.command === 'commit');
  assert.deepEqual(commit?.paths.sort(), ['docs/roadmap.md', 'src/forms.ts'], 'the tick is committed together with the item\'s file');
  assert.ok(!w.calls.some(call => call.startsWith('main: add') || call.startsWith('main: commit')), 'nothing is staged or committed in the main checkout');
  assert.equal(f.autopilots.find('hive-fe').items[0]!.commit, 'f1c');
});

/** A two-item roadmap in the branch worktree, run until the first item is committed; `fail` makes `git worktree list` throw. */
async function lostWorktree(context: Parameters<typeof fixture>[0]) {
  const forms = '/repos/hive/.wt/forms';
  const worktreeRoadmap = '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n'; const mainRoadmap = '# Roadmap\n- [ ] Main checkout item\n';
  let f!: Awaited<ReturnType<typeof fixture>>;
  const w = worktrees({ roadmap: { file: 'docs/roadmap.md', texts: { '/repos/hive': mainRoadmap, [forms]: worktreeRoadmap }, read: path => f.files.get(path) } });
  const listing = { fail: false };
  const hook: GitHook = (args, cwd) => { if (listing.fail && args[0] === 'worktree') throw new Error('fatal: unable to read worktrees'); return w.hook(args, cwd); };
  f = await fixture(context, { git: hook, files: { '.wt/forms/docs/roadmap.md': worktreeRoadmap, 'docs/roadmap.md': mainRoadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA' }), '/repos/hive');
  const step = (text: string) => (spec: MissionSpec) => spec.id.includes('-step-') ? (w.tree[forms] && (w.tree[forms].dirty = ' M src/forms.ts\n'), `${text}\nSTEP RESULT: done`) : '';
  f.override(step('Finished Forms.'), step('Polished Forms.'));
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items[0]!.state === 'done', 'first item done');
  assert.equal(f.files.get(`${forms}/docs/roadmap.md`), '# Roadmap\n- [x] Forms finish\n- [ ] Forms polish\n');
  /** The run after the problem appeared: paused in place, nothing started, the main checkout untouched. */
  const pausedInPlace = async (problem: RegExp) => {
    const missions = f.missions.list().length; const specs = f.specs.length; const calls = w.calls.length;
    await f.cycle(4);
    const autopilot = f.autopilots.find('hive-fe');
    assert.equal(autopilot.state, 'paused');
    assert.match(autopilot.hold ?? '', /\.wt\/forms/, 'the hold names the bound worktree');
    assert.match(autopilot.hold ?? '', /FT-forms-HA/, 'the hold names the branch');
    assert.match(autopilot.hold ?? '', problem);
    assert.match(autopilot.hold ?? '', /Restore the worktree and resume, or stop and start again/);
    assert.equal(autopilot.workdir, forms, 'the run stays bound to the worktree');
    assert.equal(f.missions.list().length, missions, 'no mission is created after the problem appeared');
    for (const spec of f.specs.slice(specs)) assert.equal(spec.workdir, forms, 'nothing runs in the main checkout');
    for (const spec of f.specs.filter(entry => entry.id.includes('-step-'))) assert.equal(spec.workdir, forms, 'every step runs in the branch worktree');
    assert.equal(f.files.get('/repos/hive/docs/roadmap.md'), mainRoadmap, 'the main checkout\'s roadmap is byte-identical');
    assert.ok(!w.calls.some(call => /^main: (add|commit|checkout)\b/.test(call)), 'nothing is staged, committed or checked out in the main checkout');
    assert.equal(autopilot.log.filter(entry => entry.text.startsWith('Paused: ')).length, 1, 'the problem is logged once');
    assert.equal(autopilot.items[1]!.state, 'todo', 'the second item waits');
    return w.calls.slice(calls);
  };
  /** Resume and run to the end: the second item is ticked in the worktree's roadmap. */
  const finish = async () => {
    await f.autopilots.resume('hive-fe');
    await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
    assert.equal(f.files.get(`${forms}/docs/roadmap.md`), '# Roadmap\n- [x] Forms finish\n- [x] Forms polish\n');
    assert.equal(f.files.get('/repos/hive/docs/roadmap.md'), mainRoadmap);
    assert.ok(!w.calls.some(call => /^main: (add|commit|checkout)\b/.test(call)));
    assert.equal(f.autopilots.find('hive-fe').workdir, forms);
  };
  return { f, w, forms, listing, pausedInPlace, finish };
}

test('branch worktree: a worktree removed mid-run pauses the Autopilot and leaves the main checkout alone', async context => {
  const { w, forms, pausedInPlace, finish } = await lostWorktree(context);
  const entry = w.tree[forms]!;
  delete w.tree[forms];
  await pausedInPlace(/no longer checked out/);
  w.tree[forms] = entry;
  await finish();
});

test('branch worktree: a failing worktree listing pauses the Autopilot instead of falling back to the main checkout', async context => {
  const { listing, pausedInPlace, finish } = await lostWorktree(context);
  listing.fail = true;
  await pausedInPlace(/Cannot list the Git worktrees/);
  listing.fail = false;
  await finish();
});

test('branch worktree: a gate check runs in the worktree and its tick lands there', async context => {
  const forms = '/repos/hive/.wt/forms';
  const worktreeRoadmap = '# Roadmap\n- [ ] Forms finish\n- [ ] Gate: Merge the MR (until `git branch -r --merged`)\n- [ ] After gate\n';
  const mainRoadmap = '# Roadmap\n- [ ] Main checkout item\n';
  let f!: Awaited<ReturnType<typeof fixture>>;
  const w = worktrees({ roadmap: { file: 'docs/roadmap.md', texts: { '/repos/hive': mainRoadmap, [forms]: worktreeRoadmap }, read: path => f.files.get(path) } });
  f = await fixture(context, { git: w.hook, files: { '.wt/forms/docs/roadmap.md': worktreeRoadmap, 'docs/roadmap.md': mainRoadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA' }), '/repos/hive');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Forms finish:todo', 'Merge the MR:todo', 'After gate:todo'], 'items come from the worktree file');
  const step = (text: string) => (spec: MissionSpec) => spec.id.includes('-step-') ? (w.tree[forms]!.dirty = ' M src/forms.ts\n', `${text}\nSTEP RESULT: done`) : '';
  f.override(step('Finished Forms.'), step('Did the after-gate work.'));
  await f.autopilots.start('hive-fe');
  f.results({ 'git branch -r --merged': [false, true] });
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'waiting' && f.ran.some(entry => entry.command === 'git branch -r --merged'), 'gate waiting and polled');
  f.advance(6 * 60_000);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const gate = f.ran.filter(entry => entry.command === 'git branch -r --merged');
  assert.ok(gate.length >= 2, 'the gate check was polled until it passed');
  for (const entry of gate) assert.equal(entry.cwd, forms, 'the gate check runs in the branch worktree');
  assert.ok(f.files.get(`${forms}/docs/roadmap.md`)!.includes('- [x] Gate: Merge the MR'), 'the gate tick is written in the worktree');
  assert.equal(f.files.get('/repos/hive/docs/roadmap.md'), mainRoadmap, 'the main checkout\'s roadmap is byte-identical');
  assert.ok(!w.calls.some(call => call.startsWith('main: add') || call.startsWith('main: commit')), 'nothing is staged or committed in the main checkout');
  // The gate's tick is committed by itself in the worktree, so the item after the gate starts on a clean roadmap and
  // commits its own tick with its work.
  assert.ok(w.calls.some(call => call.startsWith('forms: commit -q -m Roadmap: gate passed "Merge the MR"\n\nAutopilot hive-fe: roadmap tick --pathspec-from-file=')), 'the gate tick is committed in the worktree');
  assert.deepEqual(w.commits(), [
    { title: 'Forms finish', paths: ['docs/roadmap.md', 'src/forms.ts'] },
    { title: 'Roadmap: gate passed "Merge the MR"', paths: ['docs/roadmap.md'] },
    { title: 'After gate', paths: ['docs/roadmap.md', 'src/forms.ts'] },
  ], 'the gate commit covers only the roadmap file, and the "After gate" commit includes the roadmap file');
  assert.equal(f.files.get(`${forms}/docs/roadmap.md`), '# Roadmap\n- [x] Forms finish\n- [x] Gate: Merge the MR (until `git branch -r --merged`)\n- [x] After gate\n');
});

test('branch worktree: a gate you open is committed alone in the worktree, and the next item commits its own tick', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Gate: Merge the MR\n- [ ] After gate\n');
  r.f.override(r.step('Finished Forms.'), r.step('Did the after-gate work.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.asked.some(decision => decision.kind === 'gate'), 'gate question');
  await r.f.autopilots.decide('hive-fe', r.f.asked.find(decision => decision.kind === 'gate')!.id, 'done');
  assert.deepEqual(r.w.commits()[1], { title: 'Roadmap: gate opened "Merge the MR"', paths: ['docs/roadmap.md'] }, 'your answer\'s tick is committed alone in the worktree');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, undefined, 'nothing is left pending');
  await r.f.until(() => r.f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(r.w.commits().map(commit => commit.title), ['Forms finish', 'Roadmap: gate opened "Merge the MR"', 'After gate']);
  assert.deepEqual(r.w.commits()[2]!.paths, ['docs/roadmap.md', 'src/forms.ts'], 'the next item commits its own tick');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [x] Gate: Merge the MR\n- [x] After gate\n');
  assert.ok(r.f.autopilots.find('hive-fe').log.some(entry => /^Committed f1cc \(roadmap tick\) on FT-forms-HA in worktree \.wt\/forms: gate opened/.test(entry.text)));
  r.mainUntouched();
});

test('branch worktree: an item you skip is committed alone in the worktree, and later items commit their own ticks', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n', { rules: { ...presetRules('hands-off'), item: 'stop' } });
  r.f.override(r.step('Finished Forms.'), r.step('Added the extra.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  assert.deepEqual(r.w.commits(), [
    { title: 'Forms finish', paths: ['docs/roadmap.md', 'src/forms.ts'] },
    { title: 'Roadmap: skipped "Forms polish"', paths: ['docs/roadmap.md'] },
  ], 'the skip is committed alone in the worktree');
  await r.f.autopilots.decide('hive-fe', r.f.autopilots.decisions()[0]!.decision.id, 'continue');
  await r.f.until(() => r.f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(r.w.commits()[2], { title: 'Forms extra', paths: ['docs/roadmap.md', 'src/forms.ts'] }, 'the next item commits its own tick');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [x] Forms extra\n');
  r.mainUntouched();
});

test('branch worktree: a skip after the worktree left the Autopilot branch pauses, stays pending and commits nothing', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n', { rules: { ...presetRules('hands-off'), item: 'stop' } });
  r.f.override(r.step('Finished Forms.'), r.step('Added the extra.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  assert.equal(r.f.autopilots.find('hive-fe').state, 'running', 'the run is live, so the skip would be committed at once');
  // The worktree switches to another branch, so no worktree holds FT-forms-HA any more.
  r.w.tree[r.forms]!.branch = 'FT-other-HA';
  const calls = r.w.calls.length;
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  const after = r.w.calls.slice(calls);
  assert.ok(!after.some(call => /^(forms|main): (add|commit)\b/.test(call)), 'nothing is staged or committed in either checkout after the switch');
  assert.deepEqual(r.w.commits().map(commit => commit.title), ['Forms finish'], 'only the first item\'s commit exists');
  const autopilot = r.f.autopilots.find('hive-fe');
  assert.equal(autopilot.roadmapPending, true, 'the tick stays pending');
  assert.equal(autopilot.state, 'paused');
  assert.match(autopilot.hold ?? '', /no longer checked out/);
  assert.match(autopilot.hold ?? '', /\.wt\/forms/, 'the hold names the bound worktree');
  // The pause is found when committing, after the mark was written: the skip lands in the bound worktree's file (never
  // the main checkout's) and stays uncommitted there for you.
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [ ] Forms extra\n', 'the skip is written in the bound worktree');
  assert.ok(!autopilot.log.some(entry => entry.text.startsWith('Roadmap tick not committed')), 'the branch check is never reached; the worktree check pauses first');
  r.mainUntouched();
});

test('roadmap tick while paused: a skip waits for resume and goes into the next item commit', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n', { rules: { ...presetRules('hands-off'), item: 'stop' } });
  r.f.override(r.step('Finished Forms.'), r.step('Added the extra.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  await r.f.autopilots.pause('hive-fe');
  const calls = r.w.calls.length;
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  assert.ok(!r.w.calls.slice(calls).some(call => /^forms: (add|commit)\b/.test(call)), 'nothing is staged or committed while paused');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, true, 'the tick waits for resume');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [ ] Forms extra\n', 'the skip is written in the worktree');
  await r.f.autopilots.resume('hive-fe');
  await r.f.autopilots.decide('hive-fe', r.f.autopilots.decisions().find(entry => entry.decision.kind === 'item')!.decision.id, 'continue');
  await r.f.until(() => r.f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(r.w.commits().map(commit => commit.title), ['Forms finish', 'Forms extra'], 'no commit of its own for the skip');
  assert.ok(r.w.commits()[1]!.paths.includes('docs/roadmap.md'), 'the waiting tick goes into the next item commit');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [x] Forms extra\n');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, undefined, 'the flag is cleared once committed');
  r.mainUntouched();
});

test('roadmap tick while paused: a skip of the last item is committed alone when the run finishes', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n', { rules: { ...presetRules('hands-off'), item: 'stop' } });
  r.f.override(r.step('Finished Forms.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  await r.f.autopilots.pause('hive-fe');
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  assert.deepEqual(r.w.commits().map(commit => commit.title), ['Forms finish'], 'nothing is committed while paused');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, true, 'the tick waits');
  await r.f.autopilots.resume('hive-fe');
  await r.f.autopilots.decide('hive-fe', r.f.autopilots.decisions().find(entry => entry.decision.kind === 'item')!.decision.id, 'continue');
  // finish() commits from the tick resume() started in the background, while the fixture's own ticks return at once; let
  // that tick's real file I/O (the pathspec file) complete between rounds.
  for (const end = Date.now() + 5_000; Date.now() < end && r.f.autopilots.find('hive-fe').state !== 'done';) { await r.f.cycle(1); await new Promise(resolve => setTimeout(resolve, 5)); }
  await r.f.until(() => r.f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(r.w.commits(), [
    { title: 'Forms finish', paths: ['docs/roadmap.md', 'src/forms.ts'] },
    { title: 'Roadmap: ticks made outside an item', paths: ['docs/roadmap.md'] },
  ], 'the waiting tick is committed alone when the run finishes');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, undefined, 'the flag is cleared once committed');
  r.mainUntouched();
});

test('roadmap tick when stopped: a waiting tick stays uncommitted and is logged', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n', { rules: { ...presetRules('hands-off'), item: 'stop' } });
  r.f.override(r.step('Finished Forms.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  await r.f.autopilots.pause('hive-fe');
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, true, 'the tick waits for resume');
  await r.f.autopilots.stop('hive-fe');
  await r.f.cycle(3);
  const autopilot = r.f.autopilots.find('hive-fe');
  assert.equal(autopilot.state, 'stopped');
  assert.deepEqual(r.w.commits().map(commit => commit.title), ['Forms finish'], 'stopping makes no roadmap-only commit');
  assert.equal(r.file(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [ ] Forms extra\n', 'the tick stays written in the worktree');
  const warning = autopilot.log.findIndex(entry => entry.text === 'A roadmap tick is still uncommitted in worktree .wt/forms; it stays for you.');
  assert.ok(warning >= 0, 'the log says the tick stays uncommitted');
  assert.equal(autopilot.log[warning]!.level, 'warn');
  assert.ok(autopilot.log.findIndex(entry => entry.text.startsWith('Stopped by you.')) > warning, 'the note comes before "Stopped by you"');
  r.mainUntouched();
});

test('branch worktree: a tick made while an item is in flight waits and goes into the next item commit, not a commit of its own', async context => {
  const r = await worktreeRoadmap(context, '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n', { preset: 'balanced', rules: { ...presetRules('balanced'), contract: 'auto' } });
  // The first item waits for your answer (its mission stays open); the second may start only when the test allows it.
  const canCreate = r.f.missions.canCreate.bind(r.f.missions); let second = false;
  r.f.missions.canCreate = () => (second || r.f.missions.list().length === 0) && canCreate();
  r.f.override(spec => spec.id.includes('-step-') && spec.name.startsWith('hive-fe-1') ? 'Need the key.\nSTEP RESULT: blocked - missing API key' : '', r.step('Polished Forms.'));
  await r.f.autopilots.start('hive-fe');
  await r.f.until(() => r.f.escalated.length > 0, 'the first item waits for you');
  await r.f.autopilots.itemAction('hive-fe', r.f.autopilots.find('hive-fe').items[2]!.id, 'skip');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, true, 'the tick waits for an item commit');
  assert.deepEqual(r.w.commits(), [], 'no commit while an item is in flight');
  assert.equal(r.file(), '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [-] Forms extra\n');
  // The next item starts with the roadmap file already changed, so its snapshot lists it as changed before the item.
  second = true;
  await r.f.until(() => r.f.autopilots.find('hive-fe').items[1]!.state === 'done', 'second item done');
  assert.deepEqual(r.w.commits(), [{ title: 'Forms polish', paths: ['docs/roadmap.md', 'src/forms.ts'] }], 'the waiting tick and the item\'s own tick go into the item commit');
  assert.equal(r.f.autopilots.find('hive-fe').roadmapPending, undefined, 'the flag is cleared once committed');
  assert.equal(r.file(), '# Roadmap\n- [ ] Forms finish\n- [x] Forms polish\n- [-] Forms extra\n');
  assert.equal(r.f.autopilots.find('hive-fe').items[0]!.state, 'waiting');
  r.mainUntouched();
});

test('branch worktree: checks and review run there, so after-item and done-when commands and the review see the item\'s work', async context => {
  const forms = '/repos/hive/.wt/forms';
  const w = worktrees();
  const f = await fixture(context, { git: w.hook });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Forms finish', reviewer: 'codex', branch: 'FT-forms-HA', afterItem: 'npm run lint', doneWhen: 'npm run build' }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? (w.tree[forms]!.dirty = ' M src/forms.ts\n', 'Finished Forms in its worktree.\nSTEP RESULT: done') : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const after = f.ran.filter(entry => entry.command === 'npm run lint'); const done = f.ran.filter(entry => entry.command === 'npm run build');
  assert.ok(after.length > 0, 'the after-item command ran'); assert.ok(done.length > 0, 'the done-when command ran');
  for (const entry of [...after, ...done]) assert.equal(entry.cwd, forms, `${entry.command} runs in the branch worktree`);
  const review = f.specs.find(spec => /-review-/.test(spec.id));
  assert.ok(review, 'a review ran');
  assert.equal(review.workdir, forms, 'the review session runs in the branch worktree');
  assert.equal(review.repositoryPath, '/repos/hive', 'the approval check stays on the repository');
});

test('branch worktree: the inside-the-repository check applies to the worktree, so a roadmap file outside it is refused', async context => {
  const roadmap = '# Roadmap\n- [ ] Forms finish\n';
  const w = worktrees();
  const f = await fixture(context, { git: w.hook, files: { '.wt/forms/docs/roadmap.md': roadmap, '.wt/outside.md': roadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA' }), '/repos/hive');
  const autopilot = f.autopilots.find('hive-fe');
  const check = async () => (await f.autopilots.readiness(autopilot)).find(item => item.id === 'roadmap')!;
  assert.equal((await check()).level, 'ok', 'the roadmap is read from the branch worktree');
  // Saved state edited by hand (the spec refuses these paths): the check at the file still refuses them.
  for (const file of ['../outside.md', '/repos/hive/docs/roadmap.md']) {
    autopilot.roadmapFile = file; delete autopilot.roadmapStamp;
    const refused = await check();
    assert.equal(refused.level, 'blocked', file);
    assert.match(refused.detail, /The roadmap file must be inside the repository\./, file);
  }
});

test('a checkout the agent left on a detached HEAD is never committed to', async context => {
  let detached = false;
  const f = await fixture(context, { git: args => args[0] === 'rev-parse' && args.includes('--abbrev-ref') ? `${detached ? 'HEAD' : 'feature/hive'}\n` : undefined });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Settings page' }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? (detached = true, f.setDirty(true), 'Detached to compare.\nSTEP RESULT: done') : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items[0]!.state === 'done', 'item done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.ok(!f.git.some(call => call[0] === 'commit'), 'no commit on a detached HEAD');
  assert.equal(autopilot.items[0]!.commit, undefined);
  assert.ok(autopilot.log.some(entry => /Not committed: the main checkout is on a detached HEAD/.test(entry.text)));
  const checks = await f.autopilots.readiness(autopilot);
  assert.match(checks.find(check => check.id === 'branch')?.detail ?? '', /detached HEAD/, 'and a run cannot start that way');
});

/**
 * A roadmap-only commit (a tick made outside an item) in the main checkout: item 1 commits on the Autopilot's branch, then
 * the checkout's branch is set to `branch` and item 2 is skipped. `failCommit` makes Git fail on the roadmap-only commit.
 */
async function roadmapOnly(context: { after(action: () => Promise<void>): void }, branch: string, failCommit = false) {
  let current = 'FT-forms-HA';
  // The roadmap differs from HEAD exactly when its text differs from the last commit, as with real Git.
  const initial = '# Roadmap\n- [ ] Forms finish\n- [ ] Forms polish\n- [ ] Forms extra\n'; let committed = initial; let files: Map<string, string> | undefined;
  const text = () => files?.get('/repos/hive/docs/roadmap.md') ?? initial;
  const roadmapCommit = (args: string[]) => {
    const list = args.find(arg => arg.startsWith('--pathspec-from-file='));
    return !!list && readFileSync(list.slice('--pathspec-from-file='.length), 'utf8') === ':(literal)docs/roadmap.md';
  };
  const f = await fixture(context, { files: { 'docs/roadmap.md': initial },
    git: args => {
      if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return `${current}\n`;
      if (args[0] === 'diff' && args.includes('--name-only') && args.includes(':(literal)docs/roadmap.md')) return text() !== committed ? 'docs/roadmap.md\n' : '';
      if (failCommit && args[0] === 'commit' && roadmapCommit(args)) throw new Error('fatal: cannot lock ref HEAD');
      if (args[0] === 'commit') committed = text();
      return undefined;
    } });
  files = f.files;
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA', rules: { ...presetRules('hands-off'), item: 'stop' } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.decisions().some(entry => entry.decision.kind === 'item'), 'item question');
  assert.equal(f.git.filter(call => call[0] === 'commit').length, 1, 'item 1 is committed on the Autopilot branch');
  current = branch;
  const calls = f.git.length;
  await f.autopilots.itemAction('hive-fe', f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  return { f, autopilot: f.autopilots.find('hive-fe'), after: f.git.slice(calls), roadmap: () => f.files.get('/repos/hive/docs/roadmap.md') };
}

for (const [label, branch, message] of [
  ['detached HEAD', 'HEAD', /Roadmap tick not committed: the main checkout is on a detached HEAD, so it stays uncommitted for you\./],
  ['protected branch', 'main', /Roadmap tick not committed: the main checkout is on main, which Autopilot never commits to, so it stays uncommitted for you\./],
  ['another branch', 'FT-other-HA', /Roadmap tick not committed: the main checkout is on FT-other-HA, not FT-forms-HA, so it stays uncommitted for you\./],
] as const) {
  test(`roadmap-only commit refused: ${label}`, async context => {
    const { autopilot, after, roadmap } = await roadmapOnly(context, branch);
    assert.ok(!after.some(call => call[0] === 'add' || call[0] === 'commit'), `nothing is staged or committed: ${after.map(call => call.join(' ')).join(' | ')}`);
    assert.ok(autopilot.log.some(entry => entry.level === 'warn' && message.test(entry.text)), `log: ${autopilot.log.map(entry => entry.text).join(' | ')}`);
    assert.equal(autopilot.roadmapPending, true, 'the tick stays pending');
    assert.equal(roadmap(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [ ] Forms extra\n', 'the skip is ticked and left uncommitted');
    assert.notEqual(autopilot.state, 'paused', 'a refusal does not pause the Autopilot');
    assert.notEqual(autopilot.hold, 'A commit failed.');
  });
}

test('roadmap-only commit refused: a failed commit pauses and keeps the tick pending', async context => {
  const { autopilot, after, roadmap } = await roadmapOnly(context, 'FT-forms-HA', true);
  assert.ok(after.some(call => call[0] === 'commit'), 'the roadmap-only commit was tried');
  assert.equal(autopilot.state, 'paused');
  assert.equal(autopilot.hold, 'A commit failed.');
  assert.equal(autopilot.roadmapPending, true, 'the tick stays pending');
  assert.ok(autopilot.log.some(entry => entry.level === 'bad' && entry.text.startsWith('Commit failed:') && /cannot lock ref HEAD/.test(entry.text)), `log: ${autopilot.log.map(entry => entry.text).join(' | ')}`);
  assert.equal(roadmap(), '# Roadmap\n- [x] Forms finish\n- [-] Forms polish\n- [ ] Forms extra\n');
});

test('in order: the same block twice sets the item aside, later items wait for your answer, and skipping continues', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ whileWaiting: 'hold' }), '/repos/hive');
  f.override(
    spec => spec.name.startsWith('hive-fe-1') && spec.id.includes('-step-') ? 'No password.\nSTEP RESULT: blocked - E2E_PASSWORD is not set in the environment' : '',
    spec => spec.name.startsWith('hive-fe-1') && spec.id.includes('-step-') ? 'Still none.\nSTEP RESULT: blocked - E2E_PASSWORD is not set; the owner must export it' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.asked.some(decision => decision.kind === 'order'), 'order question');
  let autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.items[0]!.state, 'failed'); assert.match(autopilot.items[0]!.note!, /Blocked 2 times: E2E_PASSWORD/);
  assert.ok(f.reports.some(report => /blocked 2 times on step 1 for the same reason[\s\S]*Fix the cause/.test(report.text)), 'you are told what needs fixing');
  assert.equal(f.specs.filter(spec => spec.name.startsWith('hive-fe-1') && spec.id.includes('-step-')).length, 2, 'no third attempt at the same wall');
  await f.cycle(4);
  autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.items[1]!.state, 'todo', 'the next item builds on the first, so it waits');
  const order = f.autopilots.decisions().find(item => item.decision.kind === 'order')!.decision;
  assert.deepEqual(order.options, ['retry', 'skip']); assert.equal(order.fallback, undefined, 'Jarvis does not guess past a broken base');
  await f.autopilots.decide('hive-fe', order.id, 'skip');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:skipped', 'Dashboard widgets:done']);
});

test('when nothing can run and questions wait, you are told at once, not in the next digest', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ preset: 'balanced', rules: { ...presetRules('balanced'), contract: 'auto' }, whileWaiting: 'hold', digestHours: 12 }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? 'Need the key.\nSTEP RESULT: blocked - missing API key' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.escalated.length > 0, 'escalation');
  await f.cycle(1);
  assert.ok(!f.reports.some(report => /nothing is running/.test(report.text)), 'a short grace period first');
  f.advance(3 * 60_000); await f.cycle(2);
  const stalls = () => f.reports.filter(report => /nothing is running/.test(report.text));
  assert.equal(stalls().length, 1); assert.match(stalls()[0]!.text, /missing API key/);
  f.advance(30 * 60_000); await f.cycle(3);
  assert.equal(stalls().length, 1, 'told once per stall');
});

test('a JSON step result feeds roadmap proposals, notes and questions; an unreadable one goes through the failure rule', async context => {
  const roadmap = '# Roadmap\n- [ ] Settings page\n- [ ] Dashboard widgets\n';
  const f = await fixture(context, { files: { 'docs/roadmap.md': roadmap } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, rules: presetRules('hands-off') }), '/repos/hive');
  const json = (extra: Record<string, unknown>) => JSON.stringify({ version: 1, status: 'done', summary: 'Built the settings page.', blockedReason: '', checks: [],
    roadmapAdd: [], roadmapDrop: [], notes: [], questions: [], ...extra });
  f.override(
    // First run: a result of an unknown version. The failure rule retries with the reason; nothing is taken as done.
    spec => spec.id.includes('-step-') && spec.name.startsWith('hive-fe-1') ? `Done.\n\n${json({ version: 7 })}` : '',
    spec => spec.id.includes('-step-') && spec.name.startsWith('hive-fe-1')
      ? `Built it. ROADMAP+ Text in the prose is not read\n\n${json({ roadmapAdd: ['Settings validation errors'], notes: ['Fixtures live in tests/fixtures'], questions: ['Keep the old settings URL?'] })}` : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  const first = autopilot.items[0]!;
  assert.deepEqual(first.ledger!.steps['step-1']!.results, { malformed: 1, structured: 1 }, 'both runs of the step are recorded with their path');
  assert.equal(first.summary, 'Built the settings page.');
  assert.ok(f.specs.some(spec => spec.name.startsWith('hive-fe-1') && /Jarvis could not read the step result: its JSON result was invalid \(version 7/.test(spec.prompt)), 'the retry says why');
  assert.deepEqual(items(autopilot).slice(0, 2), ['Settings page:done', 'Settings validation errors:done']);
  assert.ok(!autopilot.items.some(item => /prose/.test(item.text)), 'only the JSON fields propose roadmap changes');
  assert.match(f.files.get('/repos/hive/docs/roadmap.md')!, /- \[x\] Settings validation errors/);
  assert.deepEqual(autopilot.notes, ['Fixtures live in tests/fixtures']);
  assert.match(autopilot.log.map(entry => entry.text).join('\n'), /The agent asks about "Settings page": Keep the old settings URL\?/);
  assert.match(f.autopilots.outcome(autopilot), /step results 1 JSON, 1 unreadable/);
});

test('facts from NOTE+ lines brief later items, the rules survive a long brief, and work time includes missions', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ endpoint: 'E'.repeat(2000), playbook: 'P'.repeat(4000) }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') && spec.name.startsWith('hive-fe-1') ? 'Done.\nNOTE+ Run e2e on the isolated 4173 stack with .tmp/stack.env\nSTEP RESULT: done' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.deepEqual(autopilot.notes, ['Run e2e on the isolated 4173 stack with .tmp/stack.env']);
  assert.doesNotMatch(autopilot.items[0]!.summary ?? '', /NOTE\+/);
  const second = f.specs.find(spec => spec.id.includes('-plan') && spec.name.startsWith('hive-fe-2'))!;
  assert.match(second.prompt, /What earlier items found[\s\S]*isolated 4173 stack/);
  for (const spec of f.specs.filter(item => item.id.includes('-plan'))) {
    assert.match(spec.prompt, /Do not push, merge or deploy/, 'the rules are never cut off');
    assert.match(spec.prompt, /add a line "NOTE\+ <fact>"/);
    assert.match(spec.prompt, /check its pipeline result, not just that the branch exists/);
  }
  const missionMs = f.missions.list().reduce((sum, mission) => sum + mission.usedMs, 0);
  assert.ok(missionMs > 0 && f.autopilots.workMs(autopilot) >= missionMs, 'minutes of work count the missions');
});

test('a reviewer that cannot review is not counted as an approval', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ reviewer: 'codex', roadmap: '- [ ] Forms resume' }), '/repos/hive');
  f.override(spec => /-review-/.test(spec.id) ? 'Format: REVIEW: approve\nThe diff only deletes six uploads.\nREVIEW: cannot-review - the diff has none of the described Forms work' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  assert.match(autopilot.items[0]!.reviewNote!, /none of the described Forms work/);
  assert.ok(!autopilot.log.some(entry => /codex approved/.test(entry.text)), 'never logged as approved');
  assert.ok(f.reports.some(report => /is not reviewed: codex could not review it/.test(report.text)));
  assert.deepEqual(items(autopilot), ['Forms resume:done'], 'no fix item: there is nothing to fix, only to check');
});

test('Autopilot missions carry the push opt-in, and only when it is on', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ mode: 'full', pushBranches: true, roadmap: '- [ ] Publish' }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.specs.some(spec => spec.id.includes('-step-')), 'a step');
  assert.deepEqual(f.specs.find(spec => spec.id.includes('-step-'))!.allow, { branches: true });
  assert.match(f.specs.find(spec => spec.id.includes('-plan'))!.prompt, /Do not merge or deploy\. Push only when/);
  assert.equal(f.specs.find(spec => spec.id.includes('-plan'))!.allow, undefined, 'planning is read-only and gets nothing extra');
});

test('with real Git, the commit holds only the item\'s own paths: what you had staged or changed before stays out of it', async context => {
  const { execFileSync } = await import('node:child_process'); const { writeFile: write } = await import('node:fs/promises');
  const real = await mkdtemp(join(tmpdir(), 'jarvis-autopilot-git-')); context.after(() => rm(real, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync('git', args, { cwd: real, encoding: 'utf8' });
  run('init', '-q', '-b', 'FT-x-HA'); run('config', 'user.email', 'test@example.com'); run('config', 'user.name', 'Test');
  await write(join(real, 'old.ts'), 'export const old = 1;\n'); await write(join(real, 'café.md'), 'menu\n'); run('add', '-A'); run('commit', '-q', '-m', 'base');
  await write(join(real, 'café.md'), 'menu, changed by you\n');
  await write(join(real, 'user.txt'), 'yours\n'); run('add', 'user.txt');
  const f = await fixture(context, { git: (args, cwd) => cwd === '/repos/hive'
    ? execFileSync('git', args, { cwd: real, encoding: 'utf8' }).split(real).join('/repos/hive') : undefined });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Agent work', branch: 'FT-x-HA' }), '/repos/hive');
  f.override(spec => spec.id.includes('-step-') ? (execFileSync('sh', ['-c', 'printf agent > agent.txt && git mv old.ts new.ts'], { cwd: real }), 'Done.\nSTEP RESULT: done') : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(run('show', '--name-status', '--format=', 'HEAD').trim().split('\n').sort(), ['A\tagent.txt', 'R100\told.ts\tnew.ts']);
  assert.equal(run('diff', '--cached', '--name-only').trim(), 'user.txt', 'your staged file stays staged and out of the commit');
  assert.match(run('status', '--porcelain'), /^ M "?caf/m, 'your earlier change to café.md stays uncommitted');
  assert.equal(run('log', '--format=%s').trim().split('\n')[0], 'Agent work');
});

test('branch worktree, real Git: the run works in the branch worktree, commits every tick with the work, and leaves a dirty main checkout untouched', async context => {
  const { execFileSync } = await import('node:child_process'); const { mkdir, readFile, writeFile: write } = await import('node:fs/promises'); const { existsSync, realpathSync, writeFileSync } = await import('node:fs');
  // The real path, so the paths Git prints map back to /repos/hive.
  const real = realpathSync(await mkdtemp(join(tmpdir(), 'jarvis-autopilot-wt-'))); context.after(() => rm(real, { recursive: true, force: true }));
  const wt = join(real, '.tmp/wt');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const main = (...args: string[]) => git(real, ...args); const tree = (...args: string[]) => git(wt, ...args);
  main('init', '-q', '-b', 'devel'); main('config', 'user.email', 'test@example.com'); main('config', 'user.name', 'Test');
  // A missing hooks folder keeps your global Git hooks out of the test's commits and Autopilot's.
  main('config', 'core.hooksPath', join(real, '.no-hooks'));
  const roadmap = '# Roadmap\n- [ ] First item\n- [ ] Gate: Merge it (until `check-merged`)\n- [ ] Second item\n- [ ] Gate: Review it yourself\n';
  await mkdir(join(real, 'docs')); await mkdir(join(real, 'src'));
  await write(join(real, 'docs/roadmap.md'), roadmap); await write(join(real, 'src/app.ts'), 'export const app = 1;\n');
  main('add', '-A'); main('commit', '-q', '-m', 'base');
  const base = main('rev-parse', 'HEAD').trim();
  main('worktree', 'add', '-q', wt, '-b', 'FT-wt-HA');
  // Your unfinished work in the main checkout.
  await write(join(real, 'src/app.ts'), 'export const app = 2; // yours, not committed\n'); await write(join(real, 'notes.txt'), 'your notes\n');
  const before = { head: main('rev-parse', 'HEAD'), status: main('status', '--porcelain'), roadmap: await readFile(join(real, 'docs/roadmap.md')),
    app: await readFile(join(real, 'src/app.ts')), notes: await readFile(join(real, 'notes.txt')) };

  const toReal = (path: string) => path === '/repos/hive' || path.startsWith('/repos/hive/') ? real + path.slice('/repos/hive'.length) : undefined;
  // Synchronous I/O only: the fixture's cycles never wait for the event loop, so an fs promise would not settle in them.
  const f = await fixture(context, {
    git: (args, cwd) => { const at = toReal(cwd); return at ? git(at, ...args).split(real).join('/repos/hive') : undefined; },
    read: path => { const at = toReal(path); return at && existsSync(at) ? readFileSync(at, 'utf8') : undefined; },
    write: (path, text) => { const at = toReal(path); if (!at) return false; writeFileSync(at, text); return true; },
  });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-wt-HA', commit: true, doneWhen: 'npm run build' }), '/repos/hive');
  assert.equal(f.autopilots.find('hive-fe').workdir, '/repos/hive/.tmp/wt', 'the run is bound to the branch worktree');
  const workdirs: string[] = [];
  const step = (file: string) => (spec: MissionSpec) => {
    if (!spec.id.includes('-step-')) return '';
    const where = spec.workdir ?? spec.repositoryPath; workdirs.push(where);
    execFileSync('sh', ['-c', `printf 'export const done = true;\\n' > src/${file}`], { cwd: toReal(where) });
    return `Wrote src/${file}.\nSTEP RESULT: done`;
  };
  f.override(step('first.ts'), step('second.ts'));
  f.results({ 'check-merged': [false, true], 'npm run build': [true, true, true] });
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'waiting' && f.ran.some(entry => entry.command === 'check-merged'), 'first gate waiting and polled');
  f.advance(6 * 60_000);
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'done', 'the first gate passes by its check');
  const last = () => f.autopilots.find('hive-fe').items[3]!;
  await f.until(() => last().state === 'waiting' && f.autopilots.find('hive-fe').decisions.length === 1, 'only the last gate asks you');
  assert.equal(f.autopilots.find('hive-fe').decisions[0]!.item, last().id);
  await f.autopilots.decide('hive-fe', undefined, 'done');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');

  assert.deepEqual(workdirs, ['/repos/hive/.tmp/wt', '/repos/hive/.tmp/wt'], 'both steps run in the branch worktree');
  for (const entry of f.ran) assert.equal(entry.cwd, '/repos/hive/.tmp/wt', `${entry.command} runs in the branch worktree`);
  // 1. Nothing is left uncommitted in the worktree.
  assert.equal(tree('status', '--porcelain'), '', 'the worktree is clean');
  // 2. The committed roadmap has every item ticked.
  const ticked = '# Roadmap\n- [x] First item\n- [x] Gate: Merge it (until `check-merged`)\n- [x] Second item\n- [x] Gate: Review it yourself\n';
  assert.equal(tree('show', 'HEAD:docs/roadmap.md'), ticked);
  // 3. Each item commit holds its work and its own tick; the gate ticks are committed (alone, or with the next item).
  const commits = tree('log', '--name-only', '--format=%x01%H%x02%s', `${base}..HEAD`).split('\x01').filter(Boolean).map(entry => {
    const [head, ...rest] = entry.split('\n'); const [sha, subject] = head!.split('\x02');
    return { sha: sha!, subject: subject!, paths: rest.map(line => line.trim()).filter(Boolean).sort() };
  }).reverse();
  const at = (sha: string) => tree('show', `${sha}:docs/roadmap.md`);
  const first = commits.find(commit => commit.subject === 'First item'); const second = commits.find(commit => commit.subject === 'Second item');
  assert.ok(first && second, `item commits: ${JSON.stringify(commits)}`);
  assert.deepEqual(first.paths, ['docs/roadmap.md', 'src/first.ts'], 'the first item commits its tick with its work');
  assert.deepEqual(second.paths, ['docs/roadmap.md', 'src/second.ts'], 'the second item commits its tick with its work');
  assert.match(at(first.sha), /- \[x\] First item\n- \[ \] Gate: Merge it/, 'the first commit holds only its own tick');
  assert.match(at(second.sha), /- \[x\] First item\n- \[x\] Gate: Merge it .*\n- \[x\] Second item\n- \[ \] Gate: Review it yourself/, 'the first gate tick is committed by the second item at the latest');
  for (const commit of commits.filter(commit => commit !== first && commit !== second))
    assert.deepEqual(commit.paths, ['docs/roadmap.md'], `a tick commit holds only the roadmap file: ${commit.subject}`);
  // The second item's commit has the last gate open and HEAD has it ticked, so its tick has a commit of its own.
  assert.notEqual(commits.at(-1), second, `the last gate tick is committed after the second item: ${JSON.stringify(commits.map(commit => commit.subject))}`);
  assert.equal(await readFile(join(wt, 'docs/roadmap.md'), 'utf8'), ticked, 'the worktree file matches its commit');
  // 4. The dirty main checkout is never modified (J1).
  assert.equal(main('rev-parse', 'HEAD'), before.head, 'the main checkout\'s HEAD did not move');
  assert.equal(main('status', '--porcelain'), before.status, 'the main checkout\'s status is unchanged');
  assert.deepEqual(await readFile(join(real, 'docs/roadmap.md')), before.roadmap, 'the main checkout\'s roadmap is byte-identical');
  assert.deepEqual(await readFile(join(real, 'src/app.ts')), before.app, 'your change to src/app.ts is untouched');
  assert.deepEqual(await readFile(join(real, 'notes.txt')), before.notes, 'your untracked notes are untouched');
  assert.equal(main('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'devel', 'the main checkout stays on devel');
  // 5. Branch devel did not move.
  assert.equal(main('rev-parse', 'refs/heads/devel').trim(), base, 'devel did not move');
});

test('retrying a set-aside item from its menu answers the order question, so the run continues', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ whileWaiting: 'hold' }), '/repos/hive');
  f.override(
    spec => spec.name.startsWith('hive-fe-1') && spec.id.includes('-step-') ? 'No password.\nSTEP RESULT: blocked - E2E_PASSWORD is not set in the environment' : '',
    spec => spec.name.startsWith('hive-fe-1') && spec.id.includes('-step-') ? 'Still none.\nSTEP RESULT: blocked - E2E_PASSWORD is not set; the owner must export it' : '');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.asked.some(decision => decision.kind === 'order'), 'order question');
  const first = f.autopilots.find('hive-fe').items[0]!;
  await f.autopilots.itemAction('hive-fe', first.id, 'retry');
  assert.ok(!f.autopilots.find('hive-fe').decisions.some(decision => decision.kind === 'order'), 'the question is withdrawn');
  assert.equal(f.autopilots.find('hive-fe').items[0]!.blocked, undefined, 'the repeated-block count starts again');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:done', 'Dashboard widgets:done']);
});

test('when the unfinished-mission limit is full, the next item waits instead of being set aside', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec(), '/repos/hive');
  const missions = f.missions as unknown as { unfinished(): number }; const real = missions.unfinished.bind(missions);
  missions.unfinished = () => 10;
  assert.equal(f.missions.canCreate(), false);
  await f.autopilots.start('hive-fe'); await f.cycle(4);
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:todo', 'Dashboard widgets:todo'], 'nothing failed while there was no room');
  missions.unfinished = real;
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  assert.deepEqual(items(f.autopilots.find('hive-fe')), ['Settings page:done', 'Dashboard widgets:done']);
});

/**
 * A dirty main checkout (/repos/hive on feature/hive with your change to notes.txt) and, once `worktree add` ran, a worktree
 * on the Autopilot's branch at .tmp/autopilot-hive-fe. `calls` records every Git call with its folder.
 */
function dirtyMain(options: { branchExists?: boolean; ignored?: boolean; mainBranch?: string; staleWorktree?: boolean } = {}) {
  const main = '/repos/hive'; const target = '/repos/hive/.tmp/autopilot-hive-fe';
  const calls: { args: string[]; cwd: string }[] = [];
  let added: string | undefined;
  const hook: GitHook = (args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${main}\nHEAD m1\nbranch refs/heads/${options.mainBranch ?? 'feature/hive'}\n\n`
      + (options.staleWorktree ? `worktree ${target}\nHEAD old1\nbranch refs/heads/FT-old-HA\n\n` : '')
      + (added ? `worktree ${added}\nHEAD abc1234\nbranch refs/heads/FT-x-HA\n\n` : '');
    if (args[0] === 'worktree' && args[1] === 'add') { added = args.includes('-b') ? args[4] : args[2]; return ''; }
    if (args[0] === 'check-ignore') { if (options.ignored === false) throw new Error('exit 1'); return ''; }
    if (args[0] === 'rev-parse' && args.includes('refs/heads/FT-x-HA')) { if (options.branchExists) return 'abc1234\n'; throw new Error('missing'); }
    if (cwd === main) {
      if (args[0] === 'status') return ' M notes.txt\n';
      if (args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return `${options.mainBranch ?? 'feature/hive'}\n`;
      if (args[0] === 'rev-parse') return 'm1\n';
      if (args[0] === 'diff') return '';
    }
    if (cwd === target && args[0] === 'rev-parse' && args.includes('--abbrev-ref')) return 'FT-x-HA\n';
    return undefined;
  };
  /** Calls that would change the main checkout: Autopilot must never make one. */
  const touched = () => calls.filter(call => call.cwd === main && ['checkout', 'switch', 'stash', 'reset', 'add', 'commit', 'restore', 'clean'].includes(call.args[0]!));
  return { hook, calls, target, touched };
}

test('dirty main checkout: readiness offers a branch worktree, and start() refuses without touching it', async context => {
  const d = dirtyMain();
  const f = await fixture(context, { git: d.hook });
  await f.autopilots.define(f.spec({ branch: 'FT-x-HA' }), '/repos/hive');
  const checks = await f.autopilots.readiness(f.autopilots.find('hive-fe'));
  const check = checks.find(item => item.id === 'worktree')!;
  assert.equal(check.level, 'blocked');
  assert.deepEqual(check.action, { kind: 'worktree', path: '.tmp/autopilot-hive-fe', label: 'Start in a new worktree' });
  assert.match(check.detail, /1 uncommitted change\(s\) in the main checkout, which is on feature\/hive, not FT-x-HA\. Autopilot never switches, stashes, resets or commits them/);
  assert.equal(checks.find(item => item.id === 'git')!.level, 'warning', 'the existing working-tree warning stays');
  await assert.rejects(f.autopilots.start('hive-fe'), /Not ready: .*Working folder: 1 uncommitted change/);
  assert.deepEqual(d.touched(), [], 'no checkout, stash, reset, add or commit in the main checkout');
  assert.equal(f.autopilots.find('hive-fe').state, 'draft');
});

for (const exists of [false, true]) {
  test(`dirty main checkout: startInWorktree() adds a worktree on ${exists ? 'the existing' : 'a new'} branch under .tmp/ and runs there`, async context => {
    const d = dirtyMain({ branchExists: exists });
    const f = await fixture(context, { git: d.hook });
    await f.autopilots.define(f.spec({ roadmap: '- [ ] Settings page', branch: 'FT-x-HA' }), '/repos/hive');
    await f.autopilots.startInWorktree('hive-fe');
    const adds = d.calls.filter(call => call.args[0] === 'worktree' && call.args[1] === 'add');
    assert.deepEqual(adds.map(call => call.args), [exists ? ['worktree', 'add', d.target, 'FT-x-HA'] : ['worktree', 'add', '-b', 'FT-x-HA', d.target, 'HEAD']]);
    assert.equal(adds[0]!.cwd, '/repos/hive');
    const autopilot = f.autopilots.find('hive-fe');
    assert.equal(autopilot.workdir, d.target, 'the run is bound to the new worktree');
    assert.equal(autopilot.state, 'running');
    assert.ok(autopilot.log.some(entry => /Created the worktree \.tmp\/autopilot-hive-fe on FT-x-HA; the main checkout and its uncommitted changes are left alone/.test(entry.text)));
    await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
    const steps = f.specs.filter(spec => spec.id.includes('-step-'));
    assert.ok(steps.length > 0);
    for (const step of steps) assert.equal(step.workdir, d.target, 'mission steps run in the new worktree');
    const commits = d.calls.filter(call => call.args[0] === 'commit');
    assert.ok(commits.length > 0 && commits.every(call => call.cwd === d.target), 'the item is committed in the new worktree');
    assert.deepEqual(d.touched(), [], 'no checkout, stash, reset, add or commit in the main checkout');
  });
}

test('dirty main checkout: startInWorktree() refuses when .tmp/ is not ignored, and adds no worktree', async context => {
  const d = dirtyMain({ ignored: false });
  const f = await fixture(context, { git: d.hook });
  await f.autopilots.define(f.spec({ branch: 'FT-x-HA' }), '/repos/hive');
  await assert.rejects(f.autopilots.startInWorktree('hive-fe'), /Add \.tmp\/ to \.gitignore first/);
  assert.ok(!d.calls.some(call => call.args[0] === 'worktree' && call.args[1] === 'add'), 'git worktree add never ran');
  assert.equal(f.autopilots.find('hive-fe').state, 'draft');
  assert.deepEqual(d.touched(), []);
});

test('dirty main checkout: startInWorktree() refuses when a worktree already exists at .tmp/autopilot-<name>, and adds none', async context => {
  const d = dirtyMain({ staleWorktree: true });
  const f = await fixture(context, { git: d.hook });
  await f.autopilots.define(f.spec({ branch: 'FT-x-HA' }), '/repos/hive');
  await assert.rejects(f.autopilots.startInWorktree('hive-fe'), /A worktree already exists at \.tmp\/autopilot-hive-fe\. Check it out on FT-x-HA, or remove it/);
  assert.ok(!d.calls.some(call => call.args[0] === 'worktree' && call.args[1] === 'add'), 'git worktree add never ran');
  assert.equal(f.autopilots.find('hive-fe').state, 'draft');
  assert.equal(f.autopilots.find('hive-fe').workdir, undefined);
  assert.deepEqual(d.touched(), []);
});

for (const [label, realpath] of [
  ['.tmp is a symlink to a folder outside the repository', async (path: string) => path === '/repos/hive/.tmp' ? '/elsewhere/scratch' : path === '/repos/hive' ? path : undefined],
  ['.tmp is a symlink to the repository root', async (path: string) => path === '/repos/hive/.tmp' ? '/repos/hive' : path === '/repos/hive' ? path : undefined],
  ['the target is a symlink out of .tmp', async (path: string) => path === '/repos/hive/.tmp/autopilot-hive-fe' ? '/elsewhere/wt' : path.startsWith('/repos/hive') ? path : undefined],
  ['.tmp is a dangling symlink', async (path: string) => { if (path === '/repos/hive/.tmp') throw new Error('ENOENT'); return path === '/repos/hive' ? path : undefined; }],
] as const) {
  test(`dirty main checkout: startInWorktree() refuses before git worktree add when ${label}`, async context => {
    const d = dirtyMain();
    const f = await fixture(context, { git: d.hook, realpath });
    await f.autopilots.define(f.spec({ branch: 'FT-x-HA' }), '/repos/hive');
    await assert.rejects(f.autopilots.startInWorktree('hive-fe'), /\.tmp\/autopilot-hive-fe does not resolve inside the repository/);
    assert.ok(!d.calls.some(call => call.args[0] === 'worktree' && call.args[1] === 'add'), 'git worktree add never ran');
    assert.equal(f.autopilots.find('hive-fe').state, 'draft');
    assert.equal(f.autopilots.find('hive-fe').workdir, undefined);
    assert.deepEqual(d.touched(), []);
  });
}

test('dirty main checkout: a .tmp folder that resolves inside the repository is accepted', async context => {
  const d = dirtyMain();
  // The repository reached through a symlinked parent: .tmp resolves inside the repository's own real path.
  const f = await fixture(context, { git: d.hook, realpath: async path => path.startsWith('/repos/hive') ? `/data${path}` : undefined });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Settings page', branch: 'FT-x-HA' }), '/repos/hive');
  await f.autopilots.startInWorktree('hive-fe');
  assert.equal(d.calls.filter(call => call.args[0] === 'worktree' && call.args[1] === 'add').length, 1);
  assert.equal(f.autopilots.find('hive-fe').state, 'running');
  await f.autopilots.stop('hive-fe');
});

test('dirty main checkout already on the branch: no worktree check, and startInWorktree() is not needed', async context => {
  const d = dirtyMain({ mainBranch: 'FT-x-HA' });
  const f = await fixture(context, { git: d.hook });
  await f.autopilots.define(f.spec({ branch: 'FT-x-HA' }), '/repos/hive');
  const checks = await f.autopilots.readiness(f.autopilots.find('hive-fe'));
  assert.ok(!checks.some(check => check.id === 'worktree'), 'no worktree check when nothing needs switching');
  await assert.rejects(f.autopilots.startInWorktree('hive-fe'), /Not needed/);
  assert.ok(!d.calls.some(call => call.args[0] === 'worktree' && call.args[1] === 'add'));
});

test('real Git: your own uncommitted edits to the roadmap file are never committed, by a gate tick or by a later item', async context => {
  const { execFileSync } = await import('node:child_process'); const { mkdir, readFile, writeFile: write } = await import('node:fs/promises'); const { existsSync, realpathSync, writeFileSync } = await import('node:fs');
  const real = realpathSync(await mkdtemp(join(tmpdir(), 'jarvis-autopilot-own-'))); context.after(() => rm(real, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: real, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'FT-own-HA'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test'); git('config', 'core.hooksPath', join(real, '.no-hooks'));
  await mkdir(join(real, 'docs')); await mkdir(join(real, 'src'));
  await write(join(real, 'docs/roadmap.md'), '# Roadmap\n- [ ] First item\n- [ ] Gate: Merge it (until `check-merged`)\n- [ ] Second item\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base'); const base = git('rev-parse', 'HEAD').trim();
  // Your own note in the roadmap, not committed.
  await write(join(real, 'docs/roadmap.md'), '# Roadmap\nMY PRIVATE DRAFT NOTES\n- [ ] First item\n- [ ] Gate: Merge it (until `check-merged`)\n- [ ] Second item\n');
  const toReal = (path: string) => path === '/repos/hive' || path.startsWith('/repos/hive/') ? real + path.slice('/repos/hive'.length) : undefined;
  const f = await fixture(context, {
    git: (args, cwd) => { const at = toReal(cwd); return at ? git2(at, args).split(real).join('/repos/hive') : undefined; },
    read: path => { const at = toReal(path); return at && existsSync(at) ? readFileSync(at, 'utf8') : undefined; },
    write: (path, text) => { const at = toReal(path); if (!at) return false; writeFileSync(at, text); return true; },
  });
  function git2(cwd: string, args: string[]) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  const step = (file: string) => (spec: MissionSpec) => spec.id.includes('-step-') ? (execFileSync('sh', ['-c', `printf 'export const done = true;\\n' > src/${file}`], { cwd: real }), `Wrote src/${file}.\nSTEP RESULT: done`) : '';
  f.override(step('first.ts'), step('second.ts'));
  f.results({ 'check-merged': [false, true] });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-own-HA', commit: true }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').items[1]!.state === 'waiting' && f.ran.some(entry => entry.command === 'check-merged'), 'gate polled');
  f.advance(6 * 60_000);
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const commits = git('log', '--format=%H', `${base}..HEAD`).trim().split('\n').filter(Boolean);
  assert.ok(commits.length >= 2, 'both items were committed');
  for (const sha of commits) assert.doesNotMatch(git('show', `${sha}:docs/roadmap.md`), /MY PRIVATE DRAFT NOTES/, `commit ${sha.slice(0, 7)} holds none of your roadmap edits`);
  for (const sha of commits) assert.doesNotMatch(git('show', '--name-only', '--format=', sha), /docs\/roadmap\.md/, `commit ${sha.slice(0, 7)} leaves the roadmap file to you`);
  assert.match(await readFile(join(real, 'docs/roadmap.md'), 'utf8'), /MY PRIVATE DRAFT NOTES\n- \[x\] First item\n- \[x\] Gate: Merge it .*\n- \[x\] Second item/, 'your note and Autopilot\'s ticks stay in the working file');
  assert.match(git('status', '--porcelain'), /^ M docs\/roadmap\.md$/m, 'the roadmap stays uncommitted for you');
  assert.ok(f.autopilots.find('hive-fe').log.some(entry => /changes that are not Autopilot's/.test(entry.text)), 'the log says why the tick was not committed');
});

test('a fresh start forgets a roadmap tick left waiting by a stopped run, so the new run never commits it', async context => {
  const f = await fixture(context, { files: { 'docs/roadmap.md': '# Roadmap\n- [ ] Settings page\n- [ ] Dashboard widgets\n' } });
  await f.autopilots.define(f.spec({ roadmapFile: 'docs/roadmap.md', roadmap: undefined, branch: 'FT-forms-HA' }), '/repos/hive');
  await f.autopilots.start('hive-fe'); await f.autopilots.pause('hive-fe');
  await f.autopilots.itemAction('hive-fe', f.autopilots.find('hive-fe').items[1]!.id, 'skip');
  assert.equal(f.autopilots.find('hive-fe').roadmapPending, true, 'a tick while paused waits');
  await f.autopilots.stop('hive-fe');
  assert.equal(f.autopilots.find('hive-fe').roadmapPending, true, 'stopping leaves it for you');
  await f.autopilots.start('hive-fe');
  assert.equal(f.autopilots.find('hive-fe').roadmapPending, undefined, 'a new run starts without it');
  assert.equal(f.autopilots.find('hive-fe').roadmapOwn, undefined);
});

test('a branch worktree outside the approved repository blocks the start instead of being used', async context => {
  const f = await fixture(context, { git: args => args[0] === 'worktree'
    ? 'worktree /repos/hive\nHEAD m1\nbranch refs/heads/devel\n\nworktree /elsewhere/forms\nHEAD f1\nbranch refs/heads/FT-forms-HA\n' : undefined });
  await f.autopilots.define(f.spec({ roadmap: '- [ ] Forms finish', branch: 'FT-forms-HA' }), '/repos/hive');
  const autopilot = f.autopilots.find('hive-fe');
  assert.equal(autopilot.workdir, undefined, 'the outside worktree is not bound');
  const checks = await f.autopilots.readiness(autopilot);
  const location = checks.find(check => check.id === 'location');
  assert.equal(location?.level, 'blocked'); assert.match(location!.detail, /outside the approved repository/);
  await assert.rejects(f.autopilots.start('hive-fe'), /Not ready/);
  assert.ok(!f.git.some(call => call[0] === 'checkout'), 'the main checkout is never switched');
});

test('outcome ledger: each item records turns, tokens, time, provider and review verdict; totals are the sum of the turns', async context => {
  const reported: Usage[] = [];
  // Claude reports tokens for planning and steps; Codex reviews without reporting any.
  const f = await fixture(context, { usage: spec => {
    const usage = spec.id.includes('-review-') ? undefined : spec.id.endsWith('-plan') ? { inputTokens: 1000, outputTokens: 200, costUsd: 0.01 } : { inputTokens: 4000, outputTokens: 600 };
    if (usage) reported.push(usage); return usage;
  } });
  await f.autopilots.define(f.spec({ reviewer: 'codex' }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  for (const item of autopilot.items) {
    assert.deepEqual(Object.keys(item.ledger!.steps).sort(), ['plan', 'review', 'step-1'], 'turns are kept per mission step');
    assert.deepEqual(item.ledger!.steps.plan!.agents, ['claude']); assert.deepEqual(item.ledger!.steps.review!.agents, ['codex']);
    assert.equal(item.ledger!.steps.review!.counted, 0, 'the review reported no tokens'); assert.equal(item.ledger!.steps.review!.inputTokens, undefined, 'and none are stored');
    assert.deepEqual(item.ledger!.review, { verdict: 'approved', agent: 'codex' });
    assert.equal(itemTally(item)!.turns, 3); assert.equal(itemTally(item)!.ms, 3 * 60_000);
    assert.deepEqual(item.ledger!.steps['step-1']!.results, { text: 1 }, 'the step records which path its result was read through');
    assert.ok(item.ledger!.firstAt! <= item.startedAt! && item.endedAt! > item.ledger!.firstAt!, 'wall time runs from the first start to the end');
  }
  const { tally } = runTally(autopilot.items, autopilot.validationLedger);
  assert.equal(tally.turns, f.specs.length, 'every planning, step and review turn is recorded once');
  assert.equal(tokens(tally), reported.reduce((total, usage) => total + usage.inputTokens! + usage.outputTokens!, 0), 'the total equals the sum of the recorded turns');
  const final = f.reports.at(-1)!.text;
  assert.match(final, /Cost so far: 20\.8k tokens \+ unknown \(2 of 8 turns unreported\) · 8 turns · 8 min agent time\./);
  assert.match(final, /✓ Settings page \(verified, c1\) · 5\.8k tokens \+ unknown \(1 of 3 turns unreported\) · 3 turns · 3 min agent time/);
  const report = f.autopilots.outcome(autopilot);
  assert.match(report, /## Accepted \(2\)\n- \*\*Settings page\*\*: 5,800 tokens \+ unknown \(1 of 3 turns unreported\) \(in 5,000 \/ out 800\) .* · claude, codex · step results 1 text · review approved by codex · mission verified · commit c1/);
  assert.match(report, /- Cost per accepted item: at least 10,400 tokens counting all recorded work.*at least 5,800 tokens for the accepted items alone/);
  // A record saved before the ledger existed still loads, and its cost reads as not recorded rather than zero.
  const saved = JSON.parse(JSON.stringify(f.state.data.global.autopilots)) as Autopilot[];
  for (const item of saved[0]!.items) delete item.ledger;
  delete saved[0]!.validationLedger;
  f.state.data.global.autopilots = saved;
  const old = f.autopilots.find('hive-fe');
  assert.match(f.autopilots.summary(old), /Cost so far: no agent turns \+ 2 items with usage not recorded\.[\s\S]*✓ Settings page \(verified, c1\) · usage not recorded/);
  assert.match(f.autopilots.outcome(old), /- Cost per accepted item: unknown/);
});

test('outcome ledger: time waiting for you counts while a question is open, once even when questions overlap', async context => {
  const f = await fixture(context);
  await f.autopilots.define(f.spec({ rules: { ...presetRules('hands-off'), plan: 'ask' } }), '/repos/hive');
  await f.autopilots.start('hive-fe');
  await f.until(() => f.autopilots.find('hive-fe').escalated.length === 2, 'both plans escalated');
  assert.ok(f.autopilots.find('hive-fe').waitingSince !== undefined);
  f.advance(2 * 60 * 60_000);
  for (const mission of f.missions.list()) await f.missions.decide(mission.name, mission.decision!.id, 'approve');
  await f.until(() => f.autopilots.find('hive-fe').state === 'done', 'done');
  const autopilot = f.autopilots.find('hive-fe');
  const waited = f.autopilots.waitedMs(autopilot);
  assert.equal(autopilot.waitingSince, undefined, 'the clock stops when nothing waits');
  assert.ok(waited >= 2 * 60 * 60_000 && waited < 2 * 60 * 60_000 + 10 * 60_000, `two overlapping questions waited about two hours, counted once (${waited} ms)`);
  assert.match(f.autopilots.outcome(autopilot), /waiting for you: 2\.0 h/);
});
