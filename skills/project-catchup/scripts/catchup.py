#!/usr/bin/env python3
"""Bounded, local evidence collection and explicit snapshot acknowledgement."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

VERSION = 1
MAX_FILE = 20 * 1024 * 1024
MAX_SOURCES = 600
MAX_TOTAL = 64 * 1024 * 1024
MAX_DIRTY = 200
MAX_DIRTY_BYTES = 32 * 1024 * 1024
FIELDS = ('Project', 'Outcome', 'Checks', 'State', 'Open', 'Next', 'Evidence')
CONFIG = Path.home() / '.config/jarvis-catchup/projects.json'
STATE = Path.home() / '.local/state/jarvis-catchup/seen.json'


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()


def load(path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except FileNotFoundError:
        if default is not None:
            return default
        raise


def private_write(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix='.' + path.name, dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def canonical(path):
    return str(Path(path).expanduser().resolve())


def seen_state(path):
    data = load(path, {'version': VERSION, 'projects': {}})
    if data.get('version') != VERSION or not isinstance(data.get('projects'), dict):
        raise ValueError('Unsupported acknowledgement state')
    for row in data['projects'].values():
        if not isinstance(row, dict) or not isinstance(row.get('captured_at'), (float, int)) or not re.fullmatch('[0-9a-f]{64}', str(row.get('fingerprint'))):
            raise ValueError('Corrupt acknowledgement state; restore a backup or reset explicitly')
    return data


def smoke(path):
    return any(part.startswith(('jarvis-workspace-', 'jarvis-smoke-', 'jarvis-test-')) for part in Path(path).parts)


def redact(text):
    text = re.sub(r'(?i)\b(?:sk-|ghp_|glpat-|xox[baprs]-)[A-Za-z0-9_-]{8,}', '[redacted]', text)
    text = re.sub(r'(?i)((?:token|password|api[_-]?key|secret)\s*[=:]\s*)[^\s,;]+', r'\1[redacted]', text)
    text = re.sub(r'(\w+://)[^\s/@]+:[^\s/@]+@', r'\1[redacted]@', text)
    return text


V2_FIELDS = ('Changed', 'Checks', 'State', 'Open', 'Next', 'Evidence')
V2_TITLE = re.compile(r'(?m)^[ \t]*(?:#{1,6}[ \t]+)?\*\*Handoff[ \t]*[\u00b7|][ \t]*([^*\n]{1,120}?)\*\*[ \t]*[\u00b7|][ \t]*([^\n]{1,60}?)[ \t]*$')
V2_ROW = re.compile(r'^[ \t]*[-*][ \t]+\*\*([A-Za-z]+):?\*\*:?[ \t]*(.*)$')
OUTCOMES = ('completed', 'partial', 'blocked', 'investigation')


def receipts(text):
    """Every complete receipt with its position. Version 2 is Markdown; version 1 is the older plain block."""
    found = []
    for match in re.finditer(r'(?m)^Task handoff v1\r?\n(.*?)^End task handoff\s*$', text, re.S):
        lines = match.group(1).strip().splitlines()
        if len(lines) == len(FIELDS) and all(line.startswith(field + ': ') for line, field in zip(lines, FIELDS)):
            found.append((match.start(), 'Task handoff v1\n' + match.group(1).strip() + '\nEnd task handoff'))
    for title in V2_TITLE.finditer(text):
        if not any(word in OUTCOMES for word in re.findall('[a-z]+', title.group(2).lower())):
            continue
        lines = text[title.end():].split('\n')[1:]
        if lines and not lines[0].strip():
            lines = lines[1:]
        rows = []
        for field, line in zip(V2_FIELDS, lines):
            row = V2_ROW.match(line)
            if not row or row.group(1).lower() != field.lower():
                break
            rows.append(line.strip())
        if len(rows) == len(V2_FIELDS):
            found.append((title.start(), title.group(0).strip() + '\n\n' + '\n'.join(rows)))
    return sorted(found)


def receipt(text):
    # Require a complete, line-delimited receipt; quoted partial examples are not receipts.
    found = receipts(text)
    return redact(found[-1][1]) if found else None


def git(path, *args):
    result = subprocess.run(['safe-git', '-C', path, *args], capture_output=True, timeout=15,
                            env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0', 'LC_ALL': 'C'})
    if result.returncode:
        raise ValueError(redact(result.stderr.decode(errors='replace').strip())[:400] or 'safe-git failed')
    if len(result.stdout) > 2 * 1024 * 1024:
        raise ValueError('Git output exceeds 2 MB; narrow project scope')
    return result.stdout


def git_evidence(path):
    branch = git(path, 'branch', '--show-current').decode().strip() or '(detached)'
    try:
        head = git(path, 'rev-parse', '--verify', 'HEAD').decode().strip()
    except ValueError:
        head = None  # An unborn branch has no HEAD; status still provides useful evidence.
    status = git(path, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split(b'\0')
    dirty, problems, total = [], [], 0
    index = 0
    while index < len(status) and status[index]:
        raw = status[index]
        code, name = raw[:2].decode(), os.fsdecode(raw[3:])
        index += 1
        old_name = None
        if 'R' in code or 'C' in code:
            old_name = os.fsdecode(status[index])
            index += 1
        if len(dirty) >= MAX_DIRTY:
            problems.append('Dirty file limit reached; content coverage incomplete')
            break
        file = Path(path) / name
        stamp = {'status': code, 'path': name}
        if old_name:
            stamp['from'] = old_name
        try:
            if file.is_symlink():
                stamp['content'] = digest(os.readlink(file))
            elif file.is_file():
                size = file.stat().st_size
                total += size
                if size > MAX_FILE or total > MAX_DIRTY_BYTES:
                    stamp['content'] = 'not fingerprinted'
                    problems.append('Dirty content budget exceeded: ' + name)
                else:
                    with file.open('rb') as stream:
                        data = stream.read(MAX_FILE + 1)
                    stamp['content'] = hashlib.sha256(data).hexdigest()
                    if len(data) > MAX_FILE:
                        problems.append('Dirty file grew beyond budget: ' + name)
            elif file.is_dir():
                stamp['content'] = 'directory or submodule; not fingerprinted'
                problems.append('Directory/submodule needs separate review: ' + name)
            else:
                stamp['content'] = 'absent'
        except OSError:
            stamp['content'] = 'unreadable'
            problems.append('Unreadable dirty file: ' + name)
        dirty.append(stamp)
    recent = git(path, 'log', '-5', '--format=%h %cs %s').decode(errors='replace').splitlines() if head else []
    return {'branch': branch, 'head': head, 'dirty': dirty, 'recent_commits': [redact(line) for line in recent]}, problems


def content_text(content):
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or []
                     if isinstance(part, dict) and part.get('type') in ('text', 'output_text'))


def workspace_hint(path, kind):
    """Read a bounded metadata prefix before spending the full transcript budget."""
    with path.open('rb') as stream:
        remaining = 256 * 1024
        for _ in range(32):
            line = stream.readline(remaining)
            remaining -= len(line)
            if not line:
                break
            try:
                row = json.loads(line)
                if kind == 'codex' and row.get('type') == 'session_meta':
                    return (row.get('payload') or {}).get('cwd')
                if kind == 'claude' and row.get('cwd'):
                    return row['cwd']
            except (ValueError, AttributeError):
                pass
            if remaining <= 0:
                break
    return None


def transcript(path, kind):
    with path.open('rb') as stream:
        raw = stream.read(MAX_FILE + 1)
    if len(raw) > MAX_FILE:
        raise ValueError('source grew beyond file limit')
    if kind == 'jarvis':
        data = json.loads(raw)
        if data.get('format') != 'jarvis-chat' or data.get('version') != 1:
            raise ValueError('unsupported Jarvis archive')
        texts = [item.get('text', '') for item in data.get('entries', [])
                 if item.get('kind') == 'assistant' and not item.get('workerId') and not item.get('history')]
        return data.get('workspace'), texts, data.get('conversation', {}).get('id') or data.get('id'), data.get('agent', 'unknown')
    cwd, texts, identity, seen = None, [], None, set()
    for line in raw.splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict):
            raise ValueError('invalid transcript record')
        if kind == 'codex':
            payload = row.get('payload') or {}
            if row.get('type') == 'session_meta':
                cwd, identity = payload.get('cwd'), payload.get('id')
            if row.get('type') == 'response_item' and payload.get('type') == 'message' and payload.get('role') == 'assistant' and payload.get('phase') != 'commentary' and payload.get('channel') not in ('analysis', 'commentary'):
                texts.append(content_text(payload.get('content')))
        else:
            cwd = cwd or row.get('cwd')
            identity = row.get('sessionId') or identity
            if row.get('type') == 'assistant' and not (row.get('isSidechain') or row.get('isMeta') or row.get('parent_tool_use_id')):
                uuid = row.get('uuid')
                if uuid and uuid in seen:
                    continue
                seen.add(uuid)
                texts.append(content_text((row.get('message') or {}).get('content')))
    return cwd, texts, identity, kind


def collect(projects, sources, days, state, now=None):
    now = time.time() if now is None else now
    previous = seen_state(state)
    cards, excluded = {}, []
    for name, path in projects:
        path = canonical(path)
        if smoke(path):
            excluded.append({'path': path, 'reason': 'smoke/test workspace'})
            continue
        if path in cards:
            continue
        item = {'name': name or Path(path).name, 'path': path, 'sources': [], 'problems': []}
        try:
            item['git'], item['problems'] = git_evidence(path)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            item['git'] = None
            item['problems'].append(str(error))
        cards[path] = item
    coverage, candidates = [], []
    for source in sources:
        kind, root = source['kind'], Path(source['path']).expanduser()
        if kind not in ('claude', 'codex', 'jarvis'):
            raise ValueError('Unsupported source kind: ' + kind)
        entry = {'kind': kind, 'root': str(root), 'problems': [], 'matched': 0, 'skipped_unselected': 0}
        coverage.append(entry)
        if not root.is_dir():
            entry['problems'].append('Source root unavailable')
            continue
        # Bound discovery as well as reads. Do not follow directory symlinks.
        found = 0
        visited = 0
        def walk_error(error):
            entry['problems'].append('Unreadable directory: ' + str(error.filename))
        for folder, dirs, files in os.walk(root, onerror=walk_error):
            visited += 1
            if visited > MAX_SOURCES:
                entry['problems'].append('Directory discovery limit reached; narrow root')
                break
            dirs[:] = sorted((d for d in dirs if d not in ('subagents', 'node_modules', '.git') and not smoke(d)), reverse=True)
            if len(dirs) > MAX_SOURCES:
                entry['problems'].append('Directory discovery limit reached')
                dirs[:] = dirs[:MAX_SOURCES]
            for name in sorted(files):
                if not name.endswith('.json' if kind == 'jarvis' else '.jsonl'):
                    continue
                file = Path(folder) / name
                try:
                    info = file.stat()
                    if info.st_mtime >= now - days * 86400 and not file.is_symlink():
                        found += 1
                        if found > MAX_SOURCES:
                            entry['problems'].append('Source discovery limit reached; narrow root')
                            break
                        candidates.append((info.st_mtime, file, kind, info.st_size, entry))
                except OSError:
                    entry['problems'].append('Unreadable source: ' + str(file))
            if found > MAX_SOURCES:
                break
    total = 0
    for modified, file, kind, size, entry in sorted(candidates, key=lambda row: (-row[0], str(row[1]))):
        if kind != 'jarvis':
            try:
                hint = workspace_hint(file, kind)
            except OSError:
                hint = None
            if not hint:
                entry['problems'].append('Workspace metadata unavailable within prefix budget: ' + str(file))
                continue
            if smoke(hint) or canonical(hint) not in cards:
                entry['skipped_unselected'] += 1
                continue
        elif re.fullmatch('[0-9a-f]{64}', file.parent.name):
            keys = {hashlib.sha256(path.encode()).hexdigest() for path in cards}
            if file.parent.name not in keys:
                entry['skipped_unselected'] += 1
                continue
        if size > MAX_FILE or total + size > MAX_TOTAL:
            entry['problems'].append('Read budget excluded: ' + str(file))
            continue
        total += size
        try:
            cwd, texts, identity, provider = transcript(file, kind)
            if not cwd or smoke(cwd) or canonical(cwd) not in cards:
                continue
            item = cards[canonical(cwd)]
            duplicate = next((row for row in item['sources'] if identity and row['session'] == identity and row['provider'] == provider), None)
            if duplicate:
                duplicate.setdefault('aliases', []).append({'kind': kind, 'path': str(file)})
                entry['matched'] += 1
                continue
            if len(item['sources']) >= 12:
                if 'Only newest 12 matching sources included' not in item['problems']:
                    item['problems'].append('Only newest 12 matching sources included')
                continue
            handoff = next((block for text in reversed(texts) if (block := receipt(text))), None)
            # Fingerprint only assistant evidence. Transcript growth from tool output
            # or collection commands is not itself project progress.
            excerpt = redact(texts[-1][:1200]) if texts and not receipt(texts[-1]) else None
            evidence = {'kind': kind, 'provider': provider, 'path': str(file), 'session': identity, 'handoff': handoff, 'excerpt': excerpt}
            evidence['fingerprint'] = digest([provider, identity, handoff, excerpt])
            evidence['modified_at'] = modified
            item['sources'].append(evidence)
            entry['matched'] += 1
        except (OSError, ValueError, TypeError, AttributeError) as error:
            entry['problems'].append('Invalid/unreadable source: ' + str(file) + ' (' + type(error).__name__ + ')')
    for path, item in cards.items():
        # Session aliases/imports are still listed for provenance; identical evidence
        # does not gain extra priority from appearing in more than one source.
        signatures = sorted(set(source['fingerprint'] for source in item['sources']))
        observed = {'git': item['git'], 'sources': signatures}
        item['observed'] = observed
        item['fingerprint'] = digest(observed)
        before = previous['projects'].get(path)
        item['baseline'] = 'acknowledged' if before else 'first look'
        item['changed'] = before.get('fingerprint') != item['fingerprint'] if before else True
        item['acknowledged_at'] = before.get('captured_at') if before else None
        old = before.get('observed', {}) if before else {}
        old_git = old.get('git') or {}
        current_git = item['git'] or {}
        item['delta'] = {'previous_head': old_git.get('head'),
                         'head_changed': old_git.get('head') != current_git.get('head'),
                         'dirty_changed': old_git.get('dirty') != current_git.get('dirty'),
                         'new_source_evidence': len(set(signatures) - set(old.get('sources', []))),
                         'missing_source_evidence': len(set(old.get('sources', [])) - set(signatures))}
        item['coverage_complete'] = bool(coverage) and not item['problems'] and not any(row['problems'] for row in coverage)
    return {'version': VERSION, 'captured_at': now, 'window_days': days, 'excluded_projects': excluded,
            'coverage': coverage, 'projects': list(cards.values())}


def acknowledge(snapshot, selected, state):
    if snapshot.get('version') != VERSION or not isinstance(snapshot.get('captured_at'), (float, int)):
        raise ValueError('Invalid snapshot')
    selected = {canonical(path) for path in selected}
    rows = {row['path']: row for row in snapshot['projects'] if row['path'] in selected}
    if set(rows) != selected:
        raise ValueError('Every selected project must exist in the snapshot')
    data = seen_state(state)
    for path, row in rows.items():
        if not re.fullmatch('[0-9a-f]{64}', row['fingerprint']):
            raise ValueError('Invalid project fingerprint')
        old = data['projects'].get(path)
        if old and old['captured_at'] > snapshot['captured_at']:
            raise ValueError('A newer snapshot was already acknowledged')
        data['projects'][path] = {'captured_at': snapshot['captured_at'], 'fingerprint': row['fingerprint'],
                                  'observed': row.get('observed', {})}
    private_write(state, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=CONFIG)
    parser.add_argument('--state', type=Path, default=STATE)
    sub = parser.add_subparsers(dest='command', required=True)
    scan = sub.add_parser('collect')
    scan.add_argument('--project', action='append')
    scan.add_argument('--days', type=int, default=14, choices=range(1, 91), metavar='1..90')
    scan.add_argument('--out', required=True, type=Path)
    ack = sub.add_parser('acknowledge')
    ack.add_argument('--snapshot', type=Path, required=True)
    ack.add_argument('--project', action='append', required=True)
    args = parser.parse_args()
    try:
        if args.command == 'acknowledge':
            acknowledge(load(args.snapshot), args.project, args.state)
            print('Acknowledged the selected captured snapshots.')
        else:
            config = load(args.config, {})
            projects = [(None, path) for path in args.project] if args.project else [(row.get('name'), row['path']) for row in config.get('projects', [])]
            projects = projects or [(None, str(Path.cwd()))]
            result = collect(projects, config.get('sources', []), args.days, args.state)
            private_write(args.out, result)
            print(f"Collected {len(result['projects'])} projects to {args.out}; nothing marked seen.")
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f'Catch-up failed: {error}\n')


if __name__ == '__main__':
    main()
