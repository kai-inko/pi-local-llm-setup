import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from model import configure

ROOT = Path(__file__).resolve().parents[1]
STATE = Path(os.environ.get('PI_SETUP_STATE', Path.home()/'.local/state/pi-local-llm-setup')).absolute()
AGENT = Path(os.environ.get('PI_CODING_AGENT_DIR', Path.home()/'.local/share/pi-local-llm-setup/agent')).absolute()
LEDGER = STATE/'managed.json'

def read(path, default):
    if path.is_symlink():
        raise ValueError(f'symlink refused: {path.name}')
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default

def atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        t = Path(tmp.name)
        tmp.write(content)
    try:
        t.replace(path)
    finally:
        t.unlink(missing_ok=True)

def encode(value):
    return (json.dumps(value, indent=2, ensure_ascii=False)+'\n').encode()

def digest(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None

def ledger():
    if any(p.is_symlink() for root in (STATE, AGENT) for p in (root, *root.parents)):
        raise ValueError('refusing symlinks in agent or state roots')
    data = read(LEDGER, {'agent':str(AGENT), 'files':{}})
    if data['agent'] != str(AGENT):
        raise ValueError('this state belongs to a different agent directory')
    if AGENT.resolve() == (Path.home()/'.pi/agent').resolve():
        raise ValueError('use a separate Pi profile; the default Pi installation is not managed')
    return data

def get(path):
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
        raise ValueError(f'symlink in managed path: {path.name}')
    return path.read_bytes() if path.exists() else None

def manage(name, transform, binary=False):
    target = AGENT/name
    old = get(target)
    new = transform(old) if binary else encode(transform(json.loads(old) if old else {}))
    if old == new:
        return
    data = ledger()
    record = data['files'].get(name)
    observed = digest(old)
    if record and observed not in (record['current'], record.get('pending', record['current'])):
        raise ValueError(f'local edit preserved: {name}; review rollback instructions')
    backup = STATE/'backups'/hashlib.sha256(name.encode()).hexdigest()
    if not record:
        if old is not None:
            atomic(backup, old)
        record = {'backup':observed, 'current':observed}
        data['files'][name] = record
    record['pending'] = digest(new)
    atomic(LEDGER, encode(data))
    atomic(target, new)
    record['current'] = record.pop('pending')
    atomic(LEDGER, encode(data))

def remove(argv):
    p = argparse.ArgumentParser()
    p.add_argument('--yes', action='store_true', required=True)
    p.parse_args(argv)
    data = ledger()
    failed = False
    for name, row in list(data['files'].items()):
        rel = Path(name)
        if rel.is_absolute() or '..' in rel.parts or rel.drive:
            raise ValueError('invalid path in managed ledger')
        target = AGENT/rel
        current = digest(get(target))
        if current not in (row['current'], row.get('pending', row['current']), row['backup']):
            print(f'Preserved changed file: {name}', file=sys.stderr)
            failed = True
            continue
        if row['backup'] is None:
            target.unlink(missing_ok=True)
        else:
            backup = get(STATE/'backups'/hashlib.sha256(name.encode()).hexdigest())
            if digest(backup) != row['backup']:
                raise ValueError(f'backup missing or changed: {name}')
            atomic(target, backup)
        del data['files'][name]
        atomic(LEDGER, encode(data))
    return int(failed)

def allowed_system():
    if sys.platform != 'linux' or os.geteuid() == 0 or 'microsoft' in platform.release().lower():
        raise ValueError('run as a normal user on native Ubuntu (or use --dry-run)')
    release = platform.freedesktop_os_release()
    if release.get('ID') != 'ubuntu' or tuple(map(int, release['VERSION_ID'].split('.'))) < (22,4):
        raise ValueError('Ubuntu 22.04 or newer required')

def command(args, **kwargs):
    subprocess.run(args, check=True, **kwargs)

def copy_tree(source, dest):
    for path in sorted(source.rglob('*')):
        if path.is_symlink():
            raise ValueError('symlink in custom package')
        if path.is_file():
            manage(str(Path(dest)/path.relative_to(source)), lambda _: path.read_bytes(), binary=True)

def install(argv):
    p = argparse.ArgumentParser()
    modes = p.add_mutually_exclusive_group()
    for flag in ('all','minimal','skills-only','mcp-only','extensions-only','quick-fetch-only','training-only','testing-only','configure-only'):
        modes.add_argument('--'+flag, action='store_const', const=flag, dest='mode')
    accelerator = p.add_mutually_exclusive_group()
    for flag in ('cpu-only','cuda','rocm'):
        accelerator.add_argument('--'+flag, action='store_const', const=flag, dest='accelerator')
    for flag in ('dry-run','resume','skip-optional','headless','verify','apt'):
        p.add_argument('--'+flag, action='store_true')
    a = p.parse_args(argv)
    parts = {None:['runtime','quick-fetch','configure'], 'minimal':['runtime','quick-fetch','configure'], 'all':['runtime','quick-fetch','configure','skills','mcp','testing'], 'skills-only':['skills'], 'mcp-only':['mcp'], 'extensions-only':['runtime','quick-fetch','configure'], 'quick-fetch-only':['quick-fetch','configure'], 'training-only':['training'], 'testing-only':['testing'], 'configure-only':['configure']}[a.mode]
    if a.skip_optional and a.mode == 'all':
        parts = [x for x in parts if x not in ('mcp','testing')]
    print('Selected: '+', '.join(parts), flush=True)
    if a.dry_run:
        return 0
    allowed_system()
    ledger()
    failed = False
    for part in parts:
        try:
            if part in ('runtime','mcp'):
                if a.apt:
                    command(['sudo','apt-get','install','-y','git','curl','ca-certificates','ripgrep','jq','python3-venv','pipx','gh'])
                command(['node','-e','require("node:sqlite");if(Number(process.versions.node.split(".")[0])<24)throw Error("Node.js 24 LTS or newer is required")'])
                runtime = STATE/'npm'
                runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
                for filename in ('package.json','package-lock.json'):
                    shutil.copyfile(ROOT/'config/npm'/filename, runtime/filename)
                command(['npm','audit','--omit=dev','--audit-level=moderate'], cwd=runtime)
                command(['npm','ci','--ignore-scripts','--no-fund'], cwd=runtime)
                if part == 'mcp':
                    adapter = str(runtime/'node_modules/pi-mcp-adapter/index.ts')
                    def enable_adapter(obj):
                        extensions = obj.setdefault('extensions', [])
                        if adapter not in extensions:
                            extensions.append(adapter)
                        return obj
                    manage('settings.json', enable_adapter)
                    def configure_servers(obj):
                        sandbox = STATE/'workspace'
                        sandbox.mkdir(mode=0o700,exist_ok=True)
                        if sandbox.is_symlink():
                            raise ValueError('filesystem MCP sandbox cannot be a symlink')
                        definition = read(ROOT/'config/mcp-adapter.example.json',{})
                        for name,row in definition['mcpServers'].items():
                            row['command'] = str(runtime/'node_modules/.bin'/row['command'])
                            row['args'] = [str(sandbox) if x=='@SANDBOX@' else x for x in row['args']]
                            obj.setdefault('mcpServers', {}).setdefault(name,row)
                        for key,value in definition['settings'].items():
                            obj.setdefault('settings', {}).setdefault(key,value)
                        return obj
                    manage('mcp-adapter.json',configure_servers)
            elif part == 'quick-fetch':
                copy_tree(ROOT/'custom-skills/quick-fetch','pi-quick-fetch')
            elif part == 'configure':
                def settings(obj):
                    if (AGENT/'pi-quick-fetch/package.json').is_file():
                        packages = obj.setdefault('packages', [])
                        if './pi-quick-fetch' not in packages:
                            packages.append('./pi-quick-fetch')
                    return obj
                manage('settings.json', settings)
                manage('AGENTS.md', lambda old: old if old is not None else (ROOT/'config/AGENTS.md').read_bytes(), binary=True)
            elif part == 'skills':
                from upstream import install_skills
                install_skills(ROOT, STATE, manage)
            elif part == 'testing':
                if a.apt:
                    command(['sudo','apt-get','install','-y','git','ripgrep','jq','shellcheck','g++','gdb','clang','cmake','golang','rustc','python3-venv'])
                else:
                    print('Optional system tools: use --apt to install; nothing installed by this step.')
            elif part == 'training':
                command(['bash',str(ROOT/'configure-training.sh'),'--'+(a.accelerator or 'cpu-only')])
            print(f'Completed: {part}')
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            print(f'{part}: {exc}', file=sys.stderr)
            failed = True
    if a.verify:
        failed |= bool(verify([]))
    return int(failed)

def verify(argv):
    p = argparse.ArgumentParser()
    p.parse_args(argv)
    print(f'Host: {platform.system()} {platform.machine()}, logical CPUs: {os.cpu_count()}')
    if sys.platform == 'linux':
        print(f'Ubuntu release identifier: {platform.freedesktop_os_release().get("VERSION_ID", "unknown")}')
        for line in Path('/proc/meminfo').read_text().splitlines():
            if line.startswith(('MemTotal:', 'MemAvailable:')):
                print(line)
        print(f'Free home storage: {shutil.disk_usage(Path.home()).free / 2**30:.1f} GiB')
        if shutil.which('nvidia-smi'):
            result = subprocess.run(['nvidia-smi','--query-gpu=name,compute_cap,memory.total,driver_version','--format=csv'],timeout=15,check=False)
            if result.returncode:
                print('NVIDIA capability query unavailable')
    for name in ('node','npm','git','gh','rg','jq','uv','uvx','pipx','gcc','clang','cmake','go','rustc','nvidia-smi','rocminfo'):
        print(f'{name}: {"available" if shutil.which(name) else "missing"}')
    print(f'Installed global skill folders: {sum(1 for _ in (AGENT/"skills").glob("*/SKILL.md"))}')
    binary = STATE/'npm/node_modules/.bin/pi'
    if binary.exists():
        command([str(binary),'--version'], env={**os.environ,'PI_CODING_AGENT_DIR':str(AGENT)})
        return 0
    print('Managed Pi runtime not installed', file=sys.stderr)
    return 1

if __name__ == '__main__':
    try:
        mode, *options = sys.argv[1:]
        if mode == 'model':
            configure(options, manage)
        else:
            sys.exit({'install':install,'uninstall':remove,'verify':verify}[mode](options))
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as e:
        print(f'Setup failed ({type(e).__name__}): {e}', file=sys.stderr)
        sys.exit(1)
