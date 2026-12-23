import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { addDays, buildRows, changeDay, emptyState, merge, parseState, serialize, setStart, summarize } from '../core.js';
import { nextVersion } from '../scripts/bump.js';
import { syncOnce } from '../github.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('colunas e médias iguais às do Excel, contadas até hoje', () => {
  let s = emptyState();
  s = changeDay(s, '2026-12-22', 'myp', 2);
  s = changeDay(s, '2026-12-22', 'eu', 1);
  s = changeDay(s, '2026-12-24', 'eu', 3);
  const rows = buildRows(s, '2026-12-25');
  assert.deepEqual(rows.map((r) => [r.total, r.totMyp, r.totEu, r.times]), [[3, 2, 1, 1], [0, 2, 1, 0], [3, 2, 4, 1], [0, 2, 4, 0]]);
  const sum = summarize(rows);
  assert.deepEqual([sum.tripsPerTime, sum.timesPerDay, sum.tripsPerDay], [3, 0.5, 1.5]);
  assert.equal(summarize(buildRows(emptyState(), '2026-12-23')).tripsPerTime, null);
});

test('datas atravessam meses, anos e mudança de hora', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-27', 2), '2027-03-29');
  assert.equal(buildRows(emptyState(), '2027-12-22').length, 366);
});

test('nunca desce abaixo de zero e não esconde registos anteriores ao início', () => {
  const s = changeDay(emptyState(), '2026-12-22', 'eu', 1);
  assert.equal(changeDay(emptyState(), '2026-12-22', 'eu', -1).days['2026-12-22'], undefined);
  assert.equal(buildRows(setStart(s, '2026-12-24'), '2026-12-25').length, 4);
});

test('a junção fica com o mais recente de cada dia, em qualquer ordem', () => {
  const a = changeDay(changeDay(emptyState(), '2026-12-22', 'eu', 1, 10), '2026-12-23', 'eu', 1, 50);
  const b = changeDay(changeDay(emptyState(), '2026-12-22', 'eu', 4, 20), '2026-12-24', 'myp', 1, 5);
  const m = merge(a, b);
  assert.equal(serialize(m), serialize(merge(b, a)));
  assert.equal(m.days['2026-12-22'].eu, 4);
  assert.equal(Object.keys(m.days).length, 3);
  assert.equal(serialize(parseState(JSON.parse(serialize(m)))), serialize(m));
  assert.throws(() => parseState({ foo: 1 }));
});

test('sincronizar junta com o servidor quando outro aparelho grava primeiro', async () => {
  let file = null;
  let sha = 0;
  let conflict = true;
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
    if (!url.includes('/contents/')) return reply(200, { private: true });
    if (method === 'GET') return file ? reply(200, { sha: String(sha), content: btoa(file) }) : reply(404, {});
    if (conflict) {
      conflict = false;
      file = serialize(changeDay(emptyState(), '2026-12-22', 'myp', 2, 1));
      sha++;
      return reply(409, {});
    }
    assert.equal(JSON.parse(body).sha, String(sha));
    file = atob(JSON.parse(body).content);
    sha++;
    return reply(200, {});
  };
  let local = changeDay(emptyState(), '2026-12-23', 'eu', 1, 2);
  await syncOnce({ repo: 'a/b', token: 'x' }, () => local, (s) => { local = s; });
  assert.equal(file, serialize(local));
  assert.deepEqual(Object.keys(local.days).sort(), ['2026-12-22', '2026-12-23']);

  file = 'estragado';
  await assert.rejects(syncOnce({ repo: 'a/b', token: 'x' }, () => local, () => {}), /legível/);
  assert.equal(file, 'estragado');
});

test('versões', () => {
  assert.equal(nextVersion('1.0.8'), '1.0.9');
  assert.equal(nextVersion('1.0.9'), '1.1.0');
  assert.equal(nextVersion('1.9.9'), '2.0.0');
  const { version } = JSON.parse(read('version.json'));
  assert.ok(read('version.js').includes(`'${version}'`));
  assert.ok(read('sw.js').includes(`'${version}'`));
});

test('todos os ficheiros guardados para uso offline existem', () => {
  const list = read('sw.js').match(/FILES = \[([\s\S]*?)\]/)[1].match(/'([^']+)'/g).map((f) => f.slice(1, -1));
  for (const f of list) if (f !== './') assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
});
