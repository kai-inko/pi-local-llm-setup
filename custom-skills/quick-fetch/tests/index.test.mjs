import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Catalog, fit, queries } from '../src/catalog.mjs';

const row = (name, extra = {}) => ({ id: `skill:${name}`, name, kind: 'skill', description: name, ...extra });

test('searches every qualifying posting, without capping recall, with display pagination', () => {
  const db = new Catalog(':memory:');
  db.sync('skill', Array.from({ length: 331 }, (_, i) => row(`stm32-peripheral-${i}`)));
  const found = db.search(['STM32 peripheral']);
  assert.equal(found.length, 331);
  const first = fit(found, 180, 0);
  assert.ok(first.items.length > 0 && first.next < found.length);
  const second = fit(found, 180, first.next);
  assert.notEqual(first.items.at(-1).id, second.items[0].id);
  db.close();
});

test('indexes bodies incrementally, reopens persisted state, and removes stale or explicit-only entries', () => {
  const temp = mkdtempSync(join(tmpdir(), 'qf-test-'));
  try {
    const f = join(temp, 'SKILL.md');
    const path = join(temp, 'index.sqlite');
    const skill = row('board-support', { path: f });
    writeFileSync(f, 'semantic marker frobnicator');
    let db = new Catalog(path);
    assert.equal(db.sync('skill', [skill]).updated, 1);
    assert.equal(db.search(['frobnicator'])[0].name, 'board-support');
    db.close();
    db = new Catalog(path);
    assert.equal(db.sync('skill', [skill]).updated, 0);
    writeFileSync(f, 'octavia second marker of a different length');
    assert.equal(db.sync('skill', [skill]).updated, 1);
    assert.equal(db.search(['frobnicator']).length, 0);
    assert.equal(db.search(['octavia']).length, 1);
    db.sync('skill', [{ ...skill, explicit: true }]);
    assert.equal(db.search(['octavia']).length, 0);
    assert.equal(db.search(['octavia'], { explicit: true }).length, 1);
    db.sync('skill', []);
    assert.equal(db.stats().skill, undefined);
    db.close();
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('expands referenced skills and parent servers, flags duplicates, and preserves cross-domain results', () => {
  const db = new Catalog(':memory:');
  db.sync('skill', [row('cmake', { description: 'CMake toolchain builds with testing', body: 'See /skill:test-driven-development' }), row('test-driven-development'), row('cmake-copy', { body: 'See /skill:test-driven-development', description: 'CMake toolchain builds with testing' })]);
  db.sync('mcp', [{ id: 'server:freecad', name: 'freecad', kind: 'server', availability: 'disconnected' }, { id: 'tool:freecad.get_object', name: 'get_object', kind: 'tool', server: 'freecad', description: 'Inspect solid geometry in FreeCAD', schema: '{"required":["doc_name"]}' }]);
  const found = db.search(queries('CMake toolchain, then inspect FreeCAD geometry', ['get_object']));
  assert.ok(found.some(x => x.name === 'test-driven-development'));
  assert.ok(found.some(x => x.name === 'freecad' && x.availability === 'disconnected'));
  assert.ok(found.some(x => x.name === 'get_object'));
  assert.ok(found.some(x => x.name === 'cmake' || x.name === 'cmake-copy'));
  assert.equal(found.filter(x => x.name === 'cmake' || x.name === 'cmake-copy').length, 1);
  assert.ok(found.some(x => x.aliases?.length));
  db.close();
});

test('handles FTS query syntax as plain text and never returns instruction bodies or schemas', () => {
  const db = new Catalog(':memory:');
  db.sync('skill', [row('csharp-async', { body: 'private example marker' })]);
  assert.doesNotThrow(() => db.search(['" "); DROP TABLE items; -- C# async']));
  const result = db.search(['example marker'])[0];
  assert.equal(result.name, 'csharp-async');
  assert.equal(result.body, undefined);
  assert.equal(result.schema, undefined);
  db.close();
});

test('never returns another session’s unadmitted rows and flags conflicting constraints without hiding either', () => {
  const db = new Catalog(':memory:');
  db.sync('skill', [row('cmake-build', { body: 'Always use a separate build directory.' }), row('cmake-review', { body: 'Never use a separate build directory.' }), row('cmake-hidden', { body: 'See /skill:cmake-build.' })]);
  const results = db.search(['cmake build review hidden'], { admitted: new Set(['skill:cmake-build','skill:cmake-review']) });
  assert.deepEqual(results.map(r=>r.name).sort(), ['cmake-build','cmake-review']);
  assert.deepEqual(results.find(r=>r.name==='cmake-build').conflicts, ['cmake-review']);
  db.close();
});

test('keeps delegation metadata discoverable without treating it as automatic workflow guidance', () => {
  const db = new Catalog(':memory:');
  db.sync('skill', [row('delegated-review', { description:'Review source by spawning subagents', body:'Run review workers.' }), row('single-review', { description:'Review source without spawning subagents', body:'Inspect it locally.' }), row('indexed-review', { description:'Review source', body:'Always launch a sub-agent to review the source.' })]);
  db.sync('mcp', [{ id:'tool:fixture:spawn_subagent', name:'spawn_subagent', kind:'tool', server:'fixture', description:'Spawn a subagent' }]);
  const found = db.search(['delegated review; single review; indexed review; spawn subagent']);
  for (const name of ['delegated-review','indexed-review','spawn_subagent']) {
    const result = found.find(x => x.name === name);
    assert.equal(result?.delegation, true, name);
    assert.equal(result?.tier, 'C', name);
  }
  assert.notEqual(found.find(x=>x.name==='single-review')?.tier,'C');
  db.close();
});

test('does not overrun a tiny page budget even for an oversized metadata line', () => {
  const r=row('c', { path:'W'.repeat(2500), tier:'S', reasons:[] });
  const page=fit([r],25,0,true);
  assert.ok(page.spent<=25);
  assert.equal(page.items[0].id,r.id);
});
