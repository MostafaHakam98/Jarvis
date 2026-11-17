import { execFile } from 'node:child_process';
import { locate } from './agents/locate.js';

export class SystemSpeech {
  private abort: AbortController | undefined;
  constructor(private readonly helper: string) {}
  async speak(text: string, language: string): Promise<string> {
    this.stop();
    const abort = new AbortController(); this.abort = abort;
    try {
      const python = await locate(process.platform === 'win32' ? 'python.exe' : 'python3', 'Install Python for system speech output.');
      return await new Promise<string>((resolve, reject) => {
        const child = execFile(python, [this.helper], { signal: abort.signal, timeout: 30_000, maxBuffer: 8_000_000, encoding: 'buffer' }, (error, stdout, stderr) => {
          if (error) reject(new Error(abort.signal.aborted ? 'Speech stopped.' : `System speech unavailable. ${stderr.toString().trim().split('\n').at(-1) ?? ''}`));
          else resolve(stdout.toString('base64'));
        });
        child.stdin?.on('error', () => {});
        child.stdin?.end(JSON.stringify({ text, language }));
      });
    } finally { if (this.abort === abort) this.abort = undefined; }
  }
  stop() { this.abort?.abort(); this.abort = undefined; }
}
