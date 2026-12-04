import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';

const stop = new Set('a an the of by to from with for and or in on is be was are do use using need please my our your it this that can could should want as at then also more into over after before how what which all about tool skill server skills tools servers mcp pi task project process feature work'.split(' '));
const synonyms = { cpp: ['cmake', 'cplusplus'], csharp: ['dotnet'], stm32: ['cmsis', 'stm32cube'], kicad: ['pcb', 'schematic'], freecad: ['cad'], pytest: ['python', 'testing'], testing: ['test', 'verification'], nodejs: ['node', 'npm'], troubleshooting: ['debugging'], docs: ['documentation'] };
function tokens(value = '') {
  return String(value).normalize('NFKC').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/c\+\+/g,'cpp').replace(/c#/g,'csharp').replace(/\.net\b/g,'dotnet').match(/[\p{L}\p{N}]+/gu) ?? [];
}
export function words(value = '') {
  return [...new Set(tokens(value).filter(w => !stop.has(w) && (w.length > 1 || w === 'c' || w === 'r')))];
}
const hash = (text) => createHash('sha256').update(text).digest('hex');
const count = (a, b) => a.reduce((n, x) => n + Number(b.has(x)), 0);
const flag = (r) => ({ ...r, explicit: Boolean(r.explicit) });
const tierOrder = { S: 0, A: 1, B: 2, C: 3 };
const norm = (s) => words(s).join(' ');

export function queries(task, given = []) {
  const text = String(task).replace(/```[\s\S]*?```/g, ' ').slice(0,16000);
  const clauses = text.split(/\n+|[;!?]|,\s*(?:then|and|also)\s+|\b(?:then|also|followed by|and)\b/gi);
  const parts = [...given, ...clauses].flatMap(clause => {
    const terms = words(clause);
    return Array.from({length:Math.ceil(terms.length / 36)}, (_,i)=>terms.slice(i*36,(i+1)*36).join(' '));
  });
  return [...new Set(parts)];
}

