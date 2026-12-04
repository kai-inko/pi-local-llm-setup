import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Catalog, estimate, fit, queries } from './catalog.mjs';

const tasks = [
  ['full-stack React Next.js REST API security and testing', ['vercel-react-best-practices','api-design','security-and-hardening','test-driven-development']],
  ['repository architecture blueprint and dependency impact analysis GitNexus', ['architecture-blueprint-generator','gitnexus-impact-analysis','gitnexus']],
  ['diagnose regression: systematic debugging; verification before completion', ['systematic-debugging','verification-before-completion']],
  ['STM32F411 Black Pill bare metal CMSIS; C++ CMake toolchain; embedded testing', ['stm32f411-blackpill','stm32-baremetal','cmake','embedded-testing-patterns']],
  ['Python asyncio typed API error handling; pytest test driven development', ['python-pro','test-driven-development']],
  ['KiCad schematic PCB edit outline design; FreeCAD create_object and edit_object CAD solid', ['kicad-mixelpixx','create_schematic','add_board_outline','freecad','create_object','edit_object']],
  ['technical documentation architecture blueprint and glossary domain modeling; changelog release notes', ['architecture-blueprint-generator','domain-modeling','changelog-generator']],
];
const ms = (n) => +n.toFixed(2);
const quantile = (xs,p) => ms([...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1]);

export function benchmark(skills, mcp, baseline, pageTokens) {
  const temp = mkdtempSync(join(tmpdir(),'pi-qf-bench-'));
  const file = join(temp,'benchmark.sqlite');
  const cpu = process.cpuUsage(), rss = process.memoryUsage().rss;
  let db;
  try {
    db = new Catalog(file);
    let tick = performance.now();
    db.sync('skill',skills); db.sync('mcp',mcp);
    const initialMs = ms(performance.now()-tick);
    tick = performance.now();
    const unchanged = [db.sync('skill',skills),db.sync('mcp',mcp)];
    const incrementalMs = ms(performance.now()-tick);
    const indexed = db.stats();
    db.close(); db = undefined;
    const indexBytes = statSync(file).size;
    db = new Catalog(file);
    tick = performance.now();
    db.search(queries(tasks[0][0]));
    const reopenedFirstQueryMs = ms(performance.now()-tick);
    const times = [];
    const fixtures = tasks.map(([query, expected]) => {
      let found;
      for (let i=0;i<5;i++) {
        tick = performance.now(); found = db.search(queries(query)); times.push(performance.now()-tick);
      }
      const strong = found.filter(x=>x.tier==='S'||x.tier==='A');
      const hits = expected.filter(name=>found.some(x=>x.name===name||x.aliases?.some(a=>a.name===name)));
      const strongHits = expected.filter(name=>strong.some(x=>x.name===name||x.aliases?.some(a=>a.name===name)));
      const actionable = new Set([...skills,...mcp].filter(x=>!x.explicit).map(x=>x.name));
      const page = fit(found,pageTokens);
      return { query, expected, absentFromCatalog: expected.filter(x=>!actionable.has(x)), hits, strongHits, candidates:found.length, strong:strong.length,
        knownLabelPrecisionStrong: strong.length ? ms(strongHits.length/strong.length) : null,
        estimatedFirstPageTokens: estimate(page.lines.join('\n')), duplicatesCollapsed:found.reduce((n,x)=>n+(x.aliases?.length??0),0) };
    });
    const expectedCount = fixtures.reduce((n,x)=>n+x.expected.length,0), foundCount = fixtures.reduce((n,x)=>n+x.hits.length,0);
    const used = process.cpuUsage(cpu);
    return { indexed, initialMs, incrementalMs, unchanged, indexBytes, reopenedFirstQueryMs, warmQueryMs:{ p50:quantile(times,0.5),p95:quantile(times,0.95) },
      baselinePiSkillListingEstimatedTokens:estimate(baseline), pageBudgetEstimatedTokens:pageTokens,
      cpuMs:{user:ms(used.user/1000),system:ms(used.system/1000)}, rssMiB:{before:ms(rss/2**20),after:ms(process.memoryUsage().rss/2**20), processPeak:ms(process.resourceUsage().maxRSS/1024)},
      labelledRecall:{ found:foundCount, expected:expectedCount }, fixtures,
      method:'Seven fixed non-exhaustive relevance fixtures. Strong precision is labelled hits / all S+A candidates (a lower-bound proxy, not human judgement). Reopened query may have warm OS cache. Token counts estimate UTF-8 bytes/3. No model, network, or operational MCP tools used.' };
  } finally { db?.close(); rmSync(temp,{ recursive:true,force:true }); }
}
