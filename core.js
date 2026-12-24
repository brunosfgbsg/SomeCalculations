// Lógica pura: datas, cálculos e junção de dados. Sem DOM nem rede.
export const DEFAULT_START = '2026-12-22';
export const TARGET = '2027-12-22';
export const MAX_COUNT = 99;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');

export const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromKey = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};
export const isDateKey = (key) => DATE_RE.test(key) && toKey(fromKey(key)) === key;
export const addDays = (key, n) => {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
};

export const SCHEMA = 2;
const NO_COVER = { value: '', x: .5, y: .5, zoom: 1, t: 0 };
export const emptyState = () => ({ schema: SCHEMA, start: { value: DEFAULT_START, t: 0 }, cover: NO_COVER, days: {} });

const count = (v) => (Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : 0);
const between = (v, min, max, other) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : other);
const stamp = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

// Aceita qualquer JSON e devolve um estado válido, ou lança erro se não for nosso.
// No formato 1 (v0.0.1) cada dia tinha uma só hora, que passa a valer para MyP e Eu.
export function parseState(raw) {
  if (raw?.schema > SCHEMA) throw new Error('Os dados são de uma versão mais recente. Atualiza a app.');
  if (![1, SCHEMA].includes(raw?.schema) || typeof raw.days !== 'object' || !raw.days) {
    throw new Error('O ficheiro de dados não está legível. Não lhe mexi.');
  }
  const state = emptyState();
  if (raw.start && isDateKey(String(raw.start.value))) {
    state.start = { value: raw.start.value, t: stamp(raw.start.t) };
  }
  // O valor é o nome do ficheiro da foto, por isso só aceita letras e números.
  if (raw.cover && /^[a-z0-9]{0,40}$/.test(raw.cover.value)) {
    const { value, x, y, zoom, t } = raw.cover;
    state.cover = { value, x: between(x, 0, 1, .5), y: between(y, 0, 1, .5), zoom: between(zoom, 1, 3, 1), t: stamp(t) };
  }
  for (const [key, day] of Object.entries(raw.days)) {
    if (isDateKey(key) && day && typeof day === 'object') {
      state.days[key] = {
        myp: count(day.myp),
        eu: count(day.eu),
        tMyp: stamp(day.tMyp ?? day.t),
        tEu: stamp(day.tEu ?? day.t),
        times: count(day.times),
        tTimes: stamp(day.tTimes),
      };
    }
  }
  return state;
}

// Lê os dados do telemóvel. Se vierem do formato 1, compara com a última sincronização para saber
// qual dos dois números mudou, e assim não dar ao outro uma hora que não é a dele.
export function upgradeLocal(raw, syncedRaw) {
  const state = parseState(raw);
  if (raw.schema !== 1) return state;
  const base = syncedRaw ? parseState(syncedRaw) : emptyState();
  for (const [key, day] of Object.entries(state.days)) {
    const before = getDay(base, key);
    if (day.myp === before.myp) day.tMyp = before.tMyp;
    if (day.eu === before.eu) day.tEu = before.tEu;
  }
  return state;
}

// Texto sempre igual para os mesmos dados, para se poder comparar.
export function serialize(state) {
  const days = {};
  for (const key of Object.keys(state.days).sort()) {
    const { myp, eu, tMyp, tEu, times, tTimes } = state.days[key];
    // Times só vai no ficheiro se alguém lhe mexeu, para a v0.0.2 continuar a ver os mesmos dados.
    days[key] = { myp, eu, tMyp, tEu, ...(tTimes && { times, tTimes }) };
  }
  const { value, x, y, zoom, t } = state.cover;
  return JSON.stringify({
    schema: SCHEMA,
    start: { value: state.start.value, t: state.start.t },
    ...(t && { cover: { value, x, y, zoom, t } }),
    days,
  }, null, 1);
}

// Ganha a alteração mais recente. O desempate é fixo para que dois aparelhos cheguem ao mesmo resultado.
const newer = (a, b) => (a.t !== b.t ? (a.t > b.t ? a : b) : a.value >= b.value ? a : b);

// MyP, Eu e Times são independentes: mexer num nunca apaga os outros.
export function merge(a, b) {
  const out = emptyState();
  out.start = newer(a.start, b.start);
  out.cover = newer(a.cover, b.cover);
  for (const key of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) {
    const x = getDay(a, key);
    const y = getDay(b, key);
    const myp = newer({ value: x.myp, t: x.tMyp }, { value: y.myp, t: y.tMyp });
    const eu = newer({ value: x.eu, t: x.tEu }, { value: y.eu, t: y.tEu });
    const times = newer({ value: x.times, t: x.tTimes }, { value: y.times, t: y.tTimes });
    out.days[key] = {
      myp: myp.value, eu: eu.value, tMyp: myp.t, tEu: eu.t, times: times.value, tTimes: times.t,
    };
  }
  return out;
}

export const getDay = (state, key) => state.days[key] ?? { myp: 0, eu: 0, tMyp: 0, tEu: 0, times: 0, tTimes: 0 };

