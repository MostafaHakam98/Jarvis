/**
 * Drag and drop into the Jarvis view, shared by the workspace page and every chat pane.
 *
 * VS Code delivers drops into webviews in two ways:
 * - From the OS file manager: a `Files` drag. VS Code's webview shell turns the whole webview's pointer events off
 *   (so the workbench can take the drop) on the first `dragenter` that no page handler has called preventDefault()
 *   on. Every document of the view therefore accepts supported drags on `dragenter` as well as `dragover`.
 * - From the workbench (Explorer, editor tabs): only while Shift is held, VS Code lets the drag reach a webview. Such a
 *   drag carries no file contents, only URIs, as `resourceurls`, `codeeditors`, `application/vnd.code.uri-list` and
 *   `text/uri-list`. The host reads those, so remote workspaces, folders and unsaved editors work.
 */
import { formatFolderBundle } from './context-format.js';

/** Data transfer types that hold editor URIs. Chromium reports types in lower case. */
const EDITOR_TYPES = ['resourceurls', 'codeeditors', 'application/vnd.code.uri-list', 'codefiles'];
const URI_LIST = 'text/uri-list';

const lower = (types: readonly string[]) => types.map(type => type.toLowerCase());
/** True for drags Jarvis attaches: files from the OS, or files, folders and tabs from VS Code. Plain text is left to the textarea. */
export function acceptsDrop(types: readonly string[]): boolean {
  const list = lower(types);
  return list.includes('files') || list.includes(URI_LIST) || EDITOR_TYPES.some(type => list.includes(type));
}
/** True when the drag started in the VS Code workbench rather than the OS. */
export const fromEditor = (types: readonly string[]) => EDITOR_TYPES.some(type => lower(types).includes(type));

type Components = { scheme?: unknown; authority?: unknown; path?: unknown; query?: unknown; fragment?: unknown; external?: unknown };
/** A URI serialized by VS Code: a string, or URI components (codeeditors uses VS Code's marshalled form). */
function uriText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const uri = value as Components;
  if (typeof uri.external === 'string') return uri.external;
  if (typeof uri.scheme !== 'string' || typeof uri.path !== 'string') return undefined;
  const authority = typeof uri.authority === 'string' ? uri.authority : '';
  // As VS Code's URI.toString(): "//" only with an authority or for file URIs (untitled:Untitled-1).
  const prefix = authority || uri.scheme === 'file' ? `${uri.scheme}://${authority}` : `${uri.scheme}:`;
  return `${prefix}${encodeURI(uri.path)}${typeof uri.query === 'string' && uri.query ? `?${uri.query}` : ''}${typeof uri.fragment === 'string' && uri.fragment ? `#${uri.fragment}` : ''}`;
}
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * Every URI a drop carries, in order and without duplicates. read(type) returns the data for a type, or '' when absent.
 * VS Code's own types come first: they include untitled editors, which text/uri-list leaves out.
 */
export function dropUris(read: (type: string) => string): string[] {
  const found: string[] = [];
  const add = (value: unknown) => { const uri = uriText(value)?.trim(); if (uri && !found.includes(uri)) found.push(uri); };
  const resources = parseJson(read('resourceurls'));
  if (Array.isArray(resources)) resources.forEach(add);
  const editors = parseJson(read('codeeditors'));
  if (Array.isArray(editors)) for (const editor of editors) add(editor && typeof editor === 'object' ? (editor as { resource?: unknown }).resource : undefined);
  for (const type of ['application/vnd.code.uri-list', URI_LIST]) {
    for (const line of read(type).split(/\r?\n/)) if (line.trim() && !line.startsWith('#')) add(line);
  }
  const files = parseJson(read('codefiles'));
  if (Array.isArray(files)) for (const path of files) if (typeof path === 'string' && path.startsWith('/')) add(`file://${encodeURI(path)}`);
  return found;
}

/** What a drop holds, read synchronously: DataTransfer contents are only available during the drop event. */
export interface DropPayload {
  /** Files with contents (OS drops). entry: set for folders, which have no readable contents. */
  files: { file?: File; entry?: FileSystemEntry; name: string }[];
  uris: string[];
  /** The drag started in VS Code: attach by URI, so the host labels workspace paths and reads unsaved editors. */
  editor: boolean;
}
export function readDrop(transfer: DataTransfer): DropPayload {
  const types = [...transfer.types];
  const uris = dropUris(type => types.some(item => item.toLowerCase() === type) ? transfer.getData(type) : '');
  const files: DropPayload['files'] = [];
  const items = [...transfer.items].filter(item => item.kind === 'file');
  if (items.length) {
    for (const item of items) {
      const entry = item.webkitGetAsEntry?.() ?? undefined;
      const file = item.getAsFile() ?? undefined;
      if (entry?.isDirectory) files.push({ entry, name: entry.name });
      else if (file) files.push({ file, name: file.name });
    }
  } else for (const file of transfer.files) files.push({ file, name: file.name });
  return { files, uris, editor: fromEditor(types) };
}

/** Folders that are never worth inlining. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', '.next', 'target', '.tmp', '.cache']);
/** Larger files would never fit the bundle's budget. */
const TEXT_LIMIT = 24_000;
export interface BundleLimits { maxEntries: number; maxDepth: number }

const readEntries = (reader: FileSystemDirectoryReader) => new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
const entryFile = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

/**
 * Reads a folder dropped from the OS into one text attachment: small UTF-8 files are inlined, in path order, until the
 * size budget is spent; everything else is listed by name. Hidden and dependency folders are skipped.
 */
export async function bundleFolder(root: FileSystemEntry, limits: BundleLimits = { maxEntries: 400, maxDepth: 6 }): Promise<{ name: string; text: string; included: number }> {
  const files: { path: string; text: string }[] = [];
  const omitted: string[] = [];
  let seen = 0;
  const walk = async (entry: FileSystemEntry, path: string, depth: number): Promise<void> => {
    if (seen >= limits.maxEntries) return;
    if (entry.isDirectory) {
      if (depth > limits.maxDepth || (depth > 0 && (entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)))) { omitted.push(`${path}/`); return; }
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const children: FileSystemEntry[] = [];
      // readEntries returns at most 100 entries per call.
      for (let batch = await readEntries(reader); batch.length && children.length < limits.maxEntries; batch = await readEntries(reader)) children.push(...batch);
      children.sort((a, b) => Number(b.isFile) - Number(a.isFile) || a.name.localeCompare(b.name));
      for (const child of children) await walk(child, path ? `${path}/${child.name}` : child.name, depth + 1);
      return;
    }
    seen++;
    if (entry.name.startsWith('.') && depth > 0) { omitted.push(path); return; }
    try {
      const file = await entryFile(entry as FileSystemFileEntry);
      if (file.size > TEXT_LIMIT) { omitted.push(path); return; }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.includes(0)) { omitted.push(path); return; }
      files.push({ path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
    } catch { omitted.push(path); }
  };
  await walk(root, '', 0);
  if (seen >= limits.maxEntries) omitted.push(`… stopped after ${limits.maxEntries} files`);
  // Measured in UTF-8 bytes: the host accepts text attachments up to 32 KB.
  const encoder = new TextEncoder();
  return { name: `${root.name}/`, ...formatFolderBundle(root.name, files, omitted, undefined, text => encoder.encode(text).length) };
}
