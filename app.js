import {
  addDays, autoTimes, buildRows, changeDay, changeTimes, dayTimes, emptyState, firstDay, fromKey, getDay, isDateKey,
  serialize, setCover, setStart, summarize, toKey, upgradeLocal,
} from './core.js';
import { renderDashboard } from './charts.js';
import { buildWorkbook } from './excel.js';
import { SyncError, checkRepo, deletePhoto, downloadPhoto, syncOnce, uploadPhoto } from './github.js';
import { drag, frame, getPhoto, photoIds, putPhoto, removePhoto, shrink } from './photos.js';
import { VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
const KEYS = { data: 'sc.dados', synced: 'sc.sincronizado', config: 'sc.github' };
const NAMES = { myp: 'MyP', eu: 'Eu', times: 'Times' };
const VIEWS = ['dia', 'dashboard', 'historico', 'definicoes'];

/* ---------- Dados no telemóvel ---------- */

function loadState() {
  const text = localStorage.getItem(KEYS.data);
  if (!text) return emptyState();
  try {
    return upgradeLocal(JSON.parse(text), JSON.parse(localStorage.getItem(KEYS.synced) ?? 'null'));
  } catch {
    // Guarda o que lá estava antes de começar de novo.
    localStorage.setItem(`${KEYS.data}.ilegivel`, text);
    return emptyState();
  }
}

let state = loadState();
let today = toKey(new Date());
let selected = today;
let config = JSON.parse(localStorage.getItem(KEYS.config) ?? 'null');
let sync = { busy: false, again: false, error: null, at: 0 };

const isSynced = () => localStorage.getItem(KEYS.synced) === serialize(state);

function store(next) {
  try {
    localStorage.setItem(KEYS.data, serialize(next));
  } catch {
    $('announce').textContent = 'Não consegui guardar: o telemóvel não tem espaço.';
    $('status').textContent = 'Não guardado: sem espaço';
    return false;
  }
  state = next;
  return true;
}

function edit(next) {
  if (next === state || !store(next)) return;
  render();
  scheduleSync();
}

/* ---------- Ecrã ---------- */

const format = (options) => new Intl.DateTimeFormat('pt-PT', options);
const longDate = format({ weekday: 'long', day: 'numeric', month: 'long' });
const weekday = format({ weekday: 'short' });
const monthName = format({ month: 'long', year: 'numeric' });
const decimals = new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const stat = (n) => (n === null ? '–' : decimals.format(n));

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function renderWeek() {
  const first = firstDay(state, today);
  const ahead = addDays(selected, 3);
  const end = ahead > today ? today : ahead;
  const focused = document.activeElement?.dataset?.day;
  $('week').replaceChildren(...Array.from({ length: 7 }, (_, i) => {
    const key = addDays(end, i - 6);
    const date = fromKey(key);
    const day = getDay(state, key);
    const button = el('button', { type: 'button', className: dayTimes(day) ? 'day used' : 'day', disabled: key < first },
      el('span', { textContent: weekday.format(date).replace('.', '').slice(0, 3) }),
      el('b', { textContent: date.getDate() }),
      el('i'));
    button.dataset.day = key;
    button.setAttribute('aria-pressed', key === selected);
    button.setAttribute('aria-label', `${longDate.format(date)}, ${day.myp + day.eu} no total`);
    return button;
  }));
  if (focused) $('week').querySelector(`[data-day="${focused}"]`)?.focus();
}

function renderDay(summary) {
  const day = getDay(state, selected);
  $('day-title').textContent = capital(longDate.format(fromKey(selected)));
  renderWeek();
  for (const [field, name] of [['myp', 'MyP'], ['eu', 'Eu']]) {
    $(`value-${field}`).textContent = day[field];
    document.querySelector(`.petal[data-field=${field}]`).setAttribute('aria-label', `Juntar um a ${name}. Tem ${day[field]}.`);
    document.querySelector(`.minus[data-field=${field}]`).disabled = day[field] === 0;
  }
  $('day-total').textContent = day.myp + day.eu;
  const times = dayTimes(day);
  $('value-times').textContent = times;
  $('times-note').textContent = times === autoTimes(day) ? 'automático' : 'alterado';
  document.querySelector('.minus[data-field=times][data-delta="-1"]').disabled = times === autoTimes(day);
  $('stat-tt').textContent = stat(summary.tripsPerTime);
  $('stat-td').textContent = stat(summary.timesPerDay);
  $('stat-pd').textContent = stat(summary.tripsPerDay);
}

function renderHistory(rows, summary) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  $('history-lead').textContent =
    `${plural(summary.trips, 'trip', 'trips')} e ${plural(summary.times, 'time', 'times')} em ${plural(summary.days, 'dia', 'dias')}.`;

  const months = new Map();
  for (const row of [...rows].reverse()) {
    const month = row.key.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }
  const heads = ['Dia', 'MyP', 'Eu', 'Total', 'Tot MyP', 'Tot Eu', 'Times'];
  $('history').replaceChildren(...[...months.values()].map((list) => el('table', {},
    el('caption', { textContent: capital(monthName.format(fromKey(list[0].key))) }),
    el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { scope: 'col', textContent: h })))),
    el('tbody', {}, ...list.map((row) => {
      const date = fromKey(row.key);
      const open = el('button', {
        type: 'button',
        textContent: `${date.getDate()} ${weekday.format(date).replace('.', '').slice(0, 3)}`,
        ariaLabel: `Abrir ${longDate.format(date)}`,
      });
      open.dataset.day = row.key;
      const cell = (value, sum) => el('td', { textContent: value, className: value === 0 ? 'zero' : sum ? 'sum' : '' });
      return el('tr', {}, el('th', { scope: 'row' }, open),
        cell(row.myp), cell(row.eu), cell(row.total, true), cell(row.totMyp), cell(row.totEu), cell(row.times));
    })))));
}

