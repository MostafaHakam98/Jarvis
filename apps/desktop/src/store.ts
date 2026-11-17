import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Memento } from '../../vscode/src/platform.js';

/** A small JSON file that is read once and written whole on every change (atomically, via a temporary file). */
export class JsonFile<T extends object> {
  readonly data: T;
  constructor(private readonly path: string, fallback: T) {
    let loaded: T | undefined;
    try { loaded = JSON.parse(readFileSync(path, 'utf8')) as T; } catch { /* First run, or unreadable: start over. */ }
    this.data = loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? { ...fallback, ...loaded } : fallback;
  }
  save(): Promise<void> {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(temporary, this.path);
    return Promise.resolve();
  }
}

/** A Memento over one object inside a JsonFile, like VS Code's globalState and workspaceState. */
export function memento(file: JsonFile<object>, values: () => Record<string, unknown>): Memento {
  return {
    get<T>(key: string, fallback?: T): T | undefined { return key in values() ? values()[key] as T : fallback; },
    update(key: string, value: unknown) {
      if (value === undefined) delete values()[key]; else values()[key] = value;
      return file.save();
    },
  } as Memento;
}
