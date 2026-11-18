// Preserve npm's raw findings. Permit only this tested, time-limited build-tool mitigation.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { packagingGlobMitigation } from './patch-packaging-globs.mjs';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const audit = args => {
  const r = spawnSync(npm, ['audit', '--json', ...args], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.error) throw r.error;
  const report = JSON.parse(r.stdout);
  if (report.error || !report.metadata || !report.vulnerabilities) throw new Error('npm audit did not return a complete report.');
  return report;
};
const report = audit([]), runtime = audit(['--omit=dev']);
mkdirSync('.tmp', { recursive: true });
writeFileSync('.tmp/dependency-audit.json', JSON.stringify(report, null, 2));
writeFileSync('.tmp/dependency-audit-runtime.json', JSON.stringify(runtime, null, 2));
if (runtime.metadata.vulnerabilities.total) throw new Error('Runtime dependency advisories must be resolved.');
if (!report.metadata.vulnerabilities.total) { console.log('Dependency audit passed: no reported advisories.'); process.exit(0); }
packagingGlobMitigation();
if (Date.now() >= Date.parse('2026-12-18T00:00:00Z')) throw new Error('Build-tool mitigation expired: recheck the upstream advisory and patch.');
const expected = new Set(['picomatch','fdir','tinyglobby','@vscode/vsce','node-gyp','@electron/rebuild','app-builder-lib','dmg-builder','electron-builder','electron-builder-squirrel-windows']);
let advisory = false;
for (const [name, entry] of Object.entries(report.vulnerabilities)) {
  if (!expected.has(name) || entry.severity !== 'high') throw new Error(`Unreviewed dependency advisory: ${name}`);
  for (const via of entry.via) {
    if (typeof via === 'string') { if (!expected.has(via)) throw new Error(`Unreviewed dependency path: ${via}`); }
    else if (via.url === 'https://github.com/advisories/GHSA-fc5q-39xc-vjpf' && via.range === '<=4.0.7' && via.severity === 'high') advisory = true;
    else throw new Error(`Unreviewed dependency advisory in ${name}`);
  }
}
if (!advisory) throw new Error('Expected build-tool advisory was not present; review the exception.');
console.log(`Runtime audit clean. ${report.metadata.vulnerabilities.total} build-tool entries remain reported for GHSA-fc5q-39xc-vjpf; local source mitigation verified, expires 2026-12-18. This is NOT a clean whole-tree scan.`);