function renderSync() {
  let label = 'Guardado no telemóvel';
  if (config) {
    if (sync.error?.offline || !navigator.onLine) label = 'Sem rede, guardado aqui';
    else if (sync.error) label = 'Sincronização com erro';
    else if (!isSynced()) label = 'A sincronizar…';
    else label = 'Sincronizado';
  }
  $('status').textContent = label;
  $('sync-off').hidden = Boolean(config);
  $('sync-on').hidden = !config;
  $('sync-repo').textContent = config?.repo ?? '';
  if (config) {
    $('sync-note').textContent = sync.error?.offline || !navigator.onLine
      ? 'Sem rede. A app sincroniza assim que voltar a haver ligação.'
      : sync.error?.message ?? (label === 'Sincronizado' ? 'Está tudo guardado no GitHub.' : '');
  }
}

// Os gráficos precisam da largura real, por isso só se desenham à vista.
function drawDashboard() {
  if (!$('view-dashboard').hidden) renderDashboard($('dashboard'), buildRows(state, today), today);
}

function render() {
  const rows = buildRows(state, today);
  const summary = summarize(rows);
  renderDay(summary);
  renderHistory(rows, summary);
  drawDashboard();
  renderCover();
  renderSync();
  if (document.activeElement !== $('start')) $('start').value = state.start.value;
  $('start').max = today;
}

// Troca de ecrã sem criar histórico: no iPhone, o gesto a partir da margem não tem para onde voltar.
function go(view) {
  history.replaceState(null, '', `#${view}`);
  showView();
}

