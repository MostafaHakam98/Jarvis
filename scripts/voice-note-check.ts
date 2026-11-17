// Item 2.1 of docs/remote-control-plan.md: does the local speech worker transcribe a Telegram voice note (OGG
// container, Opus audio) as it arrives, without converting it first? Runs the real faster-whisper worker on this
// computer; nothing is uploaded. Opt-in, because it needs the speech environment and model already downloaded:
//   npm run test:voice-note                        the bundled fixture (OGG/Opus, 48 kHz mono, as Telegram records)
//   npm run test:voice-note -- note.ogg "expected words"   a real voice note saved from Telegram
// JARVIS_SPEECH_STORAGE picks the folder with speech-env and speech-models (default: the VS Code extension's, which
// the desktop app reuses when present). JARVIS_SPEECH_MODEL picks the model (default: small).
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { LocalSpeech } from '../apps/vscode/src/local-speech.js';

const file = resolve(process.argv[2] ?? 'apps/desktop/src/remote/fixtures/voice-note-en.ogg');
const expected = (process.argv[2] ? process.argv[3] : 'run the tests and fix what fails') ?? '';
const storage = process.env.JARVIS_SPEECH_STORAGE ?? join(homedir(), '.config/Code/User/globalStorage/saycraft-local.saycraft-vscode');
const model = process.env.JARVIS_SPEECH_MODEL ?? 'small';
const speech = new LocalSpeech(storage, resolve('apps/vscode/resources/speech-worker.py'), () => model);
if (!await speech.installed()) {
  console.log(`Voice note check skipped: no speech environment with the "${model}" model in ${storage}. Use local voice once, or set JARVIS_SPEECH_STORAGE.`);
  process.exit(1);
}
const audio = await readFile(file);
const started = Date.now();
try {
  const result = await speech.transcribe(audio, '', AbortSignal.timeout(300_000));
  const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const heard = new Set(words(result.text));
  const missing = words(expected).filter(word => !heard.has(word));
  console.log(JSON.stringify({ file, bytes: audio.length, model, language: result.language, text: result.text, ms: Date.now() - started }));
  if (!result.text || missing.length) { console.log(`Voice note check failed: missing ${missing.length ? missing.join(', ') : 'any text'}.`); process.exitCode = 1; }
  else console.log('Voice note check passed: the worker transcribed the OGG/Opus note directly.');
} finally { speech.dispose(); }
