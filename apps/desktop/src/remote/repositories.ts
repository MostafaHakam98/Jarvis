import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { DesktopState } from '../platform.js';
import type { JsonFile } from '../store.js';

export interface RemoteRepository { name: string; path: string }
/** Only a desktop action can approve a path; Telegram addresses these stable names, never arbitrary paths. */
export class RemoteRepositories {
  constructor(private readonly state: JsonFile<DesktopState>) {}
  list(): RemoteRepository[] {
    const saved = this.state.data.global.remoteRepositories;
    return Array.isArray(saved) ? saved.filter((v): v is RemoteRepository => !!v && typeof v.name === 'string' && /^[a-z0-9][a-z0-9-]{0,49}$/.test(v.name) && typeof v.path === 'string') : [];
  }
  async allow(path: string): Promise<void> {
    const canonical = realpathSync(path);
    if (!statSync(canonical).isDirectory()) throw new Error('Choose a repository folder first.');
    const repositories = this.list();
    if (repositories.some(repo => repo.path === canonical)) return;
    const base = basename(canonical).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'repository';
    let name = base; let suffix = 1;
    while (repositories.some(repo => repo.name === name)) name = `${base}-${++suffix}`;
    this.state.data.global.remoteRepositories = [...repositories, { name, path: canonical }];
    await this.state.save();
  }
  async remove(name: string): Promise<void> {
    this.state.data.global.remoteRepositories = this.list().filter(repo => repo.name !== name);
    await this.state.save();
  }
  resolve(name: string): RemoteRepository {
    const repo = this.list().find(item => item.name === name);
    if (!repo) throw new Error('Repository not approved. Use Settings on the desktop to allow the current folder, then check /folders.');
    if (!statSync(repo.path).isDirectory() || realpathSync(repo.path) !== repo.path) throw new Error('The approved repository moved or changed. Approve it again on the desktop.');
    return repo;
  }
}
