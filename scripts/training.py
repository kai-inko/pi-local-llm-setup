import argparse
import json
import os
import subprocess
import sys

from setup import ROOT, STATE, allowed_system


def main():
    parser = argparse.ArgumentParser(description='Optional isolated CPU training tools; never downloads model weights')
    profiles = parser.add_mutually_exclusive_group()
    for key in ('cpu-only','cuda','rocm','low-vram','multi-gpu'):
        profiles.add_argument('--'+key, action='store_const', dest='profile',const=key)
    parser.add_argument('--dry-run',action='store_true')
    a = parser.parse_args()
    spec = json.loads((ROOT/'manifests/training-manifest.json').read_text(encoding='utf-8'))
    profile = a.profile or 'cpu-only'
    row = spec['profiles'][profile]
    if 'packages' not in row:
        parser.error(row['status'])
    print(f'Training profile {profile}: torch=={row["torch"]}, '+', '.join(row['packages']),flush=True)
    if a.dry_run:
        return
    allowed_system()
    target = STATE/'training'/profile
    python = target/'bin/python'
    if not python.exists():
        subprocess.run([sys.executable,'-m','venv',str(target)],check=True)
    env = {**os.environ, 'PIP_CONFIG_FILE':os.devnull}
    for key in ('PIP_INDEX_URL','PIP_EXTRA_INDEX_URL','PIP_FIND_LINKS','PIP_TRUSTED_HOST'):
        env.pop(key,None)
    for index, packages in [(row['torchIndex'],['torch=='+row['torch']]),('https://pypi.org/simple',row['packages'])]:
        subprocess.run([str(python),'-m','pip','--disable-pip-version-check','install','--only-binary=:all:','--index-url',index,*packages],env=env,check=True)
    subprocess.run([str(python),'-m','pip','check'],check=True)
    subprocess.run([str(python),str(ROOT/'scripts/training_smoke.py')],check=True)
    print(f'Isolated Python: {python}')

if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
