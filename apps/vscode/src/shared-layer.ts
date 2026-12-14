import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ActionFailure } from '@jarvis/audio/errors';
import { AGENT_IDS, AGENT_NAMES, type AgentCatalog, type AgentId, type SkillChoice } from './agents/types.js';

/**
 * The Jarvis shared layer: what every agent gets the same way, whichever CLI runs the chat.
 *
 * 1. Skills. Each CLI discovers skills on its own (Claude from ~/.claude/skills, Codex from ~/.codex/skills and
 *    ~/.agents/skills, Antigravity from its own folders), so the three lists drift apart. Jarvis reads the shared skill
 *    folders itself and offers every skill to every agent. A skill the active CLI loads natively runs natively; any other
 *    is expanded by Jarvis into the request (its SKILL.md travels with that one message), so `/name` means the same
 *    thing on all three agents.
 * 2. Instructions. The handoff receipt convention and the note that Jarvis may switch agents go to each agent at system
 *    level (see RunOptions.instructions). An agent whose own instruction file already carries the convention (installed
 *    by skills/project-catchup) does not get it twice.
 */

/** The task handoff receipt every agent ends substantive work with. Kept equal to skills/project-catchup/references/task-handoff.md by a test. */
export const TASK_HANDOFF = `## Task handoff

At the end of each substantive project task, close the final reply with this receipt, written as plain Markdown (never inside a code block). It renders as a compact card in Markdown viewers and in Jarvis, and Catch-up reads it. Keep the title line, the six labels and their order exactly. One short line per field; under 120 words in total. This is a receipt, not a second report. Do not append it to casual answers, progress updates, machine-only output, or replies with a user-required exact format.

Template (replace each \`<...>\`; keep one status from the list):

    ---

    **Handoff · <project name>** · <✅ Completed | 🟡 Partial | ⛔ Blocked | 🔎 Investigation>

    - **Changed:** <what changed or was learned, in one line>
    - **Checks:** <command and result, tagged (observed) if run in this task, otherwise (reported); or not run, with the reason>
    - **State:** <\`branch\` @ \`commit\`; uncommitted or committed; installed or published only if verified>
    - **Open:** <remaining issue or decision and who owns it, or none>
    - **Next:** <one concrete recommended action, or none>
    - **Evidence:** <\`path\`; \`path\`; commit or URL, separated by semicolons; or unknown>

Use \`unknown\` for missing facts. A completed edit does not mean tested, committed, installed, or published. Keep pre-existing work distinct from your changes. For investigations, record the conclusion and proposed next action without claiming implementation. A recommendation is not authorization to execute it. When a decision belongs to the user, name them in **Open** (for example "You choose…"), so Catch-up can surface it. Never put credentials or private message contents in the receipt. Do not create or overwrite a project handoff file automatically; the conversation is the receipt. This instruction does not guarantee a receipt when a task is interrupted or a provider fails. Older \`Task handoff v1\` blocks remain readable.
`;

/** Where each CLI reads its global instructions; the marker or the template shows the handoff is already installed there. */
export function instructionFiles(agent: AgentId, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (agent === 'claude') return [join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'CLAUDE.md')];
  if (agent === 'codex') return [join(env.CODEX_HOME || join(home, '.codex'), 'AGENTS.md')];
  return [join(home, '.gemini', 'GEMINI.md'), join(home, '.gemini', 'AGENTS.md')];
}
const HANDOFF_INSTALLED = /jarvis-task-handoff:start|\*\*Handoff · </;
export function handoffInstalled(agent: AgentId, env: NodeJS.ProcessEnv = process.env, home = homedir()): boolean {
  return instructionFiles(agent, env, home).some(file => { try { return HANDOFF_INSTALLED.test(readFileSync(file, 'utf8')); } catch { return false; } });
}

/**
 * The system-level instructions for one agent. Small and identical across turns, so providers cache it. handoff: false
 * when the agent's own instruction file already has the receipt convention.
 */
export function sharedInstructions(agent: AgentId, handoff: boolean, skills: SkillChoice[] = []): string {
  const others = AGENT_IDS.filter(id => id !== agent).map(id => AGENT_NAMES[id]).join(' and ');
  return [
    `You are ${AGENT_NAMES[agent]}, running inside Jarvis. The user may move this conversation between ${AGENT_NAMES[agent]}, ${others}. A message that starts with "Jarvis handoff" summarizes what happened with another agent: treat it as the conversation so far and check the files for details rather than asking the user to repeat them.`,
    'A request that contains a <skill> block names a skill Jarvis loaded for you: follow that skill\'s instructions for the request.',
    ...(skills.some(skill => skill.shared) ? ['Jarvis also provides these shared skills. When a request matches a description, read its SKILL.md and follow it. Resolve referenced files relative to the skill folder. Load only the relevant skill and references, rather than all skill bodies.\n' + skills.filter(skill => skill.shared && skill.path).map(skill => JSON.stringify({ name: skill.name, description: skill.description, path: skill.path })).join('\n')] : []),
    ...(handoff ? [TASK_HANDOFF.trim()] : []),
  ].join('\n\n');
}

export interface SharedSkill { name: string; description: string; path: string; folder: string }

