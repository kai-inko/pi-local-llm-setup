"""Generate a portable decision ledger from Windows audits (read-only)."""
import argparse
import collections
import json
from pathlib import Path
import re

SCOPE = re.compile(r'(^|-)(arduino|stm32|atmega328p|blackpill|pcb|kicad|freecad|solidworks|autodesk|simulink|platformio|jtag|embedded|powershell|windows|win32|fpga|raspberry-pi|esp32|zephyr|lvgl|circuitpython|hardware|matlab|eda|cad)(-|$)')
DEV = re.compile(r'\b(codebase|software|debugging|unit tests?|development|programming|compiler|react|typescript|javascript|python|rust|golang|kotlin|java|swift|llm|machine learning|git|sql|backend|frontend|api design|web development|dotnet|c\+\+|fine.tuning|test.driven|pytest|cmake)\b', re.I)
UNSAFE_OR_SPECIAL = re.compile(r'(^|-)(exploit|exploitation|penetration|pentest|offensive|red-team|malware|subagent|subagents|multi-agent|orchestration|rube|automation)(-|$)')
DELEGATE = re.compile(r'\b(?:spawn|dispatch|delegate to|launch|orchestrate)\b[^\n.]{0,60}\b(?:sub.?agents?|workers?|parallel agents?)\b', re.I)

def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def dump(out, name, data):
    (out/name).write_text(json.dumps(data, indent=2, ensure_ascii=True)+'\n', encoding='utf-8')