function showView(focus = true) {
  const hash = location.hash.slice(1);
  const view = VIEWS.includes(hash) ? hash : 'dia';
  for (const name of VIEWS) {
    $(`view-${name}`).hidden = name !== view;
    const link = document.querySelector(`nav a[href="#${name}"]`);
    if (name === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  toggleCover();
  // A animação de entrada corre só ao abrir o separador, não a cada sincronização.
  $('dashboard').classList.add('enter');
  drawDashboard();
  setTimeout(() => $('dashboard').classList.remove('enter'), 1500);
  if (focus) {
    main.scrollTo(0, 0);
    document.querySelector(`#view-${view} h1`).focus({ preventScroll: true });
  }
}

// À meia-noite, ou quando a app volta do fundo, "hoje" pode ter mudado.
function refreshToday() {
  const now = toKey(new Date());
  if (now === today) return;
  if (selected === today || selected > now) selected = now;
  today = now;
  render();
}

/* ---------- Sincronização ---------- */

let syncTimer;
function scheduleSync(delay = 2000) {
  clearTimeout(syncTimer);
  if (config) syncTimer = setTimeout(runSync, delay);
}

async function runSync() {
  if (!config) return;
  if (sync.busy) {
    sync.again = true;
    return;
  }
  const current = config;
  sync = { busy: true, again: false, error: sync.error, at: Date.now() };
  renderSync();
  try {
    const text = await syncOnce(current, () => state, (next) => {
      // Se entretanto desligou, não mexe nos dados locais.
      if (config === current && store(next)) render();
    });
    sync.error = null;
    if (config === current) {
      localStorage.setItem(KEYS.synced, text);
      await syncPhotos(current);
    }
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    sync.error = error instanceof SyncError ? error : new SyncError('A sincronização falhou. A app tenta de novo mais tarde.');
  }
  const more = sync.again || (!sync.error && !isSynced());
  sync.busy = false;
  if (config !== current) sync.error = null;
  renderSync();
  if (more) scheduleSync();
}

const defaultRepo = () => {
  const { hostname } = location;
  const owner = hostname.endsWith('.github.io') ? hostname.split('.')[0] : 'brunosfgbsg';
  return `${owner}/SomeCalculations-dados`;
};

$('repo').value = defaultRepo();
$('link-token').href = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Some Calculations', target_name: defaultRepo().split('/')[0], expires_in: '365', contents: 'write',
})}`;

$('sync-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const repo = $('repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, '');
  const token = $('token').value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w-]+$/.test(token)) {
    $('sync-note').textContent = 'Confirma o repositório (dono/nome) e a chave: um deles não tem o formato certo.';
    return;
  }
  $('connect').disabled = true;
  $('sync-note').textContent = 'A ligar…';
  try {
    await checkRepo({ repo, token });
    config = { repo, token };
    localStorage.setItem(KEYS.config, JSON.stringify(config));
    $('token').value = '';
    // Pode ser outro repositório, que ainda não tem a foto.
    const photo = state.cover.value && await getPhoto(state.cover.value);
    if (photo) await putPhoto(state.cover.value, { ...photo, sent: false });
    await runSync();
  } catch (error) {
    $('sync-note').textContent = error.message;
  } finally {
    $('connect').disabled = false;
  }
});

$('sync-now').addEventListener('click', async () => {
  $('sync-now').disabled = true;
  await runSync();
  $('sync-now').disabled = false;
});
$('disconnect').addEventListener('click', () => {
  config = null;
  localStorage.removeItem(KEYS.config);
  localStorage.removeItem(KEYS.synced);
  clearTimeout(syncTimer);
  sync.error = null;
  renderSync();
  $('sync-note').textContent = 'Desligado. Os dados continuam neste telemóvel e no GitHub.';
});

/* ---------- Foto de capa ---------- */

let cover = { id: '', url: '' }; // a foto que está no ecrã
let adding = ''; // a que está a ser guardada, para a limpeza não a apagar

function toggleCover() {
  document.body.classList.toggle('has-cover', Boolean(cover.url) && !$('view-dia').hidden);
}

async function renderCover() {
  const id = state.cover.value;
  if (cover.id !== id) {
    const photo = id ? await getPhoto(id).catch(() => null) : null;
    // Entretanto pode ter mudado, ou outra chamada já a pode ter mostrado.
    if (state.cover.value !== id || cover.id === id) return;
    if (cover.url) URL.revokeObjectURL(cover.url);
    // Sem a foto ainda no telemóvel, o id fica vazio para voltar a tentar.
    cover = photo ? { id, url: URL.createObjectURL(new Blob([photo.buffer], { type: 'image/jpeg' })) } : { id: '', url: '' };
    for (const image of document.querySelectorAll('.cover img, .cover-frame img')) {
      if (cover.url) image.src = cover.url;
      else image.removeAttribute('src');
    }
  }
  const shown = Boolean(cover.url);
  for (const image of document.querySelectorAll('.cover img, .cover-frame img')) frame(image, state.cover);
  $('cover-edit').hidden = !shown;
  $('cover-remove').hidden = !shown;
  $('cover-pick').textContent = shown ? 'Trocar a foto' : 'Escolher foto';
  $('cover-zoom').value = state.cover.zoom;
  $('cover-date').textContent = capital(longDate.format(fromKey(today)));
  toggleCover();
}

async function syncPhotos(current) {
  const id = state.cover.value;
  if (id) {
    const photo = await getPhoto(id);
    if (!photo) {
      const buffer = await downloadPhoto(current, id);
      if (buffer) {
        await putPhoto(id, { buffer, sent: true });
        renderCover();
      }
    } else if (!photo.sent) {
      await uploadPhoto(current, id, photo.buffer);
      await putPhoto(id, { ...photo, sent: true });
    }
  }
  // As fotos que este telemóvel teve e já não são a capa saem dos dois lados.
  for (const old of await photoIds()) {
    if (old !== state.cover.value && old !== adding && await deletePhoto(current, old)) await removePhoto(old);
  }
}

$('cover-pick').addEventListener('click', () => $('cover-file').click());
$('cover-file').addEventListener('change', async () => {
  const [file] = $('cover-file').files;
  $('cover-file').value = '';
  if (!file) return;
  const note = $('cover-note');
  $('cover-pick').disabled = true;
  note.textContent = 'A preparar a foto…';
  try {
    const buffer = await shrink(file);
    adding = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await putPhoto(adding, { buffer, sent: false });
    edit(setCover(state, { value: adding, x: .5, y: .5, zoom: 1 }));
    note.textContent = '';
  } catch (error) {
    console.error(error);
    note.textContent = 'Não consegui usar essa foto. Experimenta outra.';
  } finally {
    adding = '';
    $('cover-pick').disabled = false;
  }
});
$('cover-remove').addEventListener('click', () => {
  edit(setCover(state, { value: '', x: .5, y: .5, zoom: 1 }));
  $('cover-note').textContent = 'Foto retirada.';
});

// Enquanto se arrasta só muda a imagem; grava-se uma vez, no fim.
const preview = (position) => {
  for (const image of document.querySelectorAll('.cover img, .cover-frame img')) frame(image, position);
};
$('cover-zoom').addEventListener('input', () => preview({ ...state.cover, zoom: Number($('cover-zoom').value) }));
$('cover-zoom').addEventListener('change', () => edit(setCover(state, { zoom: Number($('cover-zoom').value) })));

let grip = null;
const frameBox = $('cover-frame');
frameBox.addEventListener('pointerdown', (event) => {
  if (grip) return;
  frameBox.setPointerCapture(event.pointerId);
  grip = { id: event.pointerId, left: event.clientX, top: event.clientY, from: state.cover, to: null };
});
frameBox.addEventListener('pointermove', (event) => {
  if (event.pointerId !== grip?.id) return;
  grip.to = drag(frameBox.querySelector('img'), grip.from, event.clientX - grip.left, event.clientY - grip.top);
  preview(grip.to);
});
for (const type of ['pointerup', 'pointercancel']) {
  frameBox.addEventListener(type, (event) => {
    if (event.pointerId !== grip?.id) return;
    const { to } = grip;
    grip = null;
    if (to) edit(setCover(state, to));
  });
}

// Se o Dia deslizar, a foto acompanha a data.
main.addEventListener('scroll', () => { $('cover').style.transform = `translateY(${-main.scrollTop}px)`; }, { passive: true });

/* ---------- Excel ---------- */

const isApple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// No iPhone, uma app instalada não tem descargas: usa o menu Partilhar, que inclui "Guardar em Ficheiros".
async function saveFile(file) {
  if (isApple && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'Ficheiro entregue.';
    } catch (error) {
      if (error.name === 'AbortError') return '';
    }
  }
  const url = URL.createObjectURL(file);
  el('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return `Guardado como “${file.name}”.`;
}

$('export-excel').addEventListener('click', async () => {
  const note = $('export-note');
  $('export-excel').disabled = true;
  try {
    const blob = buildWorkbook(buildRows(state, today));
    note.textContent = await saveFile(new File([blob], `Some Calculations ${today}.xlsx`, { type: blob.type }));
  } catch (error) {
    console.error(error);
    note.textContent = 'Não consegui criar o ficheiro. Tenta outra vez.';
  } finally {
    $('export-excel').disabled = false;
  }
});

/* ---------- Atualizações ---------- */

let reloading = false;
const swReady = 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => null)
  : Promise.resolve(null);

function watchWorker(worker) {
  const show = () => {
    if (worker.state !== 'installed' || !navigator.serviceWorker.controller) return;
    $('banner-text').textContent = 'Há uma versão nova.';
    $('banner-update').hidden = false;
    $('banner').hidden = false;
  };
  show();
  worker.addEventListener('statechange', show);
}

swReady.then((reg) => {
  if (!reg) return;
  if (reg.waiting) watchWorker(reg.waiting);
  reg.addEventListener('updatefound', () => reg.installing && watchWorker(reg.installing));
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) location.reload(); });
  reg.update().catch(() => {});
});

const installed = (worker) => new Promise((resolve, reject) => {
  const check = () => {
    if (worker.state === 'redundant') reject(new Error('instalação falhou'));
    else if (worker.state !== 'installing') resolve();
  };
  check();
  worker.addEventListener('statechange', check);
});

const within = (ms, promise) => Promise.race([
  promise,
  new Promise((_, reject) => { setTimeout(() => reject(new Error('demorou demasiado')), ms); }),
]);

// Procura e instala. Devolve a versão publicada se não havia nada para instalar; caso contrário a página recarrega.
async function installLatest(onInstall) {
  const reg = await swReady;
  let latest = null;
  try {
    const res = await fetch('version.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`version.json: ${res.status}`);
    latest = (await res.json()).version;
    await reg?.update();
  } catch (error) {
    // Sem rede ainda se pode ativar uma versão já descarregada.
    if (!reg?.waiting) throw error;
  }
  const worker = reg?.installing ?? reg?.waiting;
  if (!worker) return latest;
  onInstall?.(latest);
  await within(60_000, installed(worker));
  reloading = true;
  worker.postMessage('ativar');
  // O recarregamento interrompe esta espera. Se ela acabar, é porque algo falhou.
  return within(10_000, new Promise(() => {}));
}

$('update').addEventListener('click', async () => {
  const note = $('update-note');
  $('update').disabled = true;
  $('banner').hidden = true;
  note.textContent = 'A procurar…';
  try {
    const latest = await installLatest((v) => { note.textContent = v ? `A instalar a v${v}…` : 'A instalar…'; });
    note.textContent = latest === VERSION
      ? 'Já tens a versão mais recente.'
      : `A v${latest} ainda está a ser publicada. Tenta daqui a uns minutos.`;
  } catch {
    note.textContent = 'A atualização não correu bem. Confirma se tens rede e tenta outra vez.';
  } finally {
    $('update').disabled = false;
  }
});

// Pelo aviso, a app volta ao ecrã Dia. Só vai às Definições se for preciso tentar outra vez.
$('banner-update').addEventListener('click', async () => {
  $('banner-text').textContent = 'A atualizar…';
  $('banner-update').hidden = true;
  go('dia');
  try {
    await installLatest();
    location.reload();
  } catch {
    $('banner').hidden = true;
    go('definicoes');
    $('update-note').textContent = 'A atualização não correu bem. Toca em “Atualizar a app” para tentar outra vez.';
  }
});

/* ---------- Gestos ---------- */

main.addEventListener('click', (event) => {
  const counter = event.target.closest('[data-delta]');
  if (counter) {
    const { field } = counter.dataset;
    const before = state;
    const delta = Number(counter.dataset.delta);
    edit(field === 'times' ? changeTimes(state, selected, delta) : changeDay(state, selected, field, delta));
    if (state === before) return;
    navigator.vibrate?.(12);
    const value = $(`value-${field}`);
    value.classList.remove('bump');
    void value.offsetWidth;
    value.classList.add('bump');
    $('announce').textContent = `${NAMES[field]}: ${value.textContent}`;
    return;
  }
  const day = event.target.closest('[data-day]');
  if (day) {
    selected = day.dataset.day;
    render();
    if (['#historico', '#dashboard'].includes(location.hash)) go('dia');
  }
});

$('start').addEventListener('change', () => {
  const { value } = $('start');
  if (isDateKey(value) && value <= today && value >= '2000-01-01') edit(setStart(state, value));
  else $('start').value = state.start.value;
});
$('status').addEventListener('click', () => { go('definicoes'); });

document.querySelector('nav').addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link) return;
  event.preventDefault();
  go(link.hash.slice(1));
});
addEventListener('hashchange', () => showView());

// Um ecrã que cabe inteiro não desliza; os mais longos continuam a deslizar na vertical.
const fit = new ResizeObserver(() => main.classList.toggle('still', main.scrollHeight <= main.clientHeight + 1));
for (const node of [main, ...main.children]) fit.observe(node);

// O Safari ignora o bloqueio de zoom do viewport; este evento só existe nele.
document.addEventListener('gesturestart', (event) => event.preventDefault());
let lastWidth = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === lastWidth) return;
  lastWidth = innerWidth;
  drawDashboard();
});
addEventListener('online', () => { renderSync(); scheduleSync(0); });
addEventListener('offline', renderSync);
addEventListener('storage', (event) => {
  if (event.key === KEYS.data) state = loadState();
  if (event.key === KEYS.config) config = JSON.parse(event.newValue ?? 'null');
  render();
});
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') {
    if (config && !isSynced()) scheduleSync(0);
    return;
  }
  refreshToday();
  scheduleSync(0);
  (await swReady)?.update().catch(() => {});
});
setInterval(refreshToday, 30_000);

// Com a app aberta, vai buscar o que o outro telemóvel registou. Depois de um erro espera mais tempo.
setInterval(() => {
  if (document.visibilityState !== 'visible' || !navigator.onLine) return;
  const wait = sync.error && !sync.error.offline ? 300_000 : 14_000;
  if (Date.now() - sync.at >= wait) runSync();
}, 15_000);

$('version').textContent = `v${VERSION}`;
navigator.storage?.persist?.();
render();
showView(false);
scheduleSync(0);
