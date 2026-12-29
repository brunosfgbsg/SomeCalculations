import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { addDays, addPast, buildRows, byMonth, byWeekday, changeDay, changeTimes, currentWeek, dayTimes, forecast, emptyState, merge, parseState, periods, photoNames, records, serialize, setCover, setFraming, setPhoto, setStart, summarize, upgradeLocal } from '../core.js';
import { nextVersion } from '../scripts/bump.js';
import { buildSheet, buildWorkbook } from '../excel.js';
import { readWorkbook } from '../importar.js';
import { adapt, reframe } from '../photos.js';
import { syncOnce } from '../github.js';
import { deriveKey, newLock, open, seal } from '../vault.js';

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

test('nunca desce abaixo de zero e os registos anteriores ao início passam para outro ano', () => {
  const s = changeDay(emptyState(), '2026-12-22', 'eu', 1);
  assert.equal(changeDay(emptyState(), '2026-12-22', 'eu', -1).days['2026-12-22'], undefined);
  const moved = setStart(s, '2026-12-24');
  assert.equal(buildRows(moved, '2026-12-25').length, 2);
  assert.deepEqual(periods(moved, '2026-12-25').map((p) => p.start), ['2026-01-01', '2026-12-24']);
});

test('os anos anteriores ficam separados e não mexem no atual', () => {
  let s = changeDay(emptyState(), '2026-12-23', 'eu', 2);
  const before = buildRows(s, '2027-01-05');
  s = changeDay(s, '2026-12-21', 'myp', 3);
  s = changeDay(s, '2025-12-22', 'eu', 1);
  s = changeDay(s, '2025-03-01', 'myp', 1);
  s = changeDay(s, '2024-02-01', 'eu', 4);
  const all = periods(s, '2027-01-05');
  // 2023 não tem registos, por isso não aparece. 2026 acaba na véspera do período atual.
  assert.deepEqual(all.map((p) => [p.id, p.start, p.end]), [
    ['2024', '2024-01-01', '2024-12-31'], ['2025', '2025-01-01', '2025-12-31'], ['2026', '2026-01-01', '2026-12-21'], ['atual', '2026-12-22', '2027-01-05'],
  ]);
  assert.deepEqual(buildRows(s, '2027-01-05'), before);
  assert.deepEqual(forecast(buildRows(s, '2027-01-05')), forecast(before));
  const rows = buildRows(s, '2027-01-05', all[1]);
  assert.deepEqual([rows.length, rows.at(-1).totMyp, rows.at(-1).totEu], [365, 1, 1]);
  assert.equal(byMonth(rows).length, 12);
  assert.equal(byMonth(rows).reduce((n, m) => n + m.total, 0), 2);
});

