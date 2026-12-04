import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Type } from 'typebox';
import { formatSkillsForPrompt, getAgentDir, type ExtensionAPI, type ExtensionContext, type Skill } from '@earendil-works/pi-coding-agent';
import { Catalog, estimate, fit, queries } from '../src/catalog.mjs';
import { benchmark } from '../src/benchmark.mjs';

const dir = join(getAgentDir(), 'quick-fetch');
const settingsPath = join(dir, 'settings.json');
const defaults = { enabled: true, reducePrompt: true, autoSearch: true, pageTokens: 1400, promptTokens: 460, refreshMs: 15000, nearDuplicates: true };
const adapterEvent = 'pi-mcp-adapter/status/v1';
const canonical = (s: string) => s.toLowerCase().replaceAll('-', '_');
const omitExampleValues = (key: string, value: unknown) => /^(?:example|examples|default)$/i.test(key) ? undefined : value;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const settingErrors: string[] = [];
function settings() {
  try {
    const o = readJson(settingsPath);
    if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('expected an object');
    const valid = { ...defaults };
    for (const k of ['enabled','reducePrompt','autoSearch','nearDuplicates'] as const) if (typeof o[k] === 'boolean') valid[k] = o[k];
    for (const k of ['pageTokens','promptTokens','refreshMs'] as const) if (Number.isSafeInteger(o[k]) && o[k] >= 80 && o[k] <= 900_000) valid[k] = o[k];
    return valid;
  } catch (error: any) {
    if (error.code !== 'ENOENT') { settingErrors.push('Invalid Quick Fetch settings; disabled until repaired.'); return { ...defaults, enabled: false }; }
    return { ...defaults };
  }
}

const projectFiles: Record<string,string> = { 'Cargo.toml':'rust', 'go.mod':'golang', 'CMakeLists.txt':'cmake cpp', 'platformio.ini':'embedded platformio', 'pyproject.toml':'python', 'tsconfig.json':'typescript', 'package.json':'nodejs', 'vitest.config.ts':'vitest testing', 'pytest.ini':'pytest', 'docker-compose.yml':'docker compose', 'next.config.ts':'nextjs react' };
function projectTerms(cwd: string) {
  return Object.entries(projectFiles).flatMap(([name,tags]) => {
    try { return statSync(join(cwd,name)).isFile() ? [tags] : []; } catch { return []; }
  });
}

