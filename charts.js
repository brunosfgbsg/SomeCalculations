// Gráficos do dashboard, em SVG e HTML simples.
import { TARGET, addDays, byMonth, byWeekday, currentWeek, daysBetween, forecast, fromKey, records, summarize } from './core.js';

const LIP = '#c20f3f';
const WINE = '#570a2b';
const LINE = 'rgb(87 10 43 / .2)';
const WEEK = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
const WEEK_LONG = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

const date = (options) => new Intl.DateTimeFormat('pt-PT', options);
const longDate = date({ day: 'numeric', month: 'long', year: 'numeric' });
const dayMonth = date({ weekday: 'long', day: 'numeric', month: 'long' });
const dayOfMonth = date({ day: 'numeric', month: 'long' });
const monthYear = date({ month: 'long', year: 'numeric' });
const monthShort = date({ month: 'short' });
const whole = new Intl.NumberFormat('pt-PT');
const decimal = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 });
const decimal2 = new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const plural = (n, one, many) => `${whole.format(n)} ${n === 1 ? one : many}`;

function h(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
function s(tag, attrs = {}, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}
const pivot = (node, origin, delay = 0) => {
  node.style.transformOrigin = origin;
  node.style.animationDelay = `${delay}ms`;
  return node;
};
const panel = (title, ...children) => h('section', { className: 'panel' }, h('h2', { textContent: title }), ...children);
const shown = new Map(); // título → 'atual' ou 'media'; a escolha fica enquanto a app estiver aberta

// Painel com os botões Atual e Média ao lado do título. Num ano anterior não há semana atual, por isso só se vê a média.
function switchPanel(title, closed, views) {
  if (closed) return panel(title, ...views.media());
  const body = h('div', { className: 'switched' });
  const buttons = [['atual', 'Atual'], ['media', 'Média']].map(([id, name]) => {
    const button = h('button', { type: 'button', textContent: name });
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      shown.set(title, id);
      draw();
      body.classList.add('enter');
    });
    return [id, button];
  });
  function draw() {
    const current = shown.get(title) ?? 'atual';
    for (const [id, button] of buttons) button.setAttribute('aria-pressed', id === current);
    body.replaceChildren(...views[current]());
  }
  draw();
  return h('section', { className: 'panel' },
    h('div', { className: 'panel-top' }, h('h2', { textContent: title }),
      h('div', { className: 'switch', role: 'group', ariaLabel: `${title}: semana atual ou média` }, ...buttons.map(([, button]) => button))),
    body);
}

const weekDates = (week) => `De ${dayOfMonth.format(fromKey(week[0].key))} a ${dayOfMonth.format(fromKey(week[6].key))}.`;

const key = () => h('div', { className: 'key' },
  h('span', { className: 'k-myp', textContent: 'MyP' }), h('span', { className: 'k-eu', textContent: 'Eu' }));

// Procura a marca mais próxima do dedo e mostra-a.
function track(svg, width, show) {
  const move = (event) => {
    const box = svg.getBoundingClientRect();
    show(((event.clientX - box.left) / box.width) * width);
  };
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointermove', move);
}

/* ---------- Totais de um ano fechado ---------- */

function totalsPanel(rows) {
  const sum = summarize(rows);
  const stat = (value, name) => h('div', {}, h('dd', { textContent: value }), h('dt', { textContent: name }));
  const two = (n) => decimal2.format(n ?? 0);
  return panel('Totais',
    h('p', { textContent: `De ${longDate.format(fromKey(rows[0].key))} a ${longDate.format(fromKey(rows.at(-1).key))}.` }),
    h('div', { className: 'hero' }, h('b', { textContent: whole.format(sum.trips) }), h('span', { textContent: 'trips no total' })),
    h('dl', { className: 'trio' }, stat(whole.format(rows.at(-1).totMyp), 'MyP'), stat(whole.format(rows.at(-1).totEu), 'Eu'), stat(whole.format(sum.times), 'Times')),
    h('dl', { className: 'trio means' }, stat(two(sum.tripsPerTime), 'Trips / Times'), stat(two(sum.timesPerDay), 'Times / dia'), stat(two(sum.tripsPerDay), 'Trips / dia')));
}

