import { ActionFailure } from '@jarvis/audio/errors';
import type { ImageInput } from './agents/types.js';
import type { Attachment } from './chat.js';
import { fileReference } from './context-format.js';

/** A picker can return readable files alongside individual read failures. */
export type PickedFile = { name: string; bytes: Uint8Array } | { name: string; error: string };
export interface FileSource { name: string; size(): Promise<number>; read(): Promise<Uint8Array> }

/** Keep the existing pre-read size check, but never abandon later selections on one read failure. */
export async function readSelectedFiles(sources: FileSource[], maxBytes: number, sizeMessage: string): Promise<PickedFile[]> {
  const files: PickedFile[] = [];
  for (const source of sources) {
    try {
      if (await source.size() > maxBytes) throw new ActionFailure(sizeMessage);
      files.push({ name: source.name, bytes: await source.read() });
    } catch (error) { files.push({ name: source.name, error: error instanceof Error ? error.message : String(error) }); }
  }
  return files;
}

/** Only orchestration: every readable file still uses fileAttachment and the chat's count check. */
export function attachPickedFiles(files: PickedFile[], attach: (attachment: Attachment) => void): string[] {
  const errors: string[] = [];
  for (const file of files) {
    try {
      if ('error' in file) throw new ActionFailure(file.error);
      attach(fileAttachment(file.name, file.bytes));
    } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return errors;
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export function imageInput(base64: string, mimeType: string): ImageInput {
  if (base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new ActionFailure('Images must be 5 MB or smaller.');
  if (!base64 || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new ActionFailure('This image could not be read.');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new ActionFailure('Images must be 5 MB or smaller.');
  if (bytes.toString('base64') !== base64) throw new ActionFailure('This image could not be read.');
  const detected = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
    : /^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii')) ? 'image/gif'
    : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp' : undefined;
  if (!detected || detected !== mimeType) throw new ActionFailure('Use a PNG, JPEG, WebP or GIF image.');
  return { mimeType: detected, base64 };
}
export const imageUrl = (image: ImageInput) => `data:${image.mimeType};base64,${image.base64}`;


export const MAX_TEXT_BYTES = 32_000;
/** Picked and dropped files use identical validation and prompt formatting. */
export function fileAttachment(name: string, bytes: Uint8Array): import('./chat.js').Attachment {
  if (!name.trim() || name.length > 200 || /[\r\n\0]/.test(name)) throw new ActionFailure('Use a file name of 1 to 200 characters.');
  if (bytes.length > MAX_IMAGE_BYTES) throw new ActionFailure('Attachments must be 5 MB or smaller.');
  const data = Buffer.from(bytes);
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' } as Record<string, string>)[extension];
  const id = crypto.randomUUID().slice(0, 8);
  if (mime) return { id, label: name, content: '', image: imageInput(data.toString('base64'), mime) };
  if (data.length > MAX_TEXT_BYTES || data.includes(0)) throw new ActionFailure('Choose a text file smaller than 32 KB, or a supported image.');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
  catch { throw new ActionFailure('Text attachments must use UTF-8 encoding.'); }
  return { id, label: name, content: `Attached file ${name}:\n${text}` };
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
export const isImageName = (name: string) => IMAGE_EXTENSIONS.has(name.split('.').at(-1)?.toLowerCase() ?? '');
/**
 * Whether a workspace file of this size is read at all: images up to the image limit, text up to the text limit.
 * Anything else becomes a reference without reading the file.
 */
export const readsContents = (name: string, size: number) => size <= (isImageName(name) ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES);

/**
 * A file from the editor or Explorer. Contents when they pass the same validation as picked and dropped files;
 * otherwise (too large, binary, not UTF-8) a reference the agent can open itself, since it works in the same folder.
 * note: why the contents were left out, for the user.
 */
export function workspaceFileAttachment(label: string, size: number, bytes?: Uint8Array): { attachment: Attachment; note?: string } {
  const reference = (reason: string) => ({ attachment: { id: crypto.randomUUID().slice(0, 8), label, content: fileReference(label, size, reason) },
    note: `${label}: ${reason}, so Jarvis attached its path for the agent to open.` });
  if (isImageName(label)) {
    if (!bytes) return reference('image larger than 5 MB');
    return { attachment: fileAttachment(label, bytes) };
  }
  if (!bytes) return reference('larger than 32 KB');
  try { return { attachment: fileAttachment(label, bytes) }; }
  catch (error) {
    if (error instanceof ActionFailure && /file name/.test(error.message)) throw error;
    return reference(/UTF-8/.test(error instanceof Error ? error.message : '') ? 'not UTF-8 text' : 'binary or larger than 32 KB');
  }
}

export function attachmentBytes(base64: string): Uint8Array {
  if (base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new ActionFailure('This file could not be read.');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== base64) throw new ActionFailure('This file could not be read, or exceeds 5 MB.');
  return bytes;
}
