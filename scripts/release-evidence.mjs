// Release hashes and revision context; no remote execution or platform acceptance is implied.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, mkdir, writeFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const version = JSON.parse(await readFile('package.json','utf8')).version;
const artifacts = [];
const releaseName = new RegExp(`(?:-|_)${version.replaceAll('.', '\\.')}(?=[-_.])`);
for (const folder of ['apps/vscode','apps/desktop/release']) {
  for (const entry of await readdir(folder,{withFileTypes:true})) {
    const name = entry.name;
    if (!entry.isFile() || !releaseName.test(name) || name.includes('.__uninstaller.') || !/\.(vsix|exe|zip|deb|AppImage)$/.test(name)) continue;
    const path = `${folder}/${name}`; const digest = createHash('sha256');
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    artifacts.push({ path, bytes:(await stat(path)).size, sha256:digest.digest('hex') });
  }
}
const required = [...(process.argv.includes('--windows')?['.exe','.zip']:[]), ...(process.argv.includes('--linux')?['.deb','.AppImage','.vsix']:[])];
for (const extension of required) {
  if (!artifacts.some(item=>item.path.endsWith(extension))) throw new Error(`Missing ${version} release artifact: ${extension}`);
}
let revision = process.env.GITHUB_SHA ?? process.env.CI_COMMIT_SHA; let workingTreeDirty = null;
if (!revision) {
  const run = args=>spawnSync('safe-git',args,{encoding:'utf8'});
  const commit = run(['rev-parse','HEAD']); if(commit.status!==0) throw new Error('Could not identify the release revision.'); revision = commit.stdout.trim();
  const status = run(['status','--porcelain']); if(status.status!==0) throw new Error('Could not inspect source state.'); workingTreeDirty = !!status.stdout.trim();
}
if (!/^[a-f0-9]{40,64}$/i.test(revision)) throw new Error('Invalid revision metadata.');
await mkdir('.tmp',{recursive:true});
await writeFile('.tmp/release-evidence.json',JSON.stringify({version,revision,workingTreeDirty,platform:process.platform,createdAt:new Date().toISOString(),artifacts},null,2)+'\n');
console.log(`Recorded ${artifacts.length} release artifact hashes for ${version}; platform ${process.platform}, revision ${revision}.`);