const delegationAction = /\b(?:spawn|launch|start|dispatch|delegate|coordinate|orchestrate)(?:ing|s|ed)?\b[^.!?\n]{0,65}\b(?:sub[- ]?agents?|parallel agents?|independent (?:llms?|models?))\b/i;
function needsDelegation(src, body) {
  const identifier = String(src.name).replaceAll('_','-');
  if (/(?:^|-)(?:multi-agent|sub-?agents?|agent-orchestration)(?:-|$)/i.test(identifier)) return true;
  const matches = (text) => {
    const hit = delegationAction.exec(text);
    return Boolean(hit && !/\b(?:without|never|avoid|do not|don't|must not|disable)\b/i.test(text.slice(0,hit.index)));
  };
  if (String(src.description ?? '').split(/[.!?\n]/).some(matches)) return true;
  // Only positive directives in the body, not incidental examples or mentions.
  return [...body.matchAll(/^\s*(?:[-*]\s+)?(?:always|must|required:)\s+([^\n]+)/gim)].some(m=>matches(m[1]));
}

function links(body) {
  const skills = [...body.matchAll(/(?:\/skill:|(?:^|[\s`])skill:)([\w-]+)/gim)].map(m => m[1].toLowerCase());
  const files = [...body.matchAll(/\]\(<?([^\s)>#]+)(?:#[^\s)>]*)?>?\)/g)].map(m => m[1]).filter(x => !/^(?:[a-z]+:|\/)/i.test(x));
  for (const ref of files) {
    const name = /(?:^|\/)([\w-]+)\/SKILL\.md$/i.exec(ref)?.[1];
    if (name) skills.push(name.toLowerCase());
  }
  const servers = [...body.matchAll(/\bmcp__([\w-]+?)(?:__|\b)/g)].map(m => m[1].replaceAll('_','-'));
  // Conservative lexical conflict hints: opposite requirements with the same normalized action clause.
  const policy = [...body.matchAll(/(?:^|[.!?\n]\s*|[-*]\s+)(never|do not|must not|always|must)\s+([^.!?\r\n]{8,110})/gim)]
    .map(([,mode,clause]) => [/(?:not|never)/i.test(mode) ? '-' : '+', norm(clause)])
    .filter(([,subject]) => subject.length >= 12);
  return { skills: [...new Set(skills)], files: [...new Set(files)], servers: [...new Set(servers)], policy };
}

export class Catalog {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS items(
        id TEXT PRIMARY KEY, family TEXT NOT NULL, stamp TEXT NOT NULL,
        name TEXT NOT NULL, kind TEXT NOT NULL, description TEXT NOT NULL,
        path TEXT, source TEXT, server TEXT, availability TEXT, explicit INTEGER NOT NULL,
        relations TEXT NOT NULL, fingerprint TEXT NOT NULL, schema TEXT
      );
      CREATE INDEX IF NOT EXISTS items_kind_name ON items(kind,name);
      CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(id UNINDEXED, name, meta, body, tokenize='unicode61 remove_diacritics 2');`);
    this.old = this.db.prepare('SELECT id,stamp FROM items WHERE family=?');
    this.deleteDoc = this.db.prepare('DELETE FROM items WHERE id=?');
    this.deleteFts = this.db.prepare('DELETE FROM search_index WHERE rowid=?');
    this.rowid = this.db.prepare('SELECT rowid FROM items WHERE id=?');
    this.insert = this.db.prepare('INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    this.insertFts = this.db.prepare('INSERT INTO search_index(rowid,id,name,meta,body) VALUES(?,?,?,?,?)');
    this.match = this.db.prepare(`SELECT i.id,i.name,i.kind,i.description,i.path,i.source,i.server,i.availability,i.explicit,i.relations,i.fingerprint,
      bm25(search_index,0,7,3,0.75) AS rank FROM search_index JOIN items i ON i.rowid=search_index.rowid
      WHERE search_index MATCH ? AND (? OR i.explicit=0) ORDER BY rank,i.id`);
    this.related = this.db.prepare('SELECT id,name,kind,description,path,source,server,availability,explicit,relations,fingerprint FROM items WHERE kind=? AND name=? AND (? OR explicit=0)');
  }
  close() { this.db.close(); }
  stats() { return Object.fromEntries(this.db.prepare('SELECT kind, count(*) AS n FROM items GROUP BY kind').all().map(x => [x.kind,x.n])); }
  sync(family, sources, force = false) {
    // Compare against the current on-disk generation under the write lock, not a stale copy from this session.
    this.db.exec('BEGIN IMMEDIATE');
    let updated = 0, removed = 0, skipped = 0;
    try {
      const previous = new Map(this.old.all(family).map(x => [x.id,x.stamp]));
      const seen = new Set();
      const erase = (id) => { const r = this.rowid.get(id); if (r) this.deleteFts.run(r.rowid); this.deleteDoc.run(id); };
      for (const src of sources) {
        if (seen.has(src.id)) continue;
        seen.add(src.id);
        let stamp, body = src.body ?? '';
        try {
          if (src.path) {
            const stat = statSync(src.path, { bigint: true });
            if (!stat.isFile()) throw new Error('Not a regular skill file');
            stamp = hash('4:' + JSON.stringify(src) + `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`);
            if (stat.size > 8_000_000n) throw new Error('Skill file exceeds index safety limit');
          } else stamp = hash('4:' + JSON.stringify(src));
          if (!force && previous.get(src.id) === stamp) continue;
          if (src.path) body = readFileSync(src.path,'utf8');
          if (body.includes('\0')) throw new Error('Not a text document');
        } catch {
          skipped++;
          if (previous.has(src.id)) { erase(src.id); removed++; }
          continue;
        }
        const description = src.description ?? '';
        const rel = { ...links(body), delegation: needsDelegation(src, body) };
        const canonicalBody = body.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/, '').toLowerCase().replace(/\s+/g,' ').trim();
        const fingerprint = canonicalBody ? hash(canonicalBody) : '';
        erase(src.id);
        const row = this.insert.run(src.id, family, stamp, src.name, src.kind, description, src.path ?? null, src.source ?? null,
          src.server ?? null, src.availability ?? null, Number(Boolean(src.explicit)), JSON.stringify(rel), fingerprint, src.schema ?? null);
        const tags = /^tags\s*:\s*(.+)$/im.exec(body)?.[1] ?? '';
        this.insertFts.run(row.lastInsertRowid, src.id, norm(src.name), norm(`${description} ${src.server ?? ''} ${tags}`), tokens(`${body} ${src.schema ?? ''}`).join(' '));
        updated++;
      }
      for (const id of previous.keys()) if (!seen.has(id)) { erase(id); removed++; }
      this.db.exec('COMMIT');
      return { updated, removed, skipped };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  search(parts, { explicit = false, expand = true, nearDuplicates = true, admitted } = {}) {
    const permitted = (row) => !admitted || admitted.has(row.id);
    const all = new Map();
    const parsed = new Map();
    const relationsOf = (r) => {
      if (!parsed.has(r.id)) parsed.set(r.id,JSON.parse(r.relations));
      return parsed.get(r.id);
    };
    const merge = (r, tier, score, reason, subtask) => {
      const delegation = relationsOf(r).delegation === true;
      if (delegation) tier = 'C';
      const old = all.get(r.id);
      if (old) {
        if (tierOrder[tier] < tierOrder[old.tier]) old.tier = tier;
        old.score = Math.max(old.score, score);
        if (!old.reasons.includes(reason)) old.reasons.push(reason);
        if (subtask !== undefined) old.coverage.add(subtask);
      } else all.set(r.id, { ...flag(r), delegation, tier, score, reasons: [reason], coverage: new Set(subtask === undefined ? [] : [subtask]) });
    };
    for (const [subtask, part] of parts.entries()) {
      const terms = words(part);
      if (!terms.length) continue;
      const expansion = [...new Set(terms.flatMap(t => synonyms[t] ?? []))].filter(x => !terms.includes(x));
      const tokens = [...terms, ...expansion].map(t => `"${t}"`);
      const expr = tokens.join(' OR ');
      const narrow = this.match.all(`{name meta}: (${expr})`, Number(explicit)).filter(permitted);
      const byMeta = new Map(narrow.map((r,i) => [r.id, i + 1]));
      const hits = this.match.all(expr, Number(explicit)).filter(permitted);
      const nameTerms = new Set(terms);
      const bestBody = Math.abs(hits.find(r => !byMeta.has(r.id))?.rank ?? 0);
      for (const [i,r] of hits.entries()) {
        const title = words(r.name), nameHits = count(title, nameTerms);
        const metaHits = count(words(`${r.description} ${r.server ?? ''}`), nameTerms);
        const exact = title.length > 0 && nameHits === title.length;
        const density = Math.max(nameHits / Math.max(1,title.length), Math.max(nameHits,metaHits) / terms.length);
        let tier, reason;
        if (exact) [tier,reason] = ['S','exact identifier'];
        else if ((nameHits && density >= 0.5) || metaHits >= Math.max(2, Math.ceil(terms.length * 0.55))) [tier,reason] = ['A','strong name or metadata match'];
        else if (nameHits || metaHits >= 2 || (metaHits && terms.length <= 2)) [tier,reason] = ['B','name or metadata overlap'];
        else if (byMeta.has(r.id) || (bestBody && Math.abs(r.rank) >= bestBody * (terms.length > 3 ? 0.38 : 0.24))) [tier,reason] = ['C',byMeta.has(r.id) ? 'weak or related-domain metadata match' : 'strong relative full-text evidence'];
        else continue;
        const score = (byMeta.has(r.id) ? 1 / (24 + byMeta.get(r.id)) : 0) + 1 / (24 + i + 1) + 0.02 * density + (exact ? 0.03 : 0);
        merge(r,tier,score,reason,subtask);
      }
    }
    if (expand) {
      const seen = new Set();
      const queue = [...all.values()].map(row => ({ row, follow: tierOrder[row.tier] <= 2 }));
      for (const { row, follow } of queue) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const rel = relationsOf(row);
        const attach = (kind, name, reason, recurse) => {
          for (const item of this.related.all(kind,name,Number(explicit)).filter(permitted)) {
            if (item.id === row.id) continue;
            merge(item,'B',row.score * 0.65,reason);
            if (recurse && !seen.has(item.id)) queue.push({ row: item, follow: true });
          }
        };
        if (row.server) attach('server',row.server,`parent of ${row.name}`,false);
        if (follow) {
          for (const n of rel.skills) attach('skill',n,`referenced by ${row.name}`,true);
          for (const n of rel.servers) attach('server',n,`referenced by ${row.name}`,false);
        }
      }
    }
    const result = [...all.values()].sort((a,b) => tierOrder[a.tier]-tierOrder[b.tier] || b.coverage.size-a.coverage.size || b.score-a.score || a.id.localeCompare(b.id));
    const fingerprints = new Map(), descriptions = new Map(), tools = new Map();
    const kept = [];
    const requirements = new Map();
    for (const r of result) {
      if (r.kind === 'tool') {
        const key = norm(r.name);
        const peers = tools.get(key) ?? [];
        for (const peer of peers) if (peer.server !== r.server) { (peer.overlap ??= []).push(r.server); (r.overlap ??= []).push(peer.server); }
        peers.push(r); tools.set(key,peers);
      }
      const desc = norm(r.description);
      const base = norm(r.name).replace(/\b(copy|duplicate|alternate|v\d+)\b/g,'').replace(/\s+/g,' ').trim();
      const key = `${r.delegation}:${base}\n${desc}`;
      if (r.kind === 'skill' && nearDuplicates) {
        const fingerprintKey = `${r.delegation}:${r.fingerprint}`;
        const twin = (r.fingerprint && fingerprints.get(fingerprintKey)) || (desc.length > 20 && descriptions.get(key));
        if (twin) { (twin.aliases ??= []).push({ name:r.name, path:r.path }); continue; }
        if (r.fingerprint) fingerprints.set(fingerprintKey,r);
        if (desc.length > 20) descriptions.set(key,r);
      }
      if (r.kind === 'skill' && r.tier !== 'C') for (const [sign,subject] of relationsOf(r).policy ?? []) {
        const inverse = `${sign === '+' ? '-' : '+'}:${subject}`;
        for (const peer of requirements.get(inverse) ?? []) {
          if (peer.id === r.id) continue;
          (peer.conflicts ??= new Set()).add(r.name);
          (r.conflicts ??= new Set()).add(peer.name);
        }
        const key = `${sign}:${subject}`;
        const matching = requirements.get(key) ?? new Set();
        matching.add(r); requirements.set(key,matching);
      }
      kept.push(r);
    }
    return kept.map(({fingerprint,relations,coverage,conflicts,...r}) => ({...r, related: relationsOf(r), coverage:[...coverage], conflicts: conflicts ? [...conflicts] : []}));
  }
}

export function displayLine(r, detail = false) {
  let s = `${r.tier} ${r.kind} ${r.server ? r.server + '/' : ''}${r.name}${r.availability ? ` [${r.availability}]` : ''}`;
  if (r.delegation) s += ' [delegation: explicit user request only]';
  if (r.path) s += ` — ${r.explicit ? 'explicit only: /skill:' + r.name : r.path}`;
  if (r.overlap?.length) s += ` (also: ${[...new Set(r.overlap)].join(', ')})`;
  if (r.conflicts?.length) s += ` (possible conflict: ${r.conflicts.join(', ')})`;
  if (detail) s += ` — ${r.reasons.join('; ')}${r.aliases?.length ? `; aliases: ${r.aliases.map(x=>x.name).join(', ')}` : ''}`;
  return s.replace(/[\r\n\x00-\x1f\x7f]/g,' ');
}

// Byte/3 is a conservative approximation for common words/paths, not a tokenizer guarantee.
export const estimate = (s) => Math.ceil(Buffer.byteLength(s,'utf8') / 3);
export function fit(results, tokens, offset = 0, detail = false) {
  const items = [], lines = [];
  let spent = 0;
  for (const item of results.slice(offset)) {
    const full = displayLine(item, detail);
    const compact = `${item.tier} ${item.kind} ${item.server ? item.server + '/' : ''}${item.name}${item.delegation ? ' [explicit delegation request only]' : ''} (metadata omitted; increase the page budget)`;
    const line = estimate(full)+1 <= tokens ? full : estimate(compact)+1 <= tokens ? compact : 'One entry exceeds this page budget.';
    const cost = estimate(line) + 1;
    if (spent + cost > tokens) break;
    items.push(item); lines.push(line);
    spent += cost;
  }
  const next = offset + items.length;
  return { items, lines, next: next < results.length ? next : null, spent };
}