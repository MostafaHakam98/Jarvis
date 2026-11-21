#!/usr/bin/env python3
"""Install this prototype for Claude/Codex without replacing existing preferences."""
import argparse
from pathlib import Path
import shutil
import tempfile

from catchup import private_write

START = '<!-- jarvis-task-handoff:start -->'
END = '<!-- jarvis-task-handoff:end -->'


def install(home, source, project):
    home, source = Path(home), Path(source)
    target = home / '.codex/skills/project-catchup'
    claude = home / '.claude/skills/project-catchup'
    marker = target / '.jarvis-catchup-installed'
    if target.exists() and not marker.is_file():
        raise ValueError('Refusing to replace an unrelated Codex skill: ' + str(target))
    if claude.exists() or claude.is_symlink():
        if not claude.is_symlink() or claude.resolve() != target.resolve():
            raise ValueError('Refusing to replace an unrelated Claude skill: ' + str(claude))
    instruction_paths = [home / '.codex/AGENTS.md', home / '.claude/CLAUDE.md']
    additions = []
    block = START + '\n' + (source / 'references/task-handoff.md').read_text().strip() + '\n' + END
    for path in instruction_paths:
        text = path.read_text() if path.exists() else ''
        if text.count(START) != text.count(END) or text.count(START) > 1:
            raise ValueError('Malformed managed handoff section: ' + str(path))
        if START in text:
            first, last = text.index(START), text.index(END) + len(END)
            if text.index(START) > text.index(END):
                raise ValueError('Reversed managed handoff markers: ' + str(path))
            updated = text[:first] + block + text[last:]
        else:
            separator = '' if not text else ('\n' if text.endswith('\n') else '\n\n')
            updated = text + separator + block + '\n'
        additions.append((path, text, updated))
    # Validate every ownership boundary before changing anything. Copies are local
    # so moving the repository later does not break the installed skill.
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, target, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns('__pycache__', '*.pyc', 'test_*.py'))
    marker.write_text('Managed by Saycraft project-catchup installer v1\n')
    claude.parent.mkdir(parents=True, exist_ok=True)
    if not claude.is_symlink():
        claude.symlink_to(target, target_is_directory=True)
    for path, text, updated in additions:
        if text == updated:
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists():
            backup = path.with_name(path.name + '.before-project-catchup')
            if not backup.exists():
                shutil.copy2(path, backup)
                backup.chmod(0o600)
        # Keep unrelated preference bytes intact; a temp rename avoids a partial file.
        with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as stream:
            stream.write(updated)
            temporary = Path(stream.name)
        temporary.chmod(path.stat().st_mode & 0o777 if path.exists() else 0o600)
        temporary.replace(path)
    config = home / '.config/jarvis-catchup/projects.json'
    if not config.exists():
        sources = [{'kind': 'claude', 'path': str(home / '.claude/projects')},
                   {'kind': 'codex', 'path': str(home / '.codex/sessions')}]
        archive_roots = [home / '.config/Code/User/globalStorage/saycraft-local.saycraft-vscode/chats',
                         home / '.config/Jarvis/speech/chats',
                         home / '.config/jarvis-desktop/speech/chats',
                         home / '.config/jarvis-executor/resources/chats',
                         home / '.local/share/jarvis-executor/resources/chats']
        sources.extend({'kind': 'jarvis', 'path': str(root)} for root in archive_roots if root.is_dir())
        private_write(config, {'projects': [{'name': project.name, 'path': str(project.resolve())}], 'sources': sources})
    return target, claude, config


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=Path.home(), help='Alternate home for isolated validation')
    parser.add_argument('--project', type=Path, default=Path.cwd())
    args = parser.parse_args()
    try:
        for path in install(args.home, Path(__file__).resolve().parents[1], args.project):
            print(path)
        print('Installed handoff preferences and skill. Existing config preserved. New agent sessions load the changes.')
    except (OSError, ValueError) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