// A regra do Excel: 0 num dia vazio, 1 nos outros. O valor escolhido só conta quando é maior.
export const autoTimes = (day) => (day.myp || day.eu ? 1 : 0);
export const dayTimes = (day) => Math.max(autoTimes(day), day.times);

const STAMP = { myp: 'tMyp', eu: 'tEu' };

export function changeDay(state, key, field, delta, now = Date.now()) {
  const day = getDay(state, key);
  const value = Math.min(MAX_COUNT, Math.max(0, day[field] + delta));
  if (value === day[field]) return state;
  const t = STAMP[field];
  const next = { ...day, [field]: value, [t]: Math.max(now, day[t] + 1) };
  // Um dia que volta a zero volta também ao Times automático.
  if (day.times && autoTimes(day) && !autoTimes(next)) Object.assign(next, { times: 0, tTimes: Math.max(now, day.tTimes + 1) });
  return { ...state, days: { ...state.days, [key]: next } };
}

export function changeTimes(state, key, delta, now = Date.now()) {
  const day = getDay(state, key);
  const auto = autoTimes(day);
  const value = Math.min(MAX_COUNT, Math.max(auto, dayTimes(day) + delta));
  if (value === dayTimes(day)) return state;
  // Igual à regra guarda-se como 0, isto é, automático.
  const next = { ...day, times: value === auto ? 0 : value, tTimes: Math.max(now, day.tTimes + 1) };
  return { ...state, days: { ...state.days, [key]: next } };
}

export const setStart = (state, value, now = Date.now()) =>
  ({ ...state, start: { value, t: Math.max(now, state.start.t + 1) } });

export const setCover = (state, change, now = Date.now()) =>
  ({ ...state, cover: { ...state.cover, ...change, t: Math.max(now, state.cover.t + 1) } });

// O início nunca esconde registos anteriores à data escolhida.
export function firstDay(state, today) {
  const used = Object.keys(state.days).filter((k) => dayTimes(state.days[k]));
  return [state.start.value, today, ...used].sort()[0];
}

// As mesmas colunas do Excel, só até hoje.
export function buildRows(state, today) {
  const rows = [];
  let totMyp = 0;
  let totEu = 0;
  for (let key = firstDay(state, today); key <= today; key = addDays(key, 1)) {
    const day = getDay(state, key);
    const { myp, eu } = day;
    totMyp += myp;
    totEu += eu;
    rows.push({ key, myp, eu, total: myp + eu, totMyp, totEu, times: dayTimes(day) });
  }
  return rows;
}

export function summarize(rows) {
  const trips = rows.reduce((n, r) => n + r.total, 0);
  const times = rows.reduce((n, r) => n + r.times, 0);
  return {
    trips,
    times,
    days: rows.length,
    tripsPerTime: times ? trips / times : null,
    timesPerDay: rows.length ? times / rows.length : null,
    tripsPerDay: rows.length ? trips / rows.length : null,
  };
}

export const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 86_400_000);

// Previsão simples: o que já há, mais a média diária vezes os dias que faltam.
// O intervalo (80%) só aparece com uma semana de dados; antes disso não quer dizer nada.
export function forecast(rows, target = TARGET) {
  const past = rows.filter((r) => r.key <= target);
  const n = past.length;
  if (!n) return null;
  const sum = (field) => past.reduce((a, r) => a + r[field], 0);
  const remaining = daysBetween(past[n - 1].key, target);
  const project = (field) => Math.round(sum(field) + (sum(field) / n) * remaining);
  const myp = project('myp');
  const eu = project('eu');
  const out = { days: n, remaining, first: past[0].key, last: past[n - 1].key, myp, eu, total: myp + eu, times: project('times'), range: null };
  if (n >= 7 && remaining) {
    const mean = sum('total') / n;
    const variance = past.reduce((a, r) => a + (r.total - mean) ** 2, 0) / (n - 1);
    const margin = 1.28 * Math.sqrt(variance * remaining * (1 + remaining / n));
    out.range = [Math.max(sum('total'), Math.round(out.total - margin)), Math.round(out.total + margin)];
  }
  return out;
}

// Média de trips por dia da semana, a começar na segunda. null = esse dia ainda não aconteceu.
export function byWeekday(rows) {
  const slots = Array.from({ length: 7 }, () => ({ days: 0, total: 0 }));
  for (const r of rows) {
    const slot = slots[(fromKey(r.key).getDay() + 6) % 7];
    slot.days++;
    slot.total += r.total;
  }
  return slots.map((s) => (s.days ? s.total / s.days : null));
}

export function records(rows) {
  // Em caso de empate fica o dia mais recente.
  const bestOf = (field) => rows.reduce((top, r) => (r[field] && (!top || r[field] >= top[field]) ? r : top), null);
  let longest = 0;
  let run = 0;
  let current = 0;
  for (const r of rows) {
    run = r.times ? run + 1 : 0;
    longest = Math.max(longest, run);
    // Hoje ainda pode vir a ter registo, por isso não quebra a sequência.
    if (r.times || r !== rows[rows.length - 1]) current = run;
  }
  return { best: bestOf('total'), bestMyp: bestOf('myp'), bestEu: bestOf('eu'), longest, current };
}
