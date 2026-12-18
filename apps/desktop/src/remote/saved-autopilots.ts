import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Autopilots as the Jarvis hosts last saved them, read from their state files without opening, locking or changing them.
 * The bridge shows this when no live host answers (none holds Telegram, or the one that does is an older build), so the
 * status does not depend on one window. It is a snapshot: a saved "running" Autopilot may belong to a host that is closed.
 */
export interface SavedAutopilot {
  name: string; state: string; repository: string; endpoint: string; done: number; items: number; updatedAt: number; host: string;
  decisions: { id: string; text: string; options: string[] }[];
}

const MAX_FILE = 16 * 1024 * 1024;
const VSCODE_IDS = ['saycraft-local.saycraft-vscode'];
const VSCODE_FOLDERS = ['Code', 'Code - Insiders', 'VSCodium'];

/** Where each host keeps the state that holds its Autopilots: VS Code per folder, the desktop app and the executor. */
export function savedAutopilotFiles(home: string, config = process.env.XDG_CONFIG_HOME || join(home, '.config')): { path: string; host: string }[] {
  const files: { path: string; host: string }[] = [];
  for (const folder of VSCODE_FOLDERS) for (const id of VSCODE_IDS) {
    const storage = join(config, folder, 'User', 'globalStorage', id);
    let names: string[] = [];
    try { names = readdirSync(storage); } catch { continue; }
    for (const name of names) if (/^telegram-[0-9a-f]+\.json$/.test(name)) files.push({ path: join(storage, name), host: folder === 'Code' ? 'VS Code' : folder });
  }
  files.push({ path: join(config, 'Jarvis', 'state.json'), host: 'Jarvis desktop' }, { path: join(home, '.local', 'share', 'jarvis-executor', 'state.json'), host: 'executor' });
  return files;
}

const text = (value: unknown) => typeof value === 'string' ? value : '';
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : isObject(value) ? Object.values(value) : [];

/** Every saved Autopilot, newest copy first when hosts hold the same one; unreadable or foreign files are skipped. */
export function readSavedAutopilots(files: { path: string; host: string }[]): SavedAutopilot[] {
  const byId = new Map<string, SavedAutopilot>();
  for (const file of files) {
    let data: unknown;
    try { if (statSync(file.path).size > MAX_FILE) continue; data = JSON.parse(readFileSync(file.path, 'utf8')); } catch { continue; }
    if (!isObject(data) || !isObject(data.global)) continue;
    for (const record of list(data.global.autopilots)) {
      if (!isObject(record) || !text(record.name)) continue;
      const items = list(record.items).filter(isObject).filter(item => item.kind !== 'gate');
      const saved: SavedAutopilot = {
        name: text(record.name), state: text(record.state) || 'unknown', repository: text(record.repositoryPath) || text(record.repository), endpoint: text(record.endpoint),
        done: items.filter(item => item.state === 'done').length, items: items.length, updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0, host: file.host,
        decisions: list(record.decisions).filter(isObject).map(decision => ({ id: text(decision.id), text: text(decision.text), options: list(decision.options).filter(isObject).map(option => text(option.label)).filter(Boolean) })).filter(decision => decision.id),
      };
      const key = text(record.id) || `${saved.host}:${saved.name}`;
      const known = byId.get(key);
      if (!known || known.updatedAt < saved.updatedAt) byId.set(key, saved);
    }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

const flat = (value: string, max = 240) => { const line = value.replace(/\s+/g, ' ').trim(); return line.length <= max ? line : `${line.slice(0, max - 1)}…`; };
const day = (at: number) => at ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : 'unknown';

/** The snapshot as the bridge prints it, for all saved Autopilots or one by name. */
export function describeSavedAutopilots(saved: SavedAutopilot[], name: string | undefined): string {
  const note = 'Saved on this machine (read from disk, not live; a saved "running" one may belong to a closed host). Answer decisions in the host that runs it.';
  if (name) {
    const autopilot = saved.find(item => item.name === name);
    if (!autopilot) return `No saved Autopilot named ${name}.${saved.length ? ` Saved: ${saved.map(item => item.name).join(', ')}.` : ''}`;
    return [`Autopilot ${autopilot.name}: ${note}`, `State: ${autopilot.state} (saved by ${autopilot.host}, ${day(autopilot.updatedAt)} UTC); repository ${autopilot.repository || 'unknown'}.`,
      `Endpoint: ${flat(autopilot.endpoint) || 'none'}`, `Progress: ${autopilot.done} of ${autopilot.items} done.`,
      ...(autopilot.decisions.length ? [`Waiting for an answer (${autopilot.decisions.length}):`, ...autopilot.decisions.map((decision, index) => `${index + 1}. ${flat(decision.text)} Options: ${decision.options.join(' | ') || 'none'}; id ${decision.id}.`)] : ['Nothing was waiting for an answer.'])].join('\n');
  }
  if (!saved.length) return 'No Autopilot is saved on this machine.';
  // The blank line ends the Markdown list; without it Yonder renders the hint inside the last bullet.
  return [note, ...saved.map(item => `- ${item.name}: ${item.state}, ${item.done} of ${item.items} done${item.decisions.length ? `, ${item.decisions.length} waiting for an answer` : ''} (${item.host}, ${day(item.updatedAt)} UTC).`),
    '', '/autopilot <name> shows one.'].join('\n');
}
