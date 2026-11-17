import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const credential = /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b|\b\d{8,}:[A-Za-z0-9_-]{30,}\b/;
export const secretFinding = (name, content) => /(?:^|\/)\.env(?:\.|$)/.test(name) && !name.endsWith('.example') ? 'Environment file' : credential.test(content) ? 'Credential pattern' : undefined;
if (process.argv.includes('--self-test')) {
  assert.ok(secretFinding('.env', 'KEY=value')); assert.ok(!secretFinding('.env.example','KEY='));
  assert.ok(!secretFinding('worker.py', 'print(json.dumps({"ready": True}), flush=True)'));
  assert.ok(!secretFinding('voice.ts', 'process.env.OPENAI_API_KEY'));
  assert.ok(secretFinding('bad.ts', ['sk-', 'x'.repeat(30)].join('')));
  assert.ok(secretFinding('bad.pem', ['-----BEGIN ', 'PRIVATE KEY-----'].join('')));
  assert.ok(secretFinding('bad.ts', ['123456789:', 'x'.repeat(35)].join('')));
  console.log('Source guard self-tests passed.');
} else {
  const git = args => { const r = spawnSync('safe-git', args, { encoding: 'utf8', maxBuffer: 50_000_000 }); if (r.status !== 0) throw new Error(r.stderr || 'Could not inspect staged files'); return r.stdout; };
  const names = git(['diff','--cached','--name-only','--diff-filter=ACM','-z']).split('\0').filter(Boolean);
  for (const name of names) { const finding = secretFinding(name, git(['show',`:${name}`])); if (finding) { console.error(`${finding} in staged file: ${name}. Remove it before committing.`); process.exitCode = 1; } }
}