/* ---------- Previsão ---------- */

function forecastPanel(rows, width) {
  const f = forecast(rows);
  if (!f) return null;
  const past = rows.slice(0, f.days);
  const when = longDate.format(fromKey(TARGET));
  const stat = (value, name) => h('div', {}, h('dd', { textContent: whole.format(value) }), h('dt', { textContent: name }));

  let note = `Baseada em ${plural(f.days, 'dia', 'dias')}.`;
  if (!f.remaining) note = 'O dia chegou: estes são os totais finais.';
  else if (f.range) note += ` O total ficará provavelmente entre ${whole.format(f.range[0])} e ${whole.format(f.range[1])}.`;
  else note += ' Com tão poucos dias ainda vai mudar muito.';

  return panel('Previsão',
    h('p', { textContent: `Se o ritmo se mantiver, a ${when}:` }),
    h('div', { className: 'hero' }, h('b', { textContent: whole.format(f.total) }), h('span', { textContent: 'trips no total' })),
    h('dl', { className: 'trio' }, stat(f.myp, 'MyP'), stat(f.eu, 'Eu'), stat(f.times, 'Times')),
    ...pathChart(past, f, width),
    h('p', { textContent: note }));
}

// Totais acumulados: linha cheia até hoje, tracejada daí até ao dia da previsão.
function pathChart(past, f, width) {
  const H = 190;
  const pad = { top: 14, right: 62, bottom: 24, left: 4 };
  const span = Math.max(1, daysBetween(f.first, TARGET));
  const top = Math.max(f.myp, f.eu, 1);
  const base = H - pad.bottom;
  const x = (i) => pad.left + (i / span) * (width - pad.left - pad.right);
  const y = (v) => base - (v / top) * (base - pad.top);
  const svg = s('svg', { viewBox: `0 0 ${width} ${H}`, role: 'img' });
  svg.setAttribute('aria-label', `Totais acumulados e previsão: MyP ${f.myp}, Eu ${f.eu}.`);

  svg.append(s('line', { x1: x(0), x2: x(span), y1: base, y2: base, stroke: LINE }));
  // Marcas nos meses, com espaço suficiente entre elas.
  let lastX = -99;
  for (let i = 0; i <= span; i++) {
    const day = fromKey(addDays(f.first, i));
    if (day.getDate() !== 1 || day.getMonth() % 2 || x(i) - lastX < 38) continue;
    lastX = x(i);
    svg.append(s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, monthShort.format(day).replace('.', '')));
  }

  const last = past.length - 1;
  const series = [
    { name: 'MyP', field: 'totMyp', end: f.myp, color: LIP },
    { name: 'Eu', field: 'totEu', end: f.eu, color: WINE },
  ];
  for (const { field, end, color } of series) {
    const points = past.map((r, i) => `${x(i)},${y(r[field])}`);
    const now = past[last][field];
    svg.append(
      s('path', { class: 'fade', d: `M${x(0)},${base}L${points.join('L')}L${x(span)},${y(end)}V${base}Z`, fill: color, 'fill-opacity': .1 }),
      s('path', { class: 'fade', d: `M${x(last)},${y(now)}L${x(span)},${y(end)}`, stroke: color, 'stroke-width': 2, 'stroke-dasharray': '2 6', 'stroke-linecap': 'round' }),
      s('path', { d: `M${points.join('L')}`, fill: 'none', stroke: color, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      s('circle', { cx: x(last), cy: y(now), r: 5, fill: color, stroke: '#fdebec', 'stroke-width': 2 }),
      s('circle', { cx: x(span), cy: y(end), r: 4, fill: '#fdebec', stroke: color, 'stroke-width': 2 }));
  }
  // Nomes no fim das linhas, afastados se coincidirem.
  const [a, b] = [...series].sort((p, q) => q.end - p.end);
  const ya = Math.min(y(a.end), base - 18);
  const yb = Math.max(y(b.end), ya + 17);
  for (const [item, at] of [[a, ya], [b, yb]]) {
    svg.append(s('text', { class: 'strong', x: x(span) + 10, y: at + 4 }, `${item.name} ${whole.format(item.end)}`));
  }

  const cursor = s('line', { y1: pad.top, y2: base, stroke: WINE, 'stroke-width': 1, visibility: 'hidden' });
  svg.append(cursor);
  const readout = h('p', { className: 'readout', textContent: 'Toca no gráfico para ver cada dia.' });
  track(svg, width, (px) => {
    const i = Math.round(Math.min(1, Math.max(0, (px - pad.left) / (x(span) - pad.left))) * span);
    const real = past[i];
    const at = (field, end) => (real ? real[field] : Math.round(past[last][field] + (end - past[last][field]) * ((i - last) / (span - last))));
    cursor.setAttribute('x1', x(i));
    cursor.setAttribute('x2', x(i));
    cursor.setAttribute('visibility', 'visible');
    readout.textContent = `${longDate.format(fromKey(addDays(f.first, i)))}: MyP ${at('totMyp', f.myp)}, Eu ${at('totEu', f.eu)}${real ? '' : ' (previsto)'}`;
  });
  return [svg, readout];
}

/* ---------- Barras por dia ou por mês ---------- */

// items: { myp, eu, total, times }. label dá as duas linhas por baixo de cada barra e full o nome por extenso.
function barsPanel(title, summary, list, slots, width, label, full) {
  const n = slots;
  const H = 180;
  const base = H - 36;
  const top = Math.max(...list.map((r) => r.total), 1);
  const slot = width / n;
  const w = Math.min(28, slot - 5);
  const y = (v) => (v / top) * (base - 24);
  // Poucos dias começam à esquerda, com o espaço dos próximos por preencher.
  const x = (i) => i * slot + (slot - w) / 2;
  const svg = s('svg', { viewBox: `0 0 ${width} ${H}`, role: 'img' });
  svg.setAttribute('aria-label', `${summary} Os mesmos números estão no Histórico.`);
  const mark = s('rect', { y: 0, width: slot, height: H, rx: 12, fill: WINE, 'fill-opacity': .08 });
  svg.append(mark, s('line', { x1: 0, x2: width, y1: base + .5, y2: base + .5, stroke: LINE }));

  // Topo redondo só na ponta da barra.
  const bar = (left, bottom, height, color, round) => {
    const r = round ? Math.min(w / 2, height) : 0;
    return s('path', { fill: color, d: `M${left},${bottom}v${-(height - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${height - r}z` });
  };
  list.forEach((r, i) => {
    const group = pivot(s('g', { class: 'grow' }), `0 ${base}px`, i * 35);
    const gap = r.myp && r.eu ? 2 : 0;
    if (r.myp) group.append(bar(x(i), base, y(r.myp), LIP, !r.eu));
    if (r.eu) group.append(bar(x(i), base - y(r.myp) - gap, Math.max(2, y(r.eu) - gap), WINE, true));
    const cx = x(i) + w / 2;
    const [upper, lower] = label(r);
    svg.append(group, s('text', { x: cx, y: base + 16, 'text-anchor': 'middle' }, upper),
      s('text', { x: cx, y: base + 31, 'text-anchor': 'middle' }, lower));
    if (r.total) svg.append(s('text', { class: 'strong', x: cx, y: base - y(r.total) - 6, 'text-anchor': 'middle' }, r.total));
  });

  const readout = h('p', { className: 'readout' });
  const show = (i) => {
    const r = list[i];
    mark.setAttribute('x', i * slot);
    readout.textContent = `${capital(full(r))}: MyP\u00a0${r.myp}, Eu\u00a0${r.eu}, Times\u00a0${r.times}`;
  };
  show(list.length - 1);
  track(svg, width, (px) => show(Math.min(list.length - 1, Math.max(0, Math.floor(px / slot)))));
  return panel(title, key(), svg, readout);
}

function daysPanel(rows, width) {
  const n = Math.min(14, Math.max(7, rows.length));
  const list = rows.slice(-n);
  return barsPanel('Dia a dia', `Trips nos últimos ${list.length} dias.`, list, n, width, (r) => {
    const day = fromKey(r.key);
    return [WEEK[(day.getDay() + 6) % 7][0].toUpperCase(), day.getDate()];
  }, (r) => dayMonth.format(fromKey(r.key)));
}

function monthsPanel(rows, width) {
  const list = byMonth(rows);
  return barsPanel('Mês a mês', 'Trips em cada mês.', list, Math.max(6, list.length), width,
    (m) => [monthShort.format(fromKey(`${m.key}-01`))[0].toUpperCase(), ''],
    (m) => monthYear.format(fromKey(`${m.key}-01`)));
}

/* ---------- MyP e Eu ---------- */

function heart(totMyp, totEu, dates = '') {
  const total = totMyp + totEu;
  const most = Math.max(totMyp, totEu);
  const percent = total && Math.round((totMyp / total) * 100);
  const petal = (name, value, origin) => {
    const inner = pivot(h('i', { className: `petal-${name} bloom` }), origin, 100);
    // A área, e não a altura, é que mostra a quantidade.
    const outer = h('div', {}, inner);
    outer.style.transform = `scale(${most ? Math.sqrt(value / most) : .45})`;
    outer.style.transformOrigin = origin;
    return outer;
  };
  const side = (cls, name, value, pct) => h('div', { className: cls },
    h('dd', { textContent: `${pct}%` }), h('dt', { textContent: `${name}, ${whole.format(value)}` }));
  const lead = !total ? 'Ainda sem trips.' : totMyp === totEu ? 'Empate perfeito.' : `${totMyp > totEu ? 'MyP' : 'Eu'} vai à frente por ${whole.format(Math.abs(totMyp - totEu))}.`;
  return [h('p', { textContent: `${dates} ${lead}`.trim() }),
    h('div', { className: total ? 'heart' : 'heart empty', ariaHidden: 'true' }, petal('myp', totMyp, '100% 100%'), petal('eu', totEu, '0 100%')),
    h('dl', { className: 'share' }, side('k-myp', 'MyP', totMyp, percent), side('k-eu', 'Eu', totEu, total && 100 - percent))];
}

function sharePanel(rows, closed) {
  return switchPanel('MyP e Eu', closed, {
    atual: () => {
      const week = currentWeek(rows);
      const days = rows.filter((r) => r.key >= week[0].key);
      return heart(days.reduce((n, r) => n + r.myp, 0), days.reduce((n, r) => n + r.eu, 0), weekDates(week));
    },
    media: () => heart(rows.at(-1).totMyp, rows.at(-1).totEu),
  });
}

/* ---------- Flor da semana ---------- */

// values: um número por dia, de segunda a domingo; null quando não há dados. today é a posição de hoje, se for de assinalar.
function flower(values, width, today = -1) {
  const top = Math.max(...values.filter((v) => v !== null));
  const size = Math.min(width, 320);
  const R = size / 2 - 32;
  const svg = s('svg', { viewBox: `${-width / 2} ${-size / 2} ${width} ${size}`, role: 'img' });
  svg.setAttribute('aria-label', WEEK_LONG.map((d, i) => `${d}: ${values[i] === null ? 'sem dados' : decimal.format(values[i])}`).join(', '));
  values.forEach((v, i) => {
    const angle = (i * 360) / 7;
    // Dias sem registos ficam como pétalas por abrir.
    const length = v ? 16 + (v / top) * (R - 16) : R * .45;
    const half = length * .27;
    const best = v !== null && v > 0 && v === top;
    const d = `M0,-6C${half * 1.5},${-length * .45} ${half},${-length} 0,${-length}C${-half},${-length} ${-half * 1.5},${-length * .45} 0,-6Z`;
    const petal = pivot(s('path', v ? { d, fill: best ? LIP : '#e0708a', stroke: '#fbe4e6', 'stroke-width': 2 } : { d, fill: 'none', stroke: LINE }), '0 0', i * 70);
    petal.classList.add('bloom');
    const rad = ((angle - 90) * Math.PI) / 180;
    const lx = Math.cos(rad) * (R + 17);
    const ly = Math.sin(rad) * (R + 15);
    svg.append(s('g', { transform: `rotate(${angle})` }, petal),
      s('text', { x: lx, y: ly - 1, 'text-anchor': 'middle', ...(i === today && { class: 'strong' }) }, i === today ? 'hoje' : WEEK[i]),
      s('text', { class: 'strong', x: lx, y: ly + 13, 'text-anchor': 'middle' }, v === null ? '–' : decimal.format(v)));
  });
  svg.append(s('circle', { r: 5, fill: WINE }));
  return svg;
}

const bestDays = (values) => {
  const top = Math.max(...values);
  return WEEK_LONG.filter((_, i) => values[i] === top);
};

function averageWeek(rows, width) {
  const values = byWeekday(rows);
  const best = bestDays(values);
  const lead = best.length === 1 ? `O melhor dia é ${best[0]}.` : 'Ainda há empate no primeiro lugar.';
  return [h('p', { textContent: `Média de trips em cada dia da semana. ${lead}` }), flower(values, width)];
}

function thisWeek(rows, width) {
  const week = currentWeek(rows);
  const values = week.map((d) => d.total);
  const total = values.reduce((n, v) => n + v, 0);
  const best = bestDays(values);
  let lead = 'Ainda sem trips.';
  if (total) lead = `${plural(total, 'trip', 'trips')} até agora. ${best.length === 1 ? `O melhor dia é ${best[0]}.` : 'Há empate no primeiro lugar.'}`;
  return [
    h('p', { textContent: `${weekDates(week)} ${lead}` }),
    flower(values, width, week.findIndex((d) => d.key === rows.at(-1).key)),
  ];
}

const weekPanel = (rows, width, closed) => switchPanel('A flor da semana', closed, {
  atual: () => thisWeek(rows, width),
  media: () => averageWeek(rows, width),
});

/* ---------- Calendário ---------- */

let shownMonth = null;

function calendarPanel(rows, thumbOf) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const top = Math.max(...rows.map((r) => r.total));
  const firstMonth = rows[0].key.slice(0, 7);
  const lastMonth = rows.at(-1).key.slice(0, 7);
  // Ao trocar de ano, o mês que estava aberto pode já não existir.
  if (shownMonth && (shownMonth < firstMonth || shownMonth > lastMonth)) shownMonth = null;
  const title = h('span', { ariaLive: 'polite' });
  const grid = h('div', { className: 'cal' });
  const step = (n) => {
    const d = fromKey(`${shownMonth ?? lastMonth}-01`);
    d.setMonth(d.getMonth() + n);
    shownMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (shownMonth === lastMonth) shownMonth = null;
    draw();
  };
  const prev = h('button', { type: 'button', textContent: '‹', ariaLabel: 'Mês anterior', onclick: () => step(-1) });
  const next = h('button', { type: 'button', textContent: '›', ariaLabel: 'Mês seguinte', onclick: () => step(1) });

  function draw() {
    let month = shownMonth ?? lastMonth;
    if (month < firstMonth) month = firstMonth;
    const first = `${month}-01`;
    title.textContent = capital(monthYear.format(fromKey(first)));
    prev.disabled = month <= firstMonth;
    next.disabled = month >= lastMonth;
    const cells = WEEK.map((d) => h('span', { textContent: d }));
    for (let i = (fromKey(first).getDay() + 6) % 7; i > 0; i--) cells.push(h('span'));
    for (let k = first; k.startsWith(month); k = addDays(k, 1)) {
      const row = byKey.get(k);
      const level = row?.total ? Math.ceil((row.total / top) * 5) : 0;
      const cell = h('button', { type: 'button', className: `l${level}`, disabled: !row }, h('b', { textContent: Number(k.slice(8)) }));
      cell.setAttribute('aria-label', `Abrir ${dayMonth.format(fromKey(k))}, ${plural(row?.total ?? 0, 'trip', 'trips')}`);
      const thumb = thumbOf(k);
      if (thumb) {
        cell.classList.add('photo');
        cell.prepend(h('i', {}, thumb));
      }
      cell.dataset.day = k;
      cells.push(cell);
    }
    grid.replaceChildren(...cells);
  }
  draw();
  return panel('Calendário', h('div', { className: 'month' }, prev, title, next), grid,
    h('div', { className: 'scale', ariaHidden: 'true' }, 'menos', ...[1, 2, 3, 4, 5].map((l) => h('i', { className: `l${l}` })), 'mais'));
}

