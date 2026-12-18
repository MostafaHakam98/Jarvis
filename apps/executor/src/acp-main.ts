import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { AGENT_IDS, type AgentId } from '../../vscode/src/agents/types.js';
import { sharedAccounts } from '../../vscode/src/agents/accounts.js';
import { ClaudeAgent } from '../../vscode/src/agents/claude.js';
import { CodexAgent } from '../../vscode/src/agents/codex.js';
import { AntigravityAgent } from '../../vscode/src/agents/antigravity.js';
import { AgentRefiner, type RefineSettings } from '../../vscode/src/refine.js';
import { APP_VERSION } from '../../vscode/src/version.js';
import { answerAutopilotDecision, readAutopilotStatus } from '../../vscode/src/connections/local-owner.js';
import { readSavedAutopilots, savedAutopilotFiles } from '../../desktop/src/remote/saved-autopilots.js';
import { JarvisAcp } from './acp.js';

// stdout carries the protocol; anything the engine logs goes to stderr.
for (const method of ['log', 'info', 'debug', 'warn'] as const) console[method] = (...args: unknown[]) => console.error(...args);

const usage = `Jarvis ${APP_VERSION} as an ACP agent (stdio).
Usage: node acp.cjs [--agent claude|codex|antigravity] [--enhance auto|off] [--enhance-with same|claude|codex|antigravity] [--enhance-model NAME] [--data DIR]
Provider CLIs: JARVIS_CLAUDE_PATH, JARVIS_CODEX_PATH, JARVIS_ANTIGRAVITY_PATH (default: claude, codex, agy on PATH).
Models: JARVIS_CLAUDE_MODEL, JARVIS_CODEX_MODEL, JARVIS_ANTIGRAVITY_MODEL. Threads are kept in DIR/sessions.json (default ~/.local/share/jarvis-acp).
/autopilot shows Autopilot status, and /autopilot decide <id> <option> answers a waiting decision, through the Jarvis host
that holds Telegram on this machine, as the same user. /autopilot notify here sends that host's Autopilot questions to the
thread (DIR/notices.json), checked every 15 seconds while the thread is open.`;

function main() {
  const { values } = parseArgs({ options: { agent: { type: 'string' }, enhance: { type: 'string' }, 'enhance-with': { type: 'string' }, 'enhance-model': { type: 'string' }, data: { type: 'string' }, help: { type: 'boolean' }, version: { type: 'boolean' } }, strict: true, allowPositionals: false });
  if (values.help) { process.stderr.write(`${usage}\n`); return; }
  if (values.version) { process.stderr.write(`${APP_VERSION}\n`); return; }
  const agent = (values.agent ?? 'claude') as AgentId;
  if (!AGENT_IDS.includes(agent)) throw new Error('--agent must be claude, codex or antigravity.');
  const enhanceWith = (values['enhance-with'] ?? 'claude') as RefineSettings['agent'];
  if (enhanceWith !== 'same' && !AGENT_IDS.includes(enhanceWith)) throw new Error('--enhance-with must be same, claude, codex or antigravity.');
  const enhance = (values.enhance ?? 'auto') !== 'off';
  const env = process.env;
  const accounts = sharedAccounts();
  const data = resolve(values.data ?? join(homedir(), '.local/share/jarvis-acp'));
  const server = new JarvisAcp({
    input: process.stdin, output: process.stdout, defaultAgent: agent, enhance,
    store: join(data, 'sessions.json'), notices: join(data, 'notices.json'), noticeIntervalMs: 15_000,
    agents: cwd => ({
      claude: new ClaudeAgent(() => env.JARVIS_CLAUDE_PATH || 'claude', () => env.JARVIS_CLAUDE_MODEL || '', undefined, () => accounts.env('claude')),
      codex: new CodexAgent(() => env.JARVIS_CODEX_PATH || 'codex', () => env.JARVIS_CODEX_MODEL || '', undefined, cwd, () => accounts.env('codex')),
      antigravity: new AntigravityAgent(() => env.JARVIS_ANTIGRAVITY_PATH || 'agy', () => env.JARVIS_ANTIGRAVITY_MODEL || ''),
    }),
    // Over the local socket of the host that holds Telegram on this machine (the one that runs Autopilots).
    autopilots: () => readAutopilotStatus(),
    decide: (id, option) => answerAutopilotDecision(id, option),
    savedAutopilots: () => readSavedAutopilots(savedAutopilotFiles(homedir())),
    refiner: agents => new AgentRefiner(agents, () => ({ mode: 'auto', agent: enhanceWith, model: values['enhance-model'] ?? '' })),
    log: text => process.stderr.write(`${text}\n`),
  });
  const stop = () => { server.dispose(); process.exit(0); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  void server.done.then(() => process.exit(0));
}

try { main(); } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
