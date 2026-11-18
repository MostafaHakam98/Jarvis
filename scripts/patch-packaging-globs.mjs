// Temporary, fail-closed build-tool mitigation for GHSA-fc5q-39xc-vjpf.
// No patched upstream release exists as of 2026-11-18. Never shipped with Jarvis.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const file = fileURLToPath(new URL('../node_modules/picomatch/lib/parse.js', import.meta.url));
const originalHash = '4e1e05447668aa1e94366c5516a2bcd8f5fff800cc92b1d0cd7d77703b8618c4';
const anchor = '  const extglobOpen = (type, value) => {\n';
const guard = "    // Jarvis packaging mitigation: reject unbounded repeated extglobs.\n    if (type === 'plus' || type === 'star') throw new SyntaxError('Repeated extglobs are disabled in Jarvis packaging (GHSA-fc5q-39xc-vjpf)');\n";
const hash = value => createHash('sha256').update(value).digest('hex');
export function mitigatedGlobSource(text) {
  const original = text.replace(anchor + guard, anchor);
  if (hash(original) !== originalHash) throw new Error('Unexpected picomatch source. Refusing to apply or trust the mitigation.');
  return original.replace(anchor, anchor + guard);
}
export function packagingGlobMitigation(apply = false) {
  const version = JSON.parse(readFileSync(new URL('../node_modules/picomatch/package.json', import.meta.url), 'utf8')).version;
  if (version !== '4.0.7') throw new Error('Review the packaging glob mitigation against the new picomatch version.');
  const text = readFileSync(file, 'utf8');
  const patched = mitigatedGlobSource(text);
  if (text !== patched) {
    if (!apply) throw new Error('Packaging glob mitigation is missing. Run npm run prepare:dependencies.');
    writeFileSync(file, patched);
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  packagingGlobMitigation(true);
  console.log('Packaging glob mitigation verified: repeated extglobs disabled; ordinary globs preserved.');
}