def generate(home, out):
    audits = home/'.pi-skill-audit'
    agent = home/'.pi/agent'
    out.mkdir(parents=True, exist_ok=True)
    origins = {}
    repos = {}
    upstream_status = collections.Counter()
    audit_decisions = []
    for f in ('installed.json','round2/installed.json'):
        for repo in load(audits/f)['repositories']:
            repos[(repo['repository'],repo['commit'])] = repo.get('license')
            for s in repo['skills']:
                origins[s['name']] = {'repo':repo['repository'],'commit':repo['commit'],'source':s['upstreamPath']}
    for f, key in (('bulk-15/manifest.json','entries'),('round4/manifest.json','skills')):
        obj = load(audits/f)
        for repo in obj.get('repositories',[]):
            repos[(repo['repository'],repo['commit'])] = repo.get('license')
        for s in obj[key]:
            upstream_status[s['status']] += 1
            repos.setdefault((s['repo'],s['commit']),None)
            audit_decisions.append({k:s[k] for k in ('repo','commit','source','name','status')})
            if s['status']=='installed' and s.get('installedName'):
                origins[s['installedName']] = {k:s[k] for k in ('repo','commit','source','files') if k in s}
    commit = load(audits/'round2/m-furqon__github-skill-finder/commit.json')['sha']
    origins['github-skill-finder'] = {'repo':'m-furqon/github-skill-finder','commit':commit,'source':'skills/github-skill-finder/SKILL.md'}
    repos[('m-furqon/github-skill-finder',commit)] = None
    result=[]
    for file in sorted((agent/'skills').rglob('SKILL.md')):
        name = file.parent.name
        text=file.read_text(encoding='utf-8-sig',errors='replace')
        head = text.split('\n---',1)[0]
        source = origins.get(name,{})
        if SCOPE.search(name):
            status, why = 'excluded', 'scope/platform rule matched; not a manual compatibility finding'
        elif UNSAFE_OR_SPECIAL.search(name) or DELEGATE.search(text):
            status, why = 'withheld', 'automation, delegation or security-sensitive workflow needs separate review'
        elif not source:
            status, why = 'withheld', 'no pinned public source mapping'
        elif name != 'github-skill-finder' and not DEV.search(name.replace('-',' ')+' '+head):
            status, why = 'withheld', 'software/ML relevance not established by metadata'
        else:
            status, why = 'candidate', 'pinned source and relevant metadata; use reviewed Windows adaptation import or review native source'
        result.append({'name':name, **{k:v for k,v in source.items() if k!='files'}, 'status':status,'reason':why})
    for package in ('pi-quick-fetch','npm/node_modules/pi-codex','npm/node_modules/pi-antigravity','npm/node_modules/pi-skills-sh','npm/node_modules/pi-mcp-adapter'):
        for f in sorted((agent/package/'skills').rglob('SKILL.md')):
            result.append({'name':f.parent.name,'package':Path(package).name,'status':'bundled' if f.parent.name=='quick-fetch' else 'withheld','reason':'package skill; only Quick Fetch is bundled'})
    dump(out,'skills-manifest.json',{'repositories':[{'url':'https://github.com/'+r,'commit':c,'auditLicense':l} for (r,c),l in sorted(repos.items())], 'skills':result,'counts':dict(collections.Counter(r['status'] for r in result)), 'priorAuditCounts':dict(upstream_status),'priorDecisions':audit_decisions})
    cfg=load(agent/'mcp-adapter.json')['mcpServers']
    servers={}
    prior=load(home/'.pi-mcp-audit/installation-manifest.json')['servers']
    for name,row in prior.items():
        servers[name]={'source':row['repository'],'auditVersion':row['installed_version_or_commit'],'windows':'installed','ubuntu':'withheld'}
    for name,row in cfg.items():
        target=servers.setdefault(name,{'ubuntu':'withheld'})
        target.update(windows='disabled' if row.get('disabled') else 'enabled', lifecycle=row.get('lifecycle'), approval=row.get('approveTools',False))
        if 'includeTools' in row:
            target['allowlist']=row['includeTools']
        if 'excludeTools' in row:
            target['excludedTools']=row['excludeTools']
        if re.search(r'kicad|arduino|fusion|matlab|freecad|firecrawl',name):
            target['ubuntu']='excluded'
    for name,src,v in [('agy-fast','INK-Q/agy-fast','0.3.4'),('rea','morluto/rea','7.0.0'),('gitnexus','abhigyanpatwari/GitNexus','1.6.13-rc.260'),('graphify-scoped','Graphify-Labs/graphify','0.9.125'),('markitdown-scoped','microsoft/markitdown','0.0.1a9')]:
        servers[name].update(source='https://github.com/'+src,auditVersion=v)
    for name in ('serena','repomix','firecrawl','billion-context'):
        servers.setdefault(name,{'windows':'not configured','ubuntu':'excluded' if name=='firecrawl' else 'withheld'})
    for name in ('filesystem','time','sequential-thinking'):
        if name in ('filesystem','sequential-thinking'):
            servers[name]['ubuntu']='optional when sandbox and pinned npm dependency are available'
    dump(out,'mcp-manifest.json',{'servers':servers,'notes':['Windows audit only; no Linux runtime certification.','No credentials, original paths, environment values, or wrappers exported.']})
    packages=[]
    for package in load(agent/'settings.json').get('packages',[]):
        name=package.split(':')[-1].removeprefix('./')
        loc=agent/'pi-quick-fetch' if name=='pi-quick-fetch' else agent/'npm/node_modules'/name
        data=load(loc/'package.json') if (loc/'package.json').is_file() else {}
        packages.append({'package':name,'version':data.get('version'),'ubuntu':'bundled' if name=='pi-quick-fetch' else 'pinned' if name=='pi-mcp-adapter' else 'withheld','source':data.get('repository',{}).get('url') if isinstance(data.get('repository'),dict) else data.get('repository')})
    packages.append({'package':'billion-context-pi','windows':'audit candidate; not installed','ubuntu':'withheld; native extension not verified'})
    dump(out,'extensions-manifest.json',{'packages':packages,'antigravityAuditAvailable':(home/'.pi-antigravity-audit').is_dir()})

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--home',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    a=p.parse_args()
    generate(a.home,a.output)