/* ---------- Recordes ---------- */

function recordsPanel(rows, closed) {
  const { best, bestMyp, bestEu, longest, current } = records(rows);
  const short = date({ day: 'numeric', month: 'short' });
  const when = (row) => (row ? short.format(fromKey(row.key)).replace('.', '') : 'ainda nenhum');
  const item = (value, name, detail, className = '') => h('div', { className }, h('dd', { textContent: value }), h('dt', {}, name, h('small', { textContent: detail })));
  return panel('Recordes', h('dl', { className: 'trio' },
    item(best.total, 'Melhor dia', when(best)),
    closed
      ? item(rows.filter((r) => r.times).length, 'Dias', 'com Times')
      : item(current, 'Seguidos', current === 1 ? 'dia, agora' : 'dias, agora'),
    item(longest, 'Máximo', longest === 1 ? 'dia seguido' : 'dias seguidos')),
  h('dl', { className: 'trio solo' },
    item(bestMyp?.myp ?? 0, 'Recorde MyP', when(bestMyp), 'k-myp'),
    item(bestEu?.eu ?? 0, 'Recorde Eu', when(bestEu), 'k-eu')));
}

// A foto e o texto são preenchidos pela app, que as vai buscar ao telemóvel.
const memoryPanel = () => h('section', { className: 'panel memory', id: 'memory', hidden: true },
  h('h2', { textContent: 'Memória' }),
  h('button', { type: 'button', className: 'memory-open', id: 'memory-open' },
    h('i', {}, h('img', { id: 'memory-image', alt: '' })),
    h('span', {}, h('b', { id: 'memory-title' }), h('small', { id: 'memory-caption' }))),
  h('button', { type: 'button', className: 'quiet', id: 'memory-other', textContent: 'Outra memória' }));

// closed: um ano anterior, já sem previsão nem "agora".
export function renderDashboard(host, rows, closed, thumbOf) {
  if (!rows.some((r) => r.total)) {
    host.replaceChildren(h('p', { className: 'lead', textContent: 'Os gráficos aparecem aqui assim que registares o primeiro dia.' }));
    return;
  }
  // 32 = espaço interior do painel, dos dois lados.
  const width = Math.max(220, host.clientWidth - 32);
  host.replaceChildren(...[
    ...(closed ? [totalsPanel(rows), monthsPanel(rows, width)] : [forecastPanel(rows, width), memoryPanel(), daysPanel(rows, width)]),
    sharePanel(rows, closed),
    weekPanel(rows, width, closed),
    calendarPanel(rows, thumbOf),
    recordsPanel(rows, closed),
  ].filter(Boolean));
}