test('importar um Excel junta os anos antigos sem mexer no que já existe', async () => {
  const source = changeTimes(changeDay(changeDay(emptyState(), '2016-01-02', 'myp', 2), '2017-05-01', 'eu', 1), '2017-05-01', 1);
  const old = changeDay(source, '2026-12-23', 'eu', 5);
  const sheets = periods(old, '2026-12-24').map((p) => ({ name: p.name, rows: buildRows(old, '2026-12-24', p) }));
  const list = await readWorkbook(await buildWorkbook(sheets).arrayBuffer());
  assert.equal(list.length, 366 + 365 + 3);
  const mine = changeDay(changeDay(emptyState(), '2016-01-02', 'myp', 1), '2026-12-22', 'eu', 1);
  const { state, added, kept, recent } = addPast(mine, list, 9);
  assert.deepEqual([added, kept, recent], [['2017-05-01'], 1, 1]);
  assert.equal(dayTimes(state.days['2017-05-01']), 2);
  assert.equal(state.days['2016-01-02'].myp, 1);
  assert.equal(state.days['2026-12-23'], undefined);
  assert.equal(addPast(state, list).state, state);
  await assert.rejects(readWorkbook(new ArrayBuffer(40)), /Excel/);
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

test('MyP num telemóvel e Eu no outro, no mesmo dia, ficam os dois', () => {
  const day = '2026-12-23';
  const base = changeDay(emptyState(), day, 'eu', 1, 10);
  const a = changeDay(base, day, 'myp', 1, 20);
  const b = changeDay(base, day, 'eu', 1, 30);
  for (const m of [merge(a, b), merge(b, a)]) assert.deepEqual([m.days[day].myp, m.days[day].eu], [1, 2]);
  const undone = changeDay(a, day, 'myp', -1, 40);
  assert.equal(merge(undone, a).days[day].myp, 0);
});

test('dados da v0.0.1 passam para o formato novo sem perdas', () => {
  const v1 = (days) => ({ schema: 1, start: { value: '2026-12-20', t: 3 }, days });
  const synced = v1({ '2026-12-22': { myp: 1, eu: 1, t: 10 } });
  const local = upgradeLocal(v1({ '2026-12-22': { myp: 2, eu: 1, t: 50 }, '2026-12-23': { myp: 0, eu: 1, t: 60 } }), synced);
  assert.equal(local.start.value, '2026-12-20');
  // O outro telemóvel, já atualizado, mexeu em Eu às 40.
  const other = changeDay(parseState(synced), '2026-12-22', 'eu', 3, 40);
  const m = merge(local, other);
  assert.deepEqual([m.days['2026-12-22'].myp, m.days['2026-12-22'].eu, m.days['2026-12-23'].eu], [2, 4, 1]);
  assert.throws(() => parseState({ schema: 3, days: {} }), /Atualiza/);
});

test('Times segue a regra e pode ser alterado', () => {
  const day = '2026-12-22';
  const times = (s) => dayTimes(s.days[day]);
  let s = changeDay(emptyState(), day, 'eu', 1, 10);
  assert.equal(times(s), 1);
  assert.ok(!serialize(s).includes('times'));
  s = changeTimes(s, day, 1, 20);
  assert.equal(times(s), 2);
  assert.equal(buildRows(s, day)[0].times, 2);
  assert.equal(times(parseState(JSON.parse(serialize(s)))), 2);
  assert.equal(changeTimes(changeTimes(s, day, -1, 30), day, -1, 40).days[day].times, 0);
  assert.equal(times(changeDay(s, day, 'eu', -1, 50)), 0);

  // A v0.0.2 regrava o dia sem Times: quem o tem volta a pô-lo.
  const old = parseState(JSON.parse(serialize(s)));
  Object.assign(old.days[day], { times: 0, tTimes: 0, myp: 3, tMyp: 60 });
  const m = merge(old, s).days[day];
  assert.deepEqual([m.myp, m.eu, m.times], [3, 1, 2]);
});

test('previsão, semana e recordes', () => {
  let s = changeDay(emptyState(), '2026-12-22', 'myp', 2);
  s = changeDay(s, '2026-12-23', 'eu', 1);
  let f = forecast(buildRows(s, '2026-12-23'));
  // 366 dias de 22/12/2026 a 22/12/2027: 1 MyP e 0,5 Eu por dia.
  assert.deepEqual([f.myp, f.eu, f.total, f.times, f.remaining, f.range], [366, 183, 549, 366, 364, null]);
  f = forecast(buildRows(s, '2027-01-10'));
  assert.ok(f.range[0] >= 3 && f.range[0] < f.total && f.range[1] > f.total);
  f = forecast(buildRows(s, '2028-01-10'));
  assert.deepEqual([f.total, f.remaining, f.range], [3, 0, null]);
  assert.deepEqual(byWeekday(buildRows(s, '2026-12-23')), [null, 2, 1, null, null, null, null]);
  const r = records(buildRows(s, '2026-12-24'));
  assert.deepEqual([r.best.key, r.longest, r.current], ['2026-12-22', 2, 2]);
  assert.deepEqual([r.bestMyp.key, r.bestEu.key], ['2026-12-22', '2026-12-23']);
  assert.equal(records(buildRows(emptyState(), '2026-12-24')).bestEu, null);
  assert.equal(records(buildRows(s, '2026-12-25')).current, 0);
});

test('o Excel tem uma linha por dia, com fórmulas e o Times alterado', () => {
  let s = changeDay(emptyState(), '2026-12-22', 'myp', 2);
  s = changeTimes(changeDay(s, '2026-12-23', 'eu', 1), '2026-12-23', 1);
  const xml = buildSheet(buildRows(s, '2026-12-24'));
  assert.ok(xml.includes('<c r="B7" s="3"><v>46378</v></c>'));
  assert.ok(xml.includes('<f>C8+F7</f><v>2</v>'));
  assert.ok(xml.includes('<c r="H8" s="1"><v>2</v></c>'));
  assert.ok(xml.includes('<f>IF(AND(C9=0,D9=0),0,1)</f><v>0</v>'));
  assert.ok(!xml.includes('r="B10"'));
});

test('a capa sincroniza à parte e não altera os dados de quem não a usa', () => {
  const day = '2026-12-22';
  const base = changeDay(emptyState(), day, 'eu', 1, 10);
  assert.ok(!serialize(base).includes('cover'));
  const a = setCover(base, { value: 'abc1', x: .2 }, 20);
  const b = changeDay(base, day, 'myp', 2, 30);
  for (const m of [merge(a, b), merge(b, a)]) assert.deepEqual([m.cover.value, m.cover.x, m.days[day].myp], ['abc1', .2, 2]);
  assert.equal(merge(a, setCover(a, { value: '' }, 40)).cover.value, '');
  assert.equal(serialize(parseState(JSON.parse(serialize(a)))), serialize(a));
  const bad = parseState({ schema: 2, days: {}, cover: { value: '../dados', t: 5 } });
  assert.equal(bad.cover.value, '');
});

test('cada dia tem uma foto, e a mais recente ganha', () => {
  const [d1, d2] = ['2026-12-22', '2026-12-23'];
  const base = changeDay(emptyState(), d1, 'eu', 1, 10);
  assert.ok(!serialize(base).includes('photos'));
  const a = setPhoto(setCover(base, { value: 'c1' }, 11), d1, 'aa', 20);
  const b = setPhoto(setPhoto(base, d1, 'bb', 30), d2, 'cc', 31);
  for (const m of [merge(a, b), merge(b, a)]) assert.deepEqual(photoNames(m), ['capa-c1', 'dia-cc', 'dia-bb']);
  assert.deepEqual(photoNames(merge(b, setPhoto(b, d2, '', 40))), ['dia-bb']);
  assert.equal(serialize(parseState(JSON.parse(serialize(b)))), serialize(b));
  // A v0.0.8 regrava o ficheiro sem as fotos dos dias: quem as tem volta a pô-las.
  const old = { ...changeDay(b, d2, 'myp', 1, 50), photos: {} };
  assert.deepEqual(photoNames(merge(old, b)), ['dia-cc', 'dia-bb']);
  assert.deepEqual(parseState({ schema: 2, days: {}, photos: { [d1]: { value: '../x', t: 1 } } }).photos, {});
});

test('com palavra-passe, no GitHub só fica texto encriptado', async () => {
  let file = null;
  let sha = 0;
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
    if (!url.includes('/contents/')) return reply(200, { private: true });
    if (method === 'GET') return file ? reply(200, { sha: String(sha), content: btoa(file) }) : reply(404, {});
    file = atob(JSON.parse(body).content);
    sha++;
    return reply(200, {});
  };
  const lock = { ...newLock(), iterations: 1000 };
  const cfg = { repo: 'a/b', token: 'x', ...lock, key: await deriveKey('  uma frase longa ', lock) };
  let a = changeDay(emptyState(), '2026-12-23', 'myp', 2, 5);
  await syncOnce(cfg, () => a, (s) => { a = s; });
  assert.ok(!file.includes('myp') && !file.includes('2026-12-23'));
  assert.equal(JSON.parse(file).schema, 3);
  const before = file;
  let b = changeDay(emptyState(), '2026-12-22', 'eu', 1, 6);
  const again = { ...cfg, key: await deriveKey('uma frase longa', lock) };
  await syncOnce(again, () => b, (s) => { b = s; });
  await syncOnce(cfg, () => a, (s) => { a = s; });
  assert.equal(serialize(a), serialize(b));
  assert.notEqual(file, before);

  const saved = file;
  const wrong = { ...cfg, key: await deriveKey('outra frase longa', lock) };
  await assert.rejects(syncOnce(wrong, () => a, () => {}), /palavra-passe/);
  await assert.rejects(syncOnce({ repo: 'a/b', token: 'x' }, () => a, () => {}), /palavra-passe/);
  assert.equal(file, saved);
  file = serialize(a);
  await assert.rejects(syncOnce(cfg, () => a, () => {}), /não está encriptado/);

  const photo = await seal(cfg.key, 'dia-a', new Uint8Array([1, 2, 3]));
  assert.deepEqual([...new Uint8Array(await open(cfg.key, 'dia-a', photo))], [1, 2, 3]);
  await assert.rejects(open(cfg.key, 'dia-b', photo));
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

test('a capa adapta-se a ecrãs largos e ao alto sem mudar nos telemóveis', () => {
  const cover = { x: .47, y: .62, zoom: 1.4 };
  const photo = { nw: 1600, nh: 1067 };
  assert.deepEqual(adapt(cover, { w: 390, h: 224, ...photo }), cover);
  assert.deepEqual(adapt(cover, { w: 466, h: 224, ...photo }), cover);
  // Larga: o topo do que se vê é o topo do que se escolheu.
  const topOf = ({ y, zoom }, w, h) => y * (photo.nh - h / (Math.max(w / photo.nw, h / photo.nh) * zoom));
  const wide = adapt(cover, { w: 669, h: 296, ...photo });
  assert.ok(Math.abs(topOf(wide, 669, 296) - topOf(cover, 390, 224)) < 1e-6);
  // Ao alto: vê-se a altura toda da foto.
  const tall = adapt(cover, { w: 437, h: 575, ...photo });
  assert.equal(tall.zoom, 1);
  assert.ok(tall.x > .4 && tall.x < .55);
});

test('o enquadramento da foto do dia sincroniza e resiste a uma versão que não o conhece', () => {
  const base = setPhoto(changeDay(emptyState(), '2026-12-22', 'eu', 1, 1), '2026-12-22', 'abc', 10);
  const a = setFraming(base, '2026-12-22', { x: .5, y: .9, zoom: .8 }, 20);
  assert.deepEqual(merge(base, a).photos, a.photos);
  assert.equal(serialize(parseState(JSON.parse(serialize(a)))), serialize(a));
  assert.ok(!serialize(base).includes('zoom'));
  const stripped = structuredClone(a);
  stripped.photos['2026-12-22'] = { value: 'abc', t: 20 };
  assert.equal(serialize(merge(stripped, a)), serialize(merge(a, stripped)));
  assert.deepEqual(merge(stripped, a).photos, a.photos);
  assert.deepEqual(setPhoto(a, '2026-12-22', 'novo', 30).photos['2026-12-22'], { value: 'novo', t: 30 });
});

test('arrastar e aproximar nunca foge da moldura', () => {
  const start = { x: .5, y: .5, zoom: 1 };
  // Foto ao alto, 3:4: arrastar para cima mostra o fundo; de lado não há nada por mostrar.
  assert.deepEqual(reframe(start, .75, 1, .5, -9), { x: .5, y: 1, zoom: 1 });
  assert.deepEqual(reframe(start, .75, 0), { x: .5, y: .5, zoom: .75 });
  const near = reframe(reframe(start, .75, 2), .75, 1);
  assert.ok(Math.abs(near.y - .5) < 1e-9);
});

test('a semana atual vai de segunda a domingo e atravessa o ano', () => {
  let s = changeDay(emptyState(), '2026-12-27', 'eu', 9);
  s = changeDay(changeDay(s, '2026-12-28', 'eu', 2), '2027-01-01', 'myp', 1);
  const week = currentWeek(buildRows(s, '2027-01-01'));
  assert.deepEqual([week[0].key, week[6].key], ['2026-12-28', '2027-01-03']);
  assert.deepEqual(week.map((d) => d.total), [2, 0, 0, 0, 1, null, null]);
  // O período começou a uma terça: a segunda dessa semana fica sem dados.
  assert.deepEqual(currentWeek(buildRows(emptyState(), '2026-12-23')).map((d) => d.total), [null, 0, 0, null, null, null, null]);
  assert.equal(currentWeek(buildRows(s, '2026-12-27'))[6].total, 9);
});
