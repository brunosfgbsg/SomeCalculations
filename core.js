// Lógica pura: datas, cálculos e junção de dados. Sem DOM nem rede.
export const DEFAULT_START = '2026-12-22';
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
export const emptyState = () => ({ schema: SCHEMA, start: { value: DEFAULT_START, t: 0 }, days: {} });

const count = (v) => (Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : 0);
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
  for (const [key, day] of Object.entries(raw.days)) {
    if (isDateKey(key) && day && typeof day === 'object') {
      state.days[key] = {
        myp: count(day.myp),
        eu: count(day.eu),
        tMyp: stamp(day.tMyp ?? day.t),
        tEu: stamp(day.tEu ?? day.t),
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
    const { myp, eu, tMyp, tEu } = state.days[key];
    days[key] = { myp, eu, tMyp, tEu };
  }
  return JSON.stringify({ schema: SCHEMA, start: { value: state.start.value, t: state.start.t }, days }, null, 1);
}

// Ganha a alteração mais recente. O desempate é fixo para que dois aparelhos cheguem ao mesmo resultado.
const newer = (a, b) => (a.t !== b.t ? (a.t > b.t ? a : b) : a.value >= b.value ? a : b);

// MyP e Eu são independentes: mexer num nunca apaga o outro.
export function merge(a, b) {
  const out = emptyState();
  out.start = newer(a.start, b.start);
  for (const key of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) {
    const x = getDay(a, key);
    const y = getDay(b, key);
    const myp = newer({ value: x.myp, t: x.tMyp }, { value: y.myp, t: y.tMyp });
    const eu = newer({ value: x.eu, t: x.tEu }, { value: y.eu, t: y.tEu });
    out.days[key] = { myp: myp.value, eu: eu.value, tMyp: myp.t, tEu: eu.t };
  }
  return out;
}

export const getDay = (state, key) => state.days[key] ?? { myp: 0, eu: 0, tMyp: 0, tEu: 0 };

const STAMP = { myp: 'tMyp', eu: 'tEu' };

export function changeDay(state, key, field, delta, now = Date.now()) {
  const day = getDay(state, key);
  const value = Math.min(MAX_COUNT, Math.max(0, day[field] + delta));
  if (value === day[field]) return state;
  const t = STAMP[field];
  return { ...state, days: { ...state.days, [key]: { ...day, [field]: value, [t]: Math.max(now, day[t] + 1) } } };
}

export const setStart = (state, value, now = Date.now()) =>
  ({ ...state, start: { value, t: Math.max(now, state.start.t + 1) } });

// O início nunca esconde registos anteriores à data escolhida.
export function firstDay(state, today) {
  const used = Object.keys(state.days).filter((k) => state.days[k].myp || state.days[k].eu);
  return [state.start.value, today, ...used].sort()[0];
}

// As mesmas colunas do Excel, só até hoje.
export function buildRows(state, today) {
  const rows = [];
  let totMyp = 0;
  let totEu = 0;
  for (let key = firstDay(state, today); key <= today; key = addDays(key, 1)) {
    const { myp, eu } = getDay(state, key);
    totMyp += myp;
    totEu += eu;
    rows.push({ key, myp, eu, total: myp + eu, totMyp, totEu, times: myp || eu ? 1 : 0 });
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