export default async function quickFetch(pi: ExtensionAPI) {
  // Public adapter export. Optional: another package layout can still provide the status event.
  let adapterConfig: any;
  try {
    const installed = createRequire(join(getAgentDir(),'npm','package.json'));
    adapterConfig = await import(pathToFileURL(installed.resolve('pi-mcp-adapter/config')).href);
  } catch { /* registry-only fallback */ }
  let opts = settings(), db: Catalog | undefined, dbPath: string | undefined;
  let skills: Skill[] = [], lastSync = 0, lastProblem: string | undefined, initialized = false;
  let rows: ReturnType<typeof skillRows> = [], mcp: any[] = [], timings: any;
  let admitted = new Set<string>();
  let status: Array<{ name: string; status: string; disabled: boolean; toolCount: number }> = [];
  let dirtyMcp = true;
  let task = '', revision = 0;
  const searchCache = new Map<string, ReturnType<Catalog['search']>>();
  const suggested = new Set<string>();
  const pending = new Set<string>(), searchedSignals = new Set<string>();
  const readSkills = new Set<string>();
  let lastPlan = '';
  let recursive = { attempts:0, pages:0, budget:0, matches:0 };
  let currentHint: string[] = [];

  function skillRows(all: Skill[]) {
    return all.map(s => ({ id: `skill:${s.filePath}`, kind: 'skill', name: s.name, description: s.description,
      path: s.filePath, source: s.sourceInfo?.source, explicit: s.disableModelInvocation }));
  }
  function mcpRows(ctx: ExtensionContext) {
    const serverMap = new Map(status.map(s => [canonical(s.name), { id: `server:${s.name}`, kind:'server', name:s.name,
      availability:s.disabled ? 'disabled' : s.status, description:'' }]));
    if (adapterConfig && !status.length) {
      try {
        const flag = pi.getFlag('mcp-config');
        const { config, projectServers } = adapterConfig.loadMcpConfigWithSources(typeof flag==='string' ? flag : undefined,ctx.cwd);
        for (const [name,entry] of Object.entries(config.mcpServers) as [string,any][]) {
          if (projectServers.has(name) && !ctx.isProjectTrusted()) continue;
          serverMap.set(canonical(name),{id:`server:${name}`,kind:'server',name,description:entry.description ?? '',
            availability:entry.disabled ? 'disabled' : projectServers.has(name) ? 'approval not verified' : 'configured; health unknown'});
        }
      } catch { /* use reconciled tool registry, not guessed server states */ }
    }
    const tools: any[] = [];
    for (const t of pi.getAllTools()) {
      if (t.exposure === 'hidden') continue;
      const ns = t.namespace?.name ?? '';
      const parsed = /^mcp__(.+?)__(.+)$/.exec(t.name);
      const key = canonical((ns || parsed?.[1] || '').replace(/^mcp__/,''));
      if (!key || (!ns.startsWith('mcp__') && !parsed && !serverMap.has(key))) continue;
      const live = serverMap.get(key);
      if (live?.availability === 'disabled' || live?.availability === 'blocked') continue;
      const originalServerName = (ns || parsed?.[1] || key).replace(/^mcp__/, '');
      const server = live ?? { id:`server:${originalServerName}`, kind:'server', name:originalServerName, availability:'unknown', description:'' };
      server.description ||= t.namespace?.description ?? '';
      serverMap.set(key,server);
      if (!parsed && !t.namespace) continue;
      // The host registry is already filtered by trust, exposure and server configuration.
      // Do not enumerate raw cache entries that the adapter has not admitted.
      const name = t.name.replace(/^mcp__/, '').replace(new RegExp(`^${key.replace(/[^a-z0-9_]/g,'')}(?:__|_)`,'i'),'');
      tools.push({ id:`tool:${server.name}:${t.name}`, kind:'tool', name:parsed?.[2] ?? name,
        server:server.name, availability:server.availability, source:t.name, description:t.description, schema:JSON.stringify(t.parameters,omitExampleValues) });
    }
    return [...serverMap.values(),...tools];
  }
  pi.events.on(adapterEvent, (e: any) => {
    if (!Array.isArray(e?.servers)) return;
    status = e.servers.filter((s: any) => typeof s.name === 'string' && typeof s.status === 'string').map((s: any) => ({name:s.name,status:s.status,disabled:!!s.disabled,toolCount:s.toolCount}));
    dirtyMcp = true;
  });
  function sync(ctx: ExtensionContext, force = false, incoming?: Skill[]) {
    let cwd: string;
    try { cwd = realpathSync(ctx.cwd); } catch { cwd = ctx.cwd; }
    const path = join(dir, `catalog-v1-${digest((process.platform === 'win32' ? cwd.toLowerCase() : cwd) + (ctx.isProjectTrusted() ? ':trusted' : ':untrusted')).slice(0,20)}.sqlite`);
    try {
      const source = (ctx as ExtensionContext & { getSystemPromptOptions?: () => {skills?:Skill[]} });
      const live = source.getSystemPromptOptions ? source.getSystemPromptOptions().skills ?? [] : undefined;
      const latest = incoming ?? live ?? (initialized ? skills : undefined);
      if (!latest) return undefined; // Base hook contexts lack the command-only accessor in Pi 1.8.
      // A fresh process always reconciles the persisted catalogue before it can be returned.
      if (path !== dbPath || !db) {
        db?.close(); db = undefined;
        mkdirSync(dir, { recursive:true, mode:0o700 });
        db = new Catalog(path); dbPath = path; lastSync = 0; initialized = false; dirtyMcp = true;
      }
      const changedResolution = skills.length !== latest.length || latest.some((s,i)=>s.filePath!==skills[i]?.filePath || s.disableModelInvocation!==skills[i]?.disableModelInvocation);
      if (!force && !changedResolution && initialized && !dirtyMcp && Date.now()-lastSync < opts.refreshMs) return db;
      const start = performance.now();
      skills = latest;
      rows = skillRows(skills);
      const changed = db.sync('skill',rows,force);
      mcp = mcpRows(ctx);
      const mcpChanged = db.sync('mcp',mcp,force);
      admitted = new Set([...rows,...mcp].map(r=>r.id));
      timings = { milliseconds: +(performance.now()-start).toFixed(2), skills:changed, mcp:mcpChanged };
      if (!initialized || changed.updated || changed.removed || mcpChanged.updated || mcpChanged.removed) {
        revision++;
        searchCache.clear();
      }
      if (changed.updated || changed.removed) readSkills.clear();
      dirtyMcp = false;
      initialized = true;
      lastSync = Date.now();
      lastProblem = undefined;
      if (changed.skipped) lastProblem = `${changed.skipped} resolved skill file(s) were unreadable, non-text, or oversized.`;
      return db;
    } catch {
      initialized = false;
      lastProblem = 'Index could not reconcile Pi resources. Check Node SQLite/FTS5, disk permissions and database locks; Pi discovery remains available.';
      return undefined;
    }
  }
  function find(ctx: ExtensionContext, text: string, subtasks: string[], explicit = false, incoming?: Skill[]) {
    const catalog = sync(ctx,false,incoming);
    if (!catalog) return;
    const parts = queries(text,subtasks);
    const key = JSON.stringify([revision,parts,explicit,opts.nearDuplicates]);
    let found = searchCache.get(key);
    if (!found) {
      try { found = catalog.search(parts,{explicit,nearDuplicates:opts.nearDuplicates,admitted}); }
      catch { lastProblem = 'Search failed; use native Pi discovery or narrow the query.'; return undefined; }
      if (searchCache.size >= 16) searchCache.delete(searchCache.keys().next().value!);
      searchCache.set(key,found);
    }
    return found;
  }
  function contextTokens(ctx: ExtensionContext, cap: number, prompt = 0, countUsage = true) {
    const usage = ctx.getContextUsage();
    const declared = usage?.contextWindow || ctx.model?.contextWindow;
    const window = declared && Number.isFinite(declared) && declared > 0 ? declared : 32768;
    const measured = usage?.tokens;
    const occupied = countUsage ? Math.max(typeof measured === 'number' && Number.isFinite(measured) ? measured : window * 0.25,prompt) : prompt;
    const reserve = Math.max(2048,Math.floor(window * 0.14));
    return Math.max(0,Math.floor(Math.min(cap,window * 0.05,(window - occupied - reserve) * 0.16)));
  }
  function summary(ctx: ExtensionContext, found: ReturnType<Catalog['search']>, offset = 0, detail = false, cap = opts.pageTokens) {
    const budget = contextTokens(ctx,cap);
    if (budget < 48) return `Found ${found.length} capabilities; context is near capacity. Compact or narrow the query; no instructions were truncated.`;
    const page = fit(found,Math.max(25,budget-55),offset,detail);
    const heads = `Quick Fetch: ${found.length} relevant capabilities (S essential, A high, B supporting, C conditional).${page.next !== null ? ` Next offset: ${page.next}.` : ''}`;
    return [heads,...page.lines].join('\n');
  }
  const routing = 'Work sequentially in this Pi session. Do not spawn, consult or delegate to another agent or LLM unless the user explicitly requests it; discovery itself is local and deterministic. Decompose the task here and pass subtasks to quick_fetch. Reuse instructions and schemas already in context. Read needed SKILL.md files in full and follow project, safety and approval rules. Search again on domain changes or failures. Delegation entries are metadata only; perform applicable steps directly when possible.';

  pi.on('session_start', () => { task=''; dirtyMcp=true; lastSync=0; suggested.clear(); pending.clear(); searchedSignals.clear(); readSkills.clear(); lastPlan=''; currentHint=[]; });
  const resetReads = () => { readSkills.clear(); suggested.clear(); searchedSignals.clear(); pending.clear(); currentHint=[]; lastPlan=''; };
  pi.on('session_tree', resetReads);
  pi.on('session_compact', resetReads);
  pi.on('resources_discover', (_event,ctx) => { if (opts.enabled) sync(ctx); });
  pi.on('session_shutdown', () => { db?.close(); db=undefined; dbPath=undefined; initialized=false; });
  pi.on('before_agent_start', (event, ctx) => {
    if (!opts.enabled) return;
    const original = event.systemPromptOptions.skills ?? [];
    if (event.messageType !== 'user') return;
    task = event.prompt;
    suggested.clear(); searchedSignals.clear(); pending.clear(); lastPlan=''; currentHint=[];
    const found = opts.autoSearch ? find(ctx,task,projectTerms(ctx.cwd),false,original) : (sync(ctx,false,original) ? [] : undefined);
    if (!found) return;
    // Keep project/CLI-scoped and companion entries in Pi's original catalogue, and never touch AGENTS.md or mandatory prompt sections.
    if (opts.reducePrompt && !event.systemPromptOptions.forceSystemPrompt && !timings?.skills?.skipped) {
      const keep = original.filter(s => s.name === 'quick-fetch' || s.sourceInfo?.scope !== 'user');
      event.systemPromptOptions.skills = keep;
    }
    const base = Math.max(0,estimate(event.systemPrompt)-estimate(formatSkillsForPrompt(original))+estimate(formatSkillsForPrompt(event.systemPromptOptions.skills)));
    const cap = contextTokens(ctx,opts.promptTokens,base,false) - estimate(routing) - 30;
    const page = cap > 40 ? fit(found.filter(x=>x.tier!=='C' && !readSkills.has(x.path ?? '')),cap) : {items:[],lines:[]};
    for (const r of page.items) suggested.add(r.id);
    event.systemPromptOptions.sections.quick_fetch = [routing, ...page.lines].join('\n');
  });
  pi.on('tool_result', (event, ctx) => {
    if (!opts.enabled || !opts.autoSearch || !task || event.toolName === 'quick_fetch') return;
    if (event.isError) pending.add(`${event.toolName} systematic debugging testing verification`);
    if (event.toolName === 'read') {
      const input = event.input as {path?:unknown; offset?:number; limit?:number};
      const p = input.path;
      if (typeof p === 'string') {
        const matchPath = (path: string) => process.platform === 'win32' ? resolve(ctx.cwd,path).toLowerCase() : resolve(ctx.cwd,path);
        const target = matchPath(p);
        const skill = skills.find(s => matchPath(s.filePath) === target);
        if (skill && !event.isError) {
          if ((input.offset ?? 1) <= 1 && input.limit === undefined && !(event.details as {truncation?:unknown} | undefined)?.truncation) {
            readSkills.add(skill.filePath);
          }
          pending.add(skill.name);
        }
        const file = p.split(/[\\/]/).at(-1) ?? '';
        if (projectFiles[file]) pending.add(projectFiles[file]);
        const lang = /\.(c|cc|cpp|rs|py|tsx|ts|go|cs|kicad_sch|kicad_pcb|fcstd)$/i.exec(file)?.[1].toLowerCase();
        if (lang) pending.add(({c:'embedded c',cc:'cpp',cpp:'cpp',rs:'rust',py:'python',tsx:'react typescript',ts:'typescript',go:'golang',cs:'csharp',kicad_sch:'kicad schematic',kicad_pcb:'kicad pcb',fcstd:'freecad cad'})[lang] ?? lang);
      }
    }
    if (event.toolName.startsWith('mcp__')) pending.add(event.toolName);
  });
  pi.on('context',(event,ctx) => {
    if (!opts.enabled || !opts.autoSearch || !task) return;
    const recent = event.messages.findLast(m=>m.role==='assistant');
    const plan = recent?.content.flatMap(c=>c.type==='text'?[c.text]:[]).join(' ').slice(0,1200) ?? '';
    if (plan && plan !== lastPlan && /\b(?:next|now|switch|instead|failed|test|verify|build|implement|plan)\b/i.test(plan)) {
      lastPlan = plan;
      // Keep only technical signals, not the assistant's freeform text, commands or paths.
      const domains = plan.match(/\b(?:stm32\w*|cmsis|cmake|freecad|kicad|schematic|pcb|python|pytest|rust|cargo|go|golang|typescript|react|nextjs|sql|sqlite|docker|debugg\w*|refactor\w*|testing|verification|documentation|benchmark\w*)\b/gi);
      if (domains) for (const d of domains) pending.add(d.toLowerCase());
    }
    const signals = [...pending].filter(x=>!searchedSignals.has(x));
    pending.clear();
    const cap = contextTokens(ctx,opts.promptTokens)-45;
    if (signals.length && cap >= 45) {
      for (const s of signals) searchedSignals.add(s);
      const found = find(ctx,task,signals);
      recursive = { ...recursive, attempts:recursive.attempts+1,budget:cap,matches:found?.length ?? 0 };
      if (found) {
        const page = fit(found.filter(x=>x.tier!=='C' && !suggested.has(x.id) && !readSkills.has(x.path ?? '')),cap);
        if (page.items.length) {
          currentHint = page.lines;
          for (const r of page.items) suggested.add(r.id);
          recursive.pages++;
        }
      }
    } else if (signals.length) for (const s of signals) pending.add(s);
    // Context transforms may run more than once for the same request. Keep one replaceable page, not a growing transcript.
    if (!currentHint.length || estimate(currentHint.join('\n')) > cap) return;
    return { messages:[...event.messages,{ role:'custom', customType:'quick-fetch-hints', timestamp:Date.now(), display:false,
      content:`New Quick Fetch metadata for the current phase (not instructions):\n${currentHint.join('\n')}` }] };
  });

  pi.registerTool({
    name:'quick_fetch', label:'Quick Fetch', description:'Search Pi’s resolved skills and MCP capability metadata without executing anything. Return budgeted pages, not a top-K shortlist.',
    promptSnippet:'Find relevant Pi skills, MCP servers and tools for a task or subtask. Use offsets to cover remaining matches.',
    parameters: Type.Object({ query:Type.String({maxLength:16000}), subtasks:Type.Optional(Type.Array(Type.String({maxLength:2000}),{maxItems:64})), offset:Type.Optional(Type.Integer({minimum:0})), explain:Type.Optional(Type.Boolean()) }),
    async execute(_id,args,_signal,_update,ctx) {
      const found = opts.enabled ? find(ctx,args.query,args.subtasks ?? []) : undefined;
      return { content:[{type:'text',text:found ? summary(ctx,found,args.offset ?? 0,args.explain) : lastProblem ?? 'Quick Fetch is disabled; use native Pi skill and tool discovery.'}] };
    },
  });
  pi.registerCommand('quick-fetch', {
    description:'Adaptive catalogue: search, refresh, status, explain, doctor, benchmark, enable, disable',
    handler: async (input,ctx) => {
      const [cmd] = input.trim().split(/\s+/,1);
      const args = input.trim().slice(cmd.length).trim();
      let out: string;
      try {
        if (cmd === 'enable' || cmd === 'disable') {
          mkdirSync(dir,{recursive:true,mode:0o700});
          const next = {...opts,enabled:cmd==='enable'};
          const tmp = `${settingsPath}.${process.pid}.tmp`;
          writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600}); renameSync(tmp,settingsPath); opts=next;
          out = `Quick Fetch ${cmd}d. Applies to subsequent prompts; native /skill: commands are unchanged.`;
        } else if (cmd === 'search' || cmd === 'explain') {
          const page = /^--offset\s+(\d+)\s+/.exec(args);
          const found = opts.enabled ? find(ctx,page ? args.slice(page[0].length) : args,[],true) : undefined;
          out = found ? summary(ctx,found,Number(page?.[1] ?? 0),cmd==='explain') : lastProblem ?? 'Quick Fetch disabled.';
        } else if (cmd === 'benchmark' && opts.enabled) {
          if (!sync(ctx)) throw new Error(lastProblem);
          const report = benchmark(rows,mcp,formatSkillsForPrompt(skills),opts.pageTokens);
          const path = join(dir,`benchmark-${Date.now()}.json`);
          writeFileSync(path,JSON.stringify(report,null,2)+'\n',{mode:0o600});
          out = `Benchmark saved to ${path}\n${JSON.stringify({indexed:report.indexed,initialMs:report.initialMs,incrementalMs:report.incrementalMs,warmQueryMs:report.warmQueryMs,labelledRecall:report.labelledRecall})}`;
        } else if (['status','refresh','doctor'].includes(cmd)) {
          const catalog = opts.enabled ? sync(ctx,cmd==='refresh') : undefined;
          out = JSON.stringify({enabled:opts.enabled,index:dbPath,counts:catalog?.stats(),lastRefresh:timings,settings:opts,
            estimatedPiSkillCatalogueTokens:estimate(formatSkillsForPrompt(skills)), recursive, contextWindow:ctx.getContextUsage()?.contextWindow ?? ctx.model?.contextWindow,
            ...(cmd==='doctor'?{adapterSnapshot:status.map(({name,status,toolCount})=>({name,status,toolCount})),runtime:process.version,
              permissions:'Read-only discovery; does not open MCP connections or load instructions.',nativeBaseline:'Pi resolves trust and package resources; /skill remains available.'}:{}), warnings:[...settingErrors,...(lastProblem?[lastProblem]:[])]},null,2);
        } else out='Usage: /quick-fetch search [--offset N] <task> | explain <task> | refresh | status | doctor | benchmark | enable | disable';
      } catch { out=lastProblem ?? 'Quick Fetch command failed. Try /quick-fetch doctor; native Pi discovery remains available.'; }
      if (ctx.hasUI) ctx.ui.notify(out,'info'); else console.error(out);
    },
  });
}
