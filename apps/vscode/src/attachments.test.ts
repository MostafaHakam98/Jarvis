import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageInput, MAX_IMAGE_BYTES } from './attachments.js';
import { ClientMessageSchema } from './protocol.js';

test('image messages validate encoding, media signatures and size before reaching an agent', () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(imageInput(png.toString('base64'), 'image/png').mimeType, 'image/png');
  assert.throws(() => imageInput(png.toString('base64'), 'image/jpeg'), /PNG/);
  assert.throws(() => imageInput('not base64!', 'image/png'), /could not be read/);
  assert.throws(() => imageInput(Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64'), 'image/png'), /5 MB/);
  assert.equal(ClientMessageSchema.safeParse({ type: 'image', base64: 'x', mimeType: 'image/png' }).success, false);
});

test('picked and dropped text files use the same validator and prompt content', async () => {
  const { fileAttachment, attachmentBytes } = await import('./attachments.js');
  const bytes = Buffer.from('const total = 42;\n// مرحباً');
  const picked = fileAttachment('sample.ts', bytes);
  const dropped = fileAttachment('sample.ts', attachmentBytes(bytes.toString('base64')));
  assert.equal(picked.content, dropped.content);
  assert.equal(dropped.label, 'sample.ts');
  assert.match(dropped.content, /Attached file sample.ts:\nconst total = 42/);
  assert.equal(ClientMessageSchema.safeParse({ type: 'file', name: 'sample.ts', base64: bytes.toString('base64') }).success, true);
  assert.throws(() => fileAttachment('binary.bin', Buffer.from([0, 1, 2])), /text file/);
  assert.throws(() => fileAttachment('large.txt', Buffer.alloc(32_001, 65)), /32 KB/);
  assert.throws(() => fileAttachment('bad.txt', Buffer.from([255])), /UTF-8/);
  assert.throws(() => fileAttachment('a\nb.txt', bytes), /file name/);
  assert.throws(() => attachmentBytes('malformed'), /could not be read/);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(fileAttachment('picture.png', attachmentBytes(png.toString('base64'))).image, imageInput(png.toString('base64'), 'image/png'));
  assert.equal(fileAttachment('empty.txt', attachmentBytes('')).content, 'Attached file empty.txt:\n');
});

test('a mixed selection validates each file and keeps valid files before and after failures', async () => {
  const { attachPickedFiles } = await import('./attachments.js');
  const attached: import('./chat.js').Attachment[] = [];
  const errors = attachPickedFiles([
    { name: 'first.ts', bytes: Buffer.from('const first = 1;') },
    { name: 'binary.bin', bytes: Buffer.from([0, 1, 2]) },
    { name: 'image.png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) },
    { name: 'broken.png', bytes: Buffer.from('not an image') },
    { name: 'unreadable.txt', error: 'Access denied' },
    { name: 'last.md', bytes: Buffer.from('# Last file') },
  ], attachment => attached.push(attachment));
  assert.deepEqual(attached.map(item => item.label), ['first.ts', 'image.png', 'last.md']);
  assert.equal(attached[1]?.image?.mimeType, 'image/png');
  assert.match(errors[0]!, /^binary.bin: .*text file/);
  assert.match(errors[1]!, /^broken.png: .*PNG/);
  assert.match(errors[2]!, /^unreadable.txt: Access denied/);
});

test('picker reads retain good files after oversize, stat and read failures without reading oversize content', async () => {
  const { readSelectedFiles } = await import('./attachments.js');
  const read: string[] = [];
  const source = (name: string, size: number) => ({ name, size: async () => size, read: async () => { read.push(name); return Buffer.from(name); } });
  const files = await readSelectedFiles([
    source('first.txt', 5), source('oversize.png', MAX_IMAGE_BYTES + 1),
    { name: 'missing.txt', size: async () => { throw new Error('Not found'); }, read: async () => Buffer.from('') },
    { name: 'locked.txt', size: async () => 1, read: async () => { throw new Error('Permission denied'); } },
    source('last.txt', 4),
  ], MAX_IMAGE_BYTES, 'Attachments must be 5 MB or smaller.');
  assert.deepEqual(read, ['first.txt', 'last.txt']);
  assert.deepEqual(files.map(file => file.name), ['first.txt', 'oversize.png', 'missing.txt', 'locked.txt', 'last.txt']);
  assert.equal('error' in files[1]! && files[1].error, 'Attachments must be 5 MB or smaller.');
  assert.equal('error' in files[2]! && files[2].error, 'Not found');
  assert.equal('error' in files[3]! && files[3].error, 'Permission denied');
});
