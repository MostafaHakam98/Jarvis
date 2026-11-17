// Opt-in local check: render a short reply and encode it as OGG/Opus, without contacting Telegram.
// Needs the existing voice and speech environments; saves a playable sample in .tmp/voice-reply-check.ogg.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeVoice, RemoteReplies } from '../apps/desktop/src/remote/replies.js';
import { pythonIn } from '../apps/vscode/src/python-env.js';
import { NaturalVoice, Speaker } from '../apps/vscode/src/speaker.js';
import { SystemSpeech } from '../apps/vscode/src/system-speech.js';

const storage = process.env.JARVIS_SPEECH_STORAGE ?? join(homedir(), '.config/Code/User/globalStorage/saycraft-local.saycraft-vscode');
if (!['speech-env', 'voice-env'].every(name => existsSync(pythonIn(join(storage, name))))) {
  console.error('Voice reply check needs the installed local speech and voice environments. Use local voice first, or set JARVIS_SPEECH_STORAGE.');
  process.exit(1);
}
const resource = (name: string) => resolve('apps/vscode/resources', name);
const replies = new RemoteReplies(new Speaker(NaturalVoice.acquire(storage, resource('voice-worker.py')), new SystemSpeech(resource('speak.py')), () => 'light', true),
  (wav, signal) => encodeVoice(wav, storage, resource('encode-voice.py'), signal), () => '');
try {
  const audio = await replies.render(process.argv[2] ?? 'All tests passed. The full result is in the conversation.', AbortSignal.timeout(120_000));
  if (Buffer.from(audio.subarray(0, 4)).toString() !== 'OggS' || !Buffer.from(audio).includes(Buffer.from('OpusHead'))) throw new Error('Expected an OGG/Opus voice note.');
  await mkdir('.tmp', { recursive: true });
  const file = resolve('.tmp/voice-reply-check.ogg');
  await writeFile(file, audio);
  console.log(`Voice reply check passed: ${audio.length} bytes of OGG/Opus, saved to ${file}`);
} finally { replies.dispose(); }