/** Skill folders shared across CLIs, user level first, then the workspace's. */
export function skillFolders(cwd: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  return [
    join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills'), join(home, '.agents', 'skills'), join(env.CODEX_HOME || join(home, '.codex'), 'skills'),
    join(home, '.gemini', 'skills'), join(home, '.gemini', 'antigravity', 'skills'),
    ...(cwd ? [join(cwd, '.claude', 'skills'), join(cwd, '.agents', 'skills')] : []),
  ];
}
/** The name and description from SKILL.md front matter (single-line, quoted or folded values). */
export function skillFrontMatter(text: string): { name?: string; description?: string } {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!block) return {};
  const lines = block.split(/\r?\n/); const values: Record<string, string> = {};
  for (let index = 0; index < lines.length; index++) {
    const match = /^([a-zA-Z_-]+):\s*(.*)$/.exec(lines[index]!); if (!match) continue;
    let value = match[2]!.trim();
    if (/^[>|][-+]?$/.test(value) || !value) {
      const parts: string[] = [];
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1]!)) parts.push(lines[++index]!.trim());
      value = parts.join(' ');
    }
    values[match[1]!] = value.replace(/^(['"])(.*)\1$/, '$2');
  }
  return { ...(values.name ? { name: values.name } : {}), ...(values.description ? { description: values.description } : {}) };
}
/** Every skill in the shared folders, once per name (the first folder wins, like the CLIs' own precedence). */
export function readSharedSkills(folders: string[]): SharedSkill[] {
  const found = new Map<string, SharedSkill>(); const visited = new Set<string>();
  for (const folder of folders) {
    let real: string;
    try { real = realpathSync(folder); } catch { continue; }
    if (visited.has(real)) continue; visited.add(real);
    let names: string[] = [];
    try { names = readdirSync(folder); } catch { continue; }
    for (const entry of names.sort()) {
      const path = join(folder, entry, 'SKILL.md');
      try { if (!statSync(path).isFile()) continue; } catch { continue; }
      let text = '';
      try { text = readFileSync(path, 'utf8'); } catch { continue; }
      const meta = skillFrontMatter(text); const name = (meta.name || entry).trim();
      if (!/^[\w:.-]{1,80}$/.test(name) || found.has(name)) continue;
      found.set(name, { name, description: meta.description ?? '', path, folder: dirname(path) });
    }
  }
  return [...found.values()];
}

/**
 * Each agent's skill list: its native skills, tagged with every agent that loads them, plus the shared skills its CLI
 * does not load, which Jarvis supplies. Names stay unique per list.
 */
export function mergeSkills(catalogs: Record<AgentId, AgentCatalog>, shared: SharedSkill[]): Record<AgentId, SkillChoice[]> {
  // Native catalogs also discover plugin and system skill folders outside the common roots.
  const union = new Map(shared.map(skill => [skill.name, skill]));
  for (const id of AGENT_IDS) for (const skill of catalogs[id].skills) if (skill.path && !union.has(skill.name)) {
    union.set(skill.name, { name: skill.name, description: skill.description, path: skill.path, folder: dirname(skill.path) });
  }
  const natives = Object.fromEntries(AGENT_IDS.map(id => [id, new Set(catalogs[id].skills.map(skill => skill.name))])) as Record<AgentId, Set<string>>;
  const loadedBy = (name: string) => AGENT_IDS.filter(id => natives[id].has(name));
  return Object.fromEntries(AGENT_IDS.map(id => {
    const own = catalogs[id].skills.map(skill => ({ ...skill, ...(skill.path || !union.get(skill.name)?.path ? {} : { path: union.get(skill.name)!.path }), agents: loadedBy(skill.name) }));
    const supplied = [...union.values()].filter(skill => !natives[id].has(skill.name)).map((skill): SkillChoice => ({
      id: `shared:${skill.path}`, name: skill.name, description: skill.description, path: skill.path, scope: 'Shared by Jarvis', shared: true, agents: loadedBy(skill.name) }));
    return [id, [...own, ...supplied].sort((a, b) => a.name.localeCompare(b.name))];
  })) as Record<AgentId, SkillChoice[]>;
}

const SKILL_LIMIT = 16_000;
/**
 * The request for a skill the active CLI does not load: "/name rest" becomes the skill's instructions plus the request.
 * Only this message carries the skill, so it costs tokens once, when used.
 */
export function expandSharedSkill(request: string, skill: SkillChoice, agent: AgentId): string {
  if (!skill.shared || !skill.path) return request;
  const rest = request.trimStart().replace(/^\/[^\s]+\s*/, '').trim();
  let body = '';
  try { body = readFileSync(skill.path, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim(); }
  catch { throw new ActionFailure(`The shared skill "${skill.name}" could not be read. Refresh Skills and select it again.`); }
  const clipped = body.length > SKILL_LIMIT ? `${body.slice(0, SKILL_LIMIT)}\n… (the rest is in ${skill.path})` : body;
  const folder = dirname(skill.path);
  const helpers = existsSync(folder) && readdirSync(folder).some(entry => entry !== 'SKILL.md') ? ` Files it refers to are in ${folder}.` : '';
  return `Use the "${skill.name}" skill for this request. ${AGENT_NAMES[agent]} does not load it by itself, so Jarvis included it below.${helpers}\n\n<skill name="${skill.name}">\n${clipped}\n</skill>\n\nRequest: ${rest || 'Apply this skill to the current conversation.'}`;
}
