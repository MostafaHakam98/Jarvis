import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { OpenAITranscriber } from '@jarvis/audio/transcribe';

// Opt-in corpus runner. No recordings or transcripts are written to disk by this command.
// Only the named audio files are uploaded. The key comes from the invoking shell, not a file.
interface AudioCase { id: string; file: string; reference: string; identifiers: string[]; }
const path = process.argv[2];
if (!path || !(process.env.JARVIS_EVAL_SPEECH_KEY ?? process.env.SAYCRAFT_EVAL_SPEECH_KEY)) throw new Error('Usage: JARVIS_EVAL_SPEECH_KEY=<key> npm run eval:audio -- /path/to/manifest.json. This explicitly uploads its named recordings to OpenAI.');
const cases = JSON.parse(await readFile(resolve(path), 'utf8')) as AudioCase[];
const normalize = (text: string) => text.toLocaleLowerCase().replace(/[\p{P}\p{S}]/gu, ' ').split(/\s+/u).filter(Boolean);
function editDistance(a: string[], b: string[]): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}
let words = 0; let errors = 0; let identifiers = 0; let preserved = 0;
const provider = new OpenAITranscriber(async () => (process.env.JARVIS_EVAL_SPEECH_KEY ?? process.env.SAYCRAFT_EVAL_SPEECH_KEY), (process.env.JARVIS_EVAL_TRANSCRIPTION_MODEL ?? process.env.SAYCRAFT_EVAL_TRANSCRIPTION_MODEL) ?? 'gpt-transcribe');
for (const item of cases) {
  const file = resolve(item.file); const extension = extname(file);
  const mime = extension === '.mp4' || extension === '.m4a' ? 'audio/mp4' : extension === '.wav' ? 'audio/wav' : 'audio/webm';
  const audio = await readFile(file);
  if (audio.length > 12_000_000) throw new Error('Evaluation recording exceeds 12 MB');
  const transcript = { text: await provider.transcribe(audio, mime, AbortSignal.timeout(120_000)) };
  const reference = normalize(item.reference); const distance = editDistance(reference, normalize(transcript.text));
  words += reference.length; errors += distance;
  const exact = item.identifiers.filter(identifier => transcript.text.includes(identifier)).length;
  identifiers += item.identifiers.length; preserved += exact;
  console.log(JSON.stringify({ id: item.id, wordErrors: distance, referenceWords: reference.length, exactIdentifiers: exact, identifierCount: item.identifiers.length }));
}
console.log(JSON.stringify({ cases: cases.length, wordErrorRate: words ? errors / words : null, identifierAccuracy: identifiers ? preserved / identifiers : null }));
