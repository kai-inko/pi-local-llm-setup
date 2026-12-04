"""Install explicitly selected skill directories from pinned Git objects, without checkout or hooks."""
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

SELECTION = frozenset('github-skill-finder systematic-debugging test-driven-development verification-before-completion domain-modeling codebase-design api-design python-pro golang-concurrency cmake'.split())
REV = re.compile(r'[0-9a-f]{40}\Z')
REPO = re.compile(r'[\w.-]+/[\w.-]+\Z', re.ASCII)
NAME = re.compile(r'[a-z0-9][a-z0-9-]{0,63}\Z')

def git(cwd, *argv):
    return subprocess.run(['git','-c','core.hooksPath=/dev/null','-C',str(cwd),*argv], check=True, stdout=subprocess.PIPE).stdout

def install_skills(root, state, manage):
    manifest = json.loads((root/'manifests/skills-manifest.json').read_text(encoding='utf-8'))
    failed = []
    fetched = set()
    for skill in manifest['skills']:
        name = skill['name']
        if name not in SELECTION or skill['status'] != 'candidate':
            continue
        repo, rev = skill['repo'], skill['commit']
        source = PurePosixPath(skill['source'])
        if not (NAME.fullmatch(name) and REPO.fullmatch(repo) and all(p not in ('.','..') for p in repo.split('/')) and REV.fullmatch(rev) and not source.is_absolute() and '..' not in source.parts and source.name == 'SKILL.md'):
            raise ValueError('invalid pinned skill record')
        store = state/'git-objects'/repo.replace('/','--')
        try:
            store.mkdir(parents=True, exist_ok=True, mode=0o700)
            git(store,'init','--bare','--quiet')
            if (repo,rev) not in fetched:
                try:
                    git(store,'rev-parse','--verify','--quiet',rev+'^{commit}')
                except subprocess.CalledProcessError:
                    git(store,'fetch','--no-tags','--depth=1','https://github.com/'+repo+'.git',rev)
                fetched.add((repo,rev))
            data = git(store,'ls-tree','-rz',rev,str(source.parent)+'/')
            files = {}
            for entry in data.split(b'\0'):
                if not entry:
                    continue
                info, filename = entry.split(b'\t',1)
                mode, kind, oid = info.decode().split()
                rel = PurePosixPath(filename.decode()).relative_to(source.parent)
                if mode != '100644' and mode != '100755':
                    raise ValueError('unsupported symlink or submodule in skill tree')
                if any(x in ('.','..') or x.startswith('.') or '\\' in x or ':' in x for x in rel.parts):
                    raise ValueError('unsupported skill path')
                if rel.name == 'SKILL.md' and len(rel.parts)>1:
                    raise ValueError('nested skill requires independent review')
                files[rel] = git(store,'cat-file',kind,oid)
            key = PurePosixPath('SKILL.md')
            text = files[key].decode('utf-8-sig')
            m = re.match(r'\A---\r?\n(.*?)\r?\n---\r?\n(.*)\Z',text,re.S)
            if not (m and re.search(r'^description:',m[1],re.M)):
                raise ValueError('invalid skill frontmatter')
            head = re.sub(r'^(?:name|allowed-tools|disable-model-invocation):[^\n]*\n?', '',m[1],flags=re.M).rstrip()
            files[key] = (f'---\nname: {name}\n{head}\ndisable-model-invocation: true\n---\n\n> Pi: work in this session only. Do not delegate, install packages, or execute bundled examples without review and authorization. Follow AGENTS.md and read applicable references.\n\n'+m[2]).encode()
            for rel, content in files.items():
                manage(str(Path('skills',name,*rel.parts)),lambda _, data=content:data,binary=True)
        except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
            print(f'Skill {name}: {type(exc).__name__}',file=sys.stderr)
            failed.append(name)
    if failed:
        raise ValueError('skills needing attention: '+', '.join(failed))
