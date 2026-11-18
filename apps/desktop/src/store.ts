import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, copyFileSync, chmodSync, constants } from 'node:fs';
import { dirname } from 'node:path';
import type { Memento } from '../../vscode/src/platform.js';

/** A small JSON file that is read once and written whole on every change (atomically, via a temporary file). */
export class JsonFile<T extends object> {
  readonly data: T;
  readonly recovery: string | undefined;
  constructor(private readonly path: string, fallback: T, report: (message: string) => void = message => console.warn(message)) {
    let raw: string;
    try { raw = readFileSync(path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { this.data = structuredClone(fallback); return; }
      throw new Error(`Could not read Jarvis state at ${path}. The original file was left unchanged.`, { cause: error });
    }
    try {
      const loaded = JSON.parse(raw);
      const object = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
      if (!object(loaded) || Object.entries(fallback).some(([key, value]) => object(value) && key in loaded && !object(loaded[key]))) throw new Error('Invalid state shape');
      this.data = { ...structuredClone(fallback), ...loaded };
    } catch {
      const backup = `${path}.corrupt-${Date.now()}-${randomUUID()}.bak`;
      try { copyFileSync(path, backup, constants.COPYFILE_EXCL); chmodSync(backup, 0o600); }
      catch (error) { throw new Error(`Could not preserve damaged Jarvis state at ${path}; it was left unchanged.`, { cause: error }); }
      this.data = structuredClone(fallback);
      this.recovery = `Jarvis recovered damaged state using defaults. The original was preserved at ${backup}.`;
      report(this.recovery);
    }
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
