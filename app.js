import {
  addDays, addDevice, addPast, autoTimes, buildRows, changeDay, changeTimes, dayTimes, emptyState, firstDay, fromKey, getDay, getFraming, isDateKey,
  periods, photoName, photoNames, serialize, setCover, setFraming, setPhoto, setStart, setZero, summarize, toKey, upgradeLocal, zeroName,
} from './core.js';
import { renderDashboard } from './charts.js';
import { buildWorkbook } from './excel.js';
import { readWorkbook } from './importar.js';
import {
  SyncError, checkRepo, deletePhoto, downloadPhoto, readFile, syncOnce, unlock, uploadPhoto,
} from './github.js';
import {
  adapt, allThumbs, drag, forgetKey, frame, getPhoto, hasPhoto, loadKey, photoKeys, place, putPhoto, putThumb, reframe, removePhoto, saveKey, shrink, thumbnail, wholeZoom,
} from './photos.js';
import { ENCRYPTED, deriveKey, newLock } from './vault.js';
import { VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
const KEYS = { data: 'sc.dados', synced: 'sc.sincronizado', config: 'sc.github', send: 'sc.fotosPorEnviar', trash: 'sc.fotosPorApagar', device: 'sc.aparelho' };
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
let year = 'atual';
// Os dias dos anos anteriores só se alteram depois de tocar em Editar, e um de cada vez.
let unlocked = '';
const isLocked = (key) => key < state.start.value && key !== unlocked;
let config = JSON.parse(localStorage.getItem(KEYS.config) ?? 'null');
let sync = { busy: false, again: false, error: null, at: 0 };

// Listas de nomes de fotos com trabalho por fazer no GitHub.
const list = (key) => JSON.parse(localStorage.getItem(key) ?? '[]');
const listAdd = (key, names) => names.length && localStorage.setItem(key, JSON.stringify([...new Set([...list(key), ...names])]));
const listRemove = (key, name) => localStorage.setItem(key, JSON.stringify(list(key).filter((n) => n !== name)));

const isSynced = () => localStorage.getItem(KEYS.synced) === serialize(state);

function store(next) {
  try {
    localStorage.setItem(KEYS.data, serialize(next));
  } catch {
    $('announce').textContent = 'Não consegui guardar: o telemóvel não tem espaço.';
    $('status').textContent = 'Não guardado: sem espaço';
    return false;
  }
  // Uma foto que deixou de ser usada, aqui ou no outro telemóvel, fica marcada para sair dos dois lados.
  const used = new Set(photoNames(next));
  listAdd(KEYS.trash, photoNames(state).filter((name) => !used.has(name)));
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
const shortMonth = format({ month: 'short' });
const monthName = format({ month: 'long', year: 'numeric' });
const decimals = new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const stat = (n) => (n === null ? '–' : decimals.format(n));

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// A faixa vai de há dois meses até hoje. Num dia mais antigo, mostra um mês para cada lado.
const DAYS_BACK = 60;
function weekRange() {
  const recent = addDays(today, -DAYS_BACK);
  let from = selected < recent ? addDays(selected, -DAYS_BACK / 2) : recent;
  let to = selected < recent ? addDays(selected, DAYS_BACK / 2) : today;
  if (to > today) to = today;
  const first = firstDay(state, today);
  if (from < first) from = first;
  // Com poucos dias de registos, a faixa aparece na mesma cheia.
  if (from > addDays(to, -7)) from = addDays(to, -7);
  return { from, to, first };
}

let strip = { from: '', to: '', selected: '' };

function renderWeek() {
  const { from, to, first } = weekRange();
  const moved = from !== strip.from || to !== strip.to;
  if (moved) {
    const buttons = [];
    for (let key = from; key <= to; key = addDays(key, 1)) {
      const date = fromKey(key);
      const start = date.getDate() === 1;
      const button = el('button', { type: 'button' },
        el('span', { textContent: (start ? shortMonth : weekday).format(date).replace('.', '').slice(0, 3), className: start ? 'month-start' : '' }),
        el('b', { textContent: date.getDate() }),
        el('i'));
      button.dataset.day = key;
      buttons.push(button);
    }
    $('week').replaceChildren(...buttons);
  }
  // Os botões mantêm-se de uma vez para a outra, para não interromper o deslizar.
  for (const button of $('week').children) {
    const key = button.dataset.day;
    const day = getDay(state, key);
    button.className = dayTimes(day) ? 'day used' : 'day';
    button.disabled = key < first;
    button.setAttribute('aria-pressed', key === selected);
    button.setAttribute('aria-label', `${longDate.format(fromKey(key))}, ${day.myp + day.eu} no total`);
  }
  const jumped = strip.selected !== selected;
  strip = { from, to, selected };
  if (moved || jumped) revealDay(moved);
}

// Traz o dia escolhido para a vista. Se já se vê inteiro, a faixa fica onde está.
function revealDay(always = true) {
  const box = $('week');
  const button = box.querySelector('[aria-pressed="true"]');
  if (!button || !box.clientWidth) return;
  const left = button.offsetLeft - box.offsetLeft;
  const seen = left >= box.scrollLeft - 1 && left + button.offsetWidth <= box.scrollLeft + box.clientWidth + 1;
  if (always || !seen) box.scrollLeft = left - (box.clientWidth - button.offsetWidth) / 2;
}

function renderDay(summary) {
  const day = getDay(state, selected);
  const locked = isLocked(selected);
  $('day-title').textContent = capital(longDate.format(fromKey(selected)));
  renderWeek();
  for (const [field, name] of [['myp', 'MyP'], ['eu', 'Eu']]) {
    $(`value-${field}`).textContent = day[field];
    document.querySelector(`.petal[data-field=${field}]`).disabled = locked;
    document.querySelector(`.petal[data-field=${field}]`).setAttribute('aria-label', `Juntar um a ${name}. Tem ${day[field]}.`);
    document.querySelector(`.minus[data-field=${field}]`).disabled = locked || day[field] === 0;
  }
  $('day-total').textContent = day.myp + day.eu;
  const times = dayTimes(day);
  $('value-times').textContent = times;
  $('times-note').textContent = times === autoTimes(day) ? 'automático' : 'alterado';
  document.querySelector('.minus[data-field=times][data-delta="-1"]').disabled = locked || times === autoTimes(day);
  document.querySelector('.minus[data-field=times][data-delta="1"]').disabled = locked;
  $('past').hidden = selected >= state.start.value;
  $('past-text').textContent = locked ? `Dia de ${selected.slice(0, 4)}, bloqueado` : `A editar um dia de ${selected.slice(0, 4)}`;
  $('past-edit').textContent = locked ? 'Editar' : 'Concluir';
  renderDayPhoto(times);
  // As médias são do período atual, por isso não aparecem nos dias dos anos anteriores.
  $('stats').hidden = selected < state.start.value;
  $('stat-tt').textContent = stat(summary.tripsPerTime);
  $('stat-td').textContent = stat(summary.timesPerDay);
  $('stat-pd').textContent = stat(summary.tripsPerDay);
}

// A foto que se mostra num dia: a dele, ou a imagem dos dias a zero. Sem Times, a foto guardada fica escondida.
const photoOf = (key) => (dayTimes(getDay(state, key)) ? photoName(state, key) : '');
const pictureOf = (key) => (dayTimes(getDay(state, key)) ? photoName(state, key) : zeroName(state));

// Miniatura já enquadrada. A imagem dos dias a zero não tem enquadramento próprio.
const CENTERED = { x: .5, y: .5, zoom: 1 };
function framed(image, key) {
  const { src, ratio } = thumbs.get(pictureOf(key));
  if (image.getAttribute('src') !== src) image.src = src;
  place(image, photoOf(key) ? getFraming(state, key) : CENTERED, ratio);
  return image;
}
const thumbImage = (key) => (thumbs.has(pictureOf(key)) ? framed(el('img', { alt: '' }), key) : null);

// Miniatura que abre a foto, ou um + que leva ao dia a que ela falta.
function photoButton(row, closed) {
  const name = pictureOf(row.key);
  if (!name && (!row.times || closed)) return '';
  const label = longDate.format(fromKey(row.key));
  const button = el('button', { type: 'button', className: name ? 'mini' : 'mini missing', textContent: name ? '' : '+' });
  button.setAttribute('aria-label', name ? `Ver a imagem de ${label}` : `Juntar a foto de ${label}`);
  if (name) {
    button.dataset.photo = row.key;
    const image = thumbImage(row.key);
    if (image) button.append(image);
  } else button.dataset.day = row.key;
  return button;
}

// O mesmo ano fica escolhido no Dashboard e no Histórico.
const shownPeriod = () => {
  const all = periods(state, today);
  return all.find((p) => p.id === year) ?? all.at(-1);
};

function renderYears() {
  const all = periods(state, today);
  const { id } = shownPeriod();
  for (const box of document.querySelectorAll('.years')) {
    box.hidden = all.length < 2;
    const focused = box.contains(document.activeElement) && document.activeElement.dataset.year;
    box.replaceChildren(...all.map((p) => {
      const button = el('button', { type: 'button', textContent: p.name });
      button.dataset.year = p.id;
      button.setAttribute('aria-pressed', p.id === id);
      return button;
    }));
    if (focused) box.querySelector(`[data-year="${focused}"]`)?.focus();
  }
}

// Quando falta pouco para o ecrã Dia caber inteiro, encolhe as pétalas e a capa em vez de deslizar.
// Se mesmo assim ficasse muito de fora (mais de STILL_WORTH), fica tudo no tamanho normal e desliza.
const PETAL_MIN = 136;
const PETAL_GOOD = 170;
const COVER_TRIM = 60;
const STILL_WORTH = 72;
let fitted = '';

function fitDay(force = false) {
  if ($('view-dia').hidden) {
    document.body.style.removeProperty('--foot');
    fitted = '';
    return;
  }
  const parts = ['past', 'moment', 'stats'].map((id) => $(id).hidden);
  const covered = document.body.classList.contains('has-cover');
  // O título pode ocupar uma ou duas linhas, conforme o dia.
  const now = [innerWidth, innerHeight, main.clientHeight, covered, $('day-title').offsetHeight, ...parts].join();
  if (now === fitted && !force) return;
  fitted = now;

  const { style } = document.body;
  for (const name of ['--petal', '--petals', '--trim', '--foot']) style.removeProperty(name);
  let over = main.scrollHeight - main.clientHeight;
  if (over <= 0) return;
  const petals = document.querySelector('.petals');
  const natural = petals.offsetHeight;
  const width = petals.offsetWidth;
  // Com a capa ao lado, encolhê-la não dá espaço aos controlos.
  const canTrim = covered && getComputedStyle($('day-title')).position !== 'fixed' ? COVER_TRIM : 0;
  const take = (limit) => {
    const part = Math.min(over, Math.max(0, limit));
    over -= part;
    return part;
  };
  const foot = take(16);
  let petal = natural - take(natural - PETAL_GOOD);
  const trim = take(canTrim);
  petal -= take(petal - PETAL_MIN);
  if (over > STILL_WORTH) return;
  style.setProperty('--foot', `${24 - foot}px`);
  style.setProperty('--trim', `${trim}px`);
  if (petal < natural) {
    style.setProperty('--petal', `${petal}px`);
    // Abaixo de um quadrado, a pétala estreita também, para não ficar achatada.
    style.setProperty('--petals', `${Math.min(width, petal * 2 + 2)}px`);
  }
}

function renderHistory(rows, summary, closed) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  $('history-lead').textContent =
    `${plural(summary.trips, 'trip', 'trips')} e ${plural(summary.times, 'time', 'times')} em ${plural(summary.days, 'dia', 'dias')}.`;
  // Os anos anteriores não têm fotos, por isso não se pedem.
  const missing = closed ? 0 : rows.filter((row) => row.times && !photoName(state, row.key)).length;
  $('history-missing').textContent = missing ? `${missing === 1 ? 'Falta a foto de 1 dia' : `Faltam as fotos de ${missing} dias`}. Toca em + para a juntar.` : '';

  const months = new Map();
  for (const row of [...rows].reverse()) {
    const month = row.key.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }
  const heads = ['Dia', 'MyP', 'Eu', 'Total', 'Tot MyP', 'Tot Eu', 'Times', 'Foto'];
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
      return el('tr', { className: row.times ? 'on' : '' }, el('th', { scope: 'row' }, open),
        cell(row.myp), cell(row.eu), cell(row.total, true), cell(row.totMyp), cell(row.totEu), cell(row.times),
        el('td', {}, photoButton(row, closed)));
    })))));
}

function renderSync() {
  let label = 'Guardado no telemóvel';
  if (config) {
    if (sync.error?.offline || !navigator.onLine) label = 'Sem rede, guardado aqui';
    else if (sync.error) label = 'Sincronização com erro';
    else if (!isSynced()) label = 'A sincronizar…';
    else if (list(KEYS.send).length) label = 'A enviar fotos…';
    else label = config.salt ? 'Sincronizado' : 'Falta encriptar';
  }
  $('status').textContent = label;
  const locked = Boolean(config?.salt) && sync.error?.reason === 'password';
  const protecting = Boolean(config) && !config.salt;
  $('sync-form').hidden = Boolean(config?.salt) && !locked;
  $('sync-intro').hidden = Boolean(config);
  $('protect-intro').hidden = !protecting;
  $('password-intro').hidden = !locked;
  $('sync-steps').hidden = locked;
  $('sync-where').hidden = locked;
  $('repo').required = !locked;
  $('token').required = !locked;
  $('connect').textContent = locked ? 'Abrir' : protecting ? 'Encriptar' : 'Ligar';
  $('sync-on').hidden = !config;
  $('sync-repo').textContent = config?.repo ?? '';
  $('sync-state').textContent = config?.salt ? ', com encriptação.' : ', sem encriptação.';
  renderCounts();
  if (config) {
    $('sync-note').textContent = sync.error?.offline || !navigator.onLine
      ? 'Sem rede. A app sincroniza assim que voltar a haver ligação.'
      : sync.error?.message ?? (isSynced() && !list(KEYS.send).length ? 'Está tudo guardado no GitHub.' : '');
  }
}

// Os gráficos precisam da largura real, por isso só se desenham à vista.
function drawDashboard() {
  if (!$('view-dashboard').hidden) renderDashboard($('dashboard'), buildRows(state, today, shownPeriod()), shownPeriod().id !== 'atual', (key) => (photoOf(key) ? thumbImage(key) : null));
  if (!$('view-dashboard').hidden) renderMemory();
}

function render() {
  const period = shownPeriod();
  const rows = buildRows(state, today, period);
  renderDay(summarize(buildRows(state, today)));
  renderYears();
  renderHistory(rows, summarize(rows), period.id !== 'atual');
  drawDashboard();
  renderCover();
  renderZero();
  renderSync();
  fitDay();
  if (document.activeElement !== $('start')) $('start').value = state.start.value;
  $('start').max = today;
}

// Troca de ecrã sem criar histórico: no iPhone, o gesto a partir da margem não tem para onde voltar.
function go(view) {
  history.replaceState(null, '', `#${view}`);
  showView();
}

function showView(focus = true) {
  if (unlocked && location.hash !== '#dia') {
    unlocked = '';
    render();
  }
  const hash = location.hash.slice(1);
  const view = VIEWS.includes(hash) ? hash : 'dia';
  for (const name of VIEWS) {
    $(`view-${name}`).hidden = name !== view;
    const link = document.querySelector(`nav a[href="#${name}"]`);
    if (name === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  toggleCover();
  if (view === 'dia') revealDay();
  fitDay();
  // A animação de entrada corre só ao abrir o separador, não a cada sincronização.
  $('dashboard').classList.add('enter');
  memory.key = '';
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
  unlocked = '';
  today = now;
  render();
}

/* ---------- Sincronização ---------- */

let syncTimer;
function scheduleSync(delay = 2000) {
  clearTimeout(syncTimer);
  if (config) syncTimer = setTimeout(runSync, delay);
}

let moving = false; // a mudar de repositório: a sincronização normal espera

// A chave da encriptação vive à parte, na base de dados do telemóvel.
async function withKey(current) {
  if (!current.salt) return current;
  const key = await loadKey();
  if (!key) throw new SyncError('Escreve a palavra-passe para abrir os dados encriptados.', 'password');
  return { ...current, key };
}

async function runSync() {
  if (!config || moving) return;
  if (sync.busy) {
    sync.again = true;
    return;
  }
  const current = config;
  sync = { busy: true, again: false, error: sync.error, at: Date.now() };
  renderSync();
  try {
    const text = await syncOnce(await withKey(current), () => state, (next) => {
      // Se entretanto desligou, não mexe nos dados locais.
      if (config === current && store(next)) render();
    });
    sync.error = null;
    if (config === current) {
      localStorage.setItem(KEYS.synced, text);
      await syncPhotos(current, await withKey(current));
    }
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    sync.error = error instanceof SyncError ? error : new SyncError('A sincronização falhou. A app tenta de novo mais tarde.');
  }
  const more = sync.again || (!sync.error && (!isSynced() || list(KEYS.send).length > 0));
  sync.busy = false;
  if (config !== current) sync.error = null;
  renderSync();
  if (more) scheduleSync();
}

const defaultRepo = () => {
  const { hostname } = location;
  const owner = hostname.endsWith('.github.io') ? hostname.split('.')[0] : 'brunosfgbsg';
  return `${owner}/SomeCalculations-cofre`;
};

$('repo').value = defaultRepo();
$('link-repo').href = `https://github.com/new?${new URLSearchParams({ name: defaultRepo().split('/')[1], visibility: 'private' })}`;
$('link-token').href = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Some Calculations cofre', target_name: defaultRepo().split('/')[0], expires_in: '365', contents: 'write',
})}`;

// Abre (ou cria, se ainda não houver dados) o repositório encriptado com esta palavra-passe.
async function openVault(repo, token, password) {
  await checkRepo({ repo, token });
  const file = await readFile({ repo, token });
  if (file && file.raw?.schema !== ENCRYPTED) {
    throw new SyncError('Esse repositório tem dados sem encriptação. Usa um repositório novo e vazio.');
  }
  const { salt, iterations } = file?.raw ?? newLock();
  const key = await deriveKey(password, { salt, iterations });
  if (file) await unlock({ key }, file.raw);
  return { next: { repo, token, salt, iterations }, key };
}

// Antes de sair do repositório antigo, traz de lá tudo o que este telemóvel ainda não tem.
async function collect(old) {
  try {
    await syncOnce(old, () => state, (next) => { if (store(next)) render(); });
  } catch (error) {
    // Se o antigo já foi apagado, vale o que está no telemóvel, que se junta ao novo.
    if (error.reason === 'gone') return;
    throw error;
  }
  const local = await photoKeys();
  for (const name of photoNames(state)) {
    if (hasPhoto(local, name)) continue;
    const buffer = await downloadPhoto(old, name);
    // null: só o outro telemóvel a tem, e é ele que a leva para o repositório novo.
    if (!buffer) continue;
    if (!name.startsWith('capa-')) await addThumb(name, buffer);
    await putPhoto(name, buffer);
  }
}

$('password-show').addEventListener('change', () => { $('password').type = $('password-show').checked ? 'text' : 'password'; });

$('sync-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const note = $('sync-note');
  const locked = Boolean(config?.salt);
  const repo = locked ? config.repo : $('repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, '');
  const token = locked ? config.token : $('token').value.trim();
  const password = $('password').value;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w-]+$/.test(token)) {
    note.textContent = 'Confirma o repositório (dono/nome) e a chave: um deles não tem o formato certo.';
    return;
  }
  if (password.trim().length < 10) {
    note.textContent = 'A palavra-passe precisa de pelo menos 10 caracteres.';
    return;
  }
  $('connect').disabled = true;
  note.textContent = 'A preparar a encriptação…';
  moving = true;
  let done = false;
  try {
    while (sync.busy) await new Promise((resolve) => { setTimeout(resolve, 100); });
    const { next, key } = await openVault(repo, token, password);
    if (config && !config.salt) {
      note.textContent = 'A juntar tudo o que está no repositório antigo…';
      await collect(config);
    }
    await saveKey(key);
    if (!localStorage.getItem(KEYS.device)) localStorage.setItem(KEYS.device, newId());
    const local = await photoKeys();
    listAdd(KEYS.send, photoNames(state).filter((name) => hasPhoto(local, name)));
    store(addDevice(state, localStorage.getItem(KEYS.device)));
    config = next;
    localStorage.setItem(KEYS.config, JSON.stringify(config));
    localStorage.removeItem(KEYS.synced);
    sync.error = null;
    $('token').value = '';
    $('password').value = '';
    $('password-show').checked = false;
    $('password').type = 'password';
    done = true;
  } catch (error) {
    if (!(error instanceof SyncError)) console.error(error);
    note.textContent = error instanceof SyncError ? error.message : 'Não consegui ativar a encriptação. Nada foi alterado. Tenta outra vez.';
  } finally {
    moving = false;
    $('connect').disabled = false;
  }
  if (done) await runSync();
});

// Mostra se já se pode apagar o repositório antigo: os dois telemóveis ligados e as fotos todas aqui.
async function renderCounts() {
  if (!config?.salt) {
    $('sync-count').textContent = '';
    return;
  }
  const names = photoNames(state);
  const local = await photoKeys().catch(() => new Set());
  const here = names.filter((name) => hasPhoto(local, name)).length;
  const waiting = list(KEYS.send).filter((name) => names.includes(name)).length;
  $('sync-count').textContent = `Telemóveis ligados: ${Object.keys(state.devices).length}. Imagens neste telemóvel: ${here} de ${names.length}. Por enviar: ${waiting}.`;
}

$('sync-now').addEventListener('click', async () => {
  $('sync-now').disabled = true;
  await runSync();
  $('sync-now').disabled = false;
});
$('disconnect').addEventListener('click', () => {
  config = null;
  localStorage.removeItem(KEYS.config);
  localStorage.removeItem(KEYS.synced);
  forgetKey().catch(console.error);
  clearTimeout(syncTimer);
  sync.error = null;
  renderSync();
  $('sync-note').textContent = 'Desligado. Os dados continuam neste telemóvel e no GitHub.';
});

/* ---------- Foto de capa ---------- */

let cover = { id: '', url: '' }; // a foto que está no ecrã

function toggleCover() {
  document.body.classList.toggle('has-cover', Boolean(cover.url) && !$('view-dia').hidden);
  fitDay();
}

// Nas Definições vê-se o enquadramento escolhido; no ecrã Dia adapta-se à forma da capa.
const coverImage = document.querySelector('.cover img');
function showCover(position) {
  frame(document.querySelector('.cover-frame img'), position);
  const { clientWidth: w, clientHeight: h, naturalWidth: nw, naturalHeight: nh } = coverImage;
  frame(coverImage, adapt(position, { w, h, nw, nh }));
}
// Ao abrir, fechar ou rodar o telemóvel, a capa muda de forma.
new ResizeObserver(() => showCover(state.cover)).observe($('cover'));
coverImage.addEventListener('load', () => showCover(state.cover));

async function renderCover() {
  const id = state.cover.value;
  if (cover.id !== id) {
    const photo = id ? await getPhoto(`capa-${id}`).catch(() => null) : null;
    // Entretanto pode ter mudado, ou outra chamada já a pode ter mostrado.
    if (state.cover.value !== id || cover.id === id) return;
    if (cover.url) URL.revokeObjectURL(cover.url);
    // Sem a foto ainda no telemóvel, o id fica vazio para voltar a tentar.
    cover = photo ? { id, url: URL.createObjectURL(photo) } : { id: '', url: '' };
    for (const image of document.querySelectorAll('.cover img, .cover-frame img')) {
      if (cover.url) image.src = cover.url;
      else image.removeAttribute('src');
    }
  }
  const shown = Boolean(cover.url);
  showCover(state.cover);
  $('cover-edit').hidden = !shown;
  $('cover-remove').hidden = !shown;
  $('cover-pick').textContent = shown ? 'Trocar a foto' : 'Escolher foto';
  $('cover-zoom').value = state.cover.zoom;
  $('cover-date').textContent = capital(longDate.format(fromKey(today)));
  toggleCover();
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Uma foto de cada vez. Se entretanto houver números por sincronizar, param e continuam a seguir.
async function syncPhotos(current, cfg) {
  const waiting = () => config !== current || !isSynced();
  const local = await photoKeys();
  for (const name of photoNames(state)) {
    if (waiting()) return;
    if (!hasPhoto(local, name)) {
      const buffer = await downloadPhoto(cfg, name);
      if (!buffer) continue;
      if (!name.startsWith('capa-')) await addThumb(name, buffer);
      await putPhoto(name, buffer);
      render();
    } else if (list(KEYS.send).includes(name)) {
      const photo = await getPhoto(name);
      await uploadPhoto(cfg, name, await photo.arrayBuffer());
      listRemove(KEYS.send, name);
      renderSync();
    }
  }
  for (const name of list(KEYS.trash)) {
    if (waiting()) return;
    if (await deletePhoto(cfg, name)) {
      await removePhoto(name);
      listRemove(KEYS.send, name);
      listRemove(KEYS.trash, name);
    }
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
    const id = newId();
    await putPhoto(`capa-${id}`, await shrink(file, 1600));
    listAdd(KEYS.send, [`capa-${id}`]);
    edit(setCover(state, { value: id, x: .5, y: .5, zoom: 1 }));
    note.textContent = '';
  } catch (error) {
    console.error(error);
    note.textContent = 'Não consegui usar essa foto. Experimenta outra.';
  } finally {
    $('cover-pick').disabled = false;
  }
});
$('cover-remove').addEventListener('click', () => {
  edit(setCover(state, { value: '', x: .5, y: .5, zoom: 1 }));
  $('cover-note').textContent = 'Foto retirada.';
});

// Enquanto se arrasta só muda a imagem; grava-se uma vez, no fim.
const preview = (position) => {
  showCover(position);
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

/* ---------- Uma foto por dia ---------- */

const thumbs = new Map(); // nome da foto → { src, ratio } da miniatura
const keepThumb = (name, blob, ratio) => thumbs.set(name, { src: URL.createObjectURL(blob), ratio });

async function addThumb(name, buffer) {
  const thumb = await thumbnail(buffer);
  await putThumb(name, thumb);
  keepThumb(name, new Blob([thumb.buffer], { type: 'image/jpeg' }), thumb.ratio);
}

function renderDayPhoto(times) {
  const name = pictureOf(selected);
  $('moment').hidden = !times || Boolean(name) || isLocked(selected);
  $('moment-text').textContent = selected < state.start.value ? 'Podes juntar uma foto' : 'Falta a foto deste dia';
  $('moment-open').hidden = !name;
  $('moment-open').dataset.photo = selected;
  const image = $('moment-image');
  image.hidden = !thumbs.has(name);
  if (thumbs.has(name)) framed(image, selected);
}

let photoDay = ''; // o dia a que se está a juntar a foto
const pickPhoto = (key) => {
  photoDay = key;
  $('photo-file').click();
};
$('moment-add').addEventListener('click', () => pickPhoto(selected));

$('photo-file').addEventListener('change', async () => {
  const [file] = $('photo-file').files;
  const key = photoDay;
  $('photo-file').value = '';
  if (!file || !key) return;
  const note = $('viewer').open ? $('viewer-caption') : $('moment-text');
  note.textContent = 'A guardar a foto…';
  try {
    const id = newId();
    const name = `dia-${id}`;
    const buffer = await shrink(file, 1280);
    await addThumb(name, buffer);
    await putPhoto(name, buffer);
    listAdd(KEYS.send, [name]);
    edit(setPhoto(state, key, id));
    $('announce').textContent = 'Foto guardada.';
    if ($('viewer').open) $('viewer').close();
    await openFramer(key);
  } catch (error) {
    console.error(error);
    note.textContent = 'Não consegui usar essa foto. Tenta outra.';
  }
});

/* A imagem dos dias a zero */

function renderZero() {
  const thumb = thumbs.get(zeroName(state));
  $('zero-open').hidden = !thumb;
  if (thumb) {
    $('zero-image').src = thumb.src;
    place($('zero-image'), CENTERED, thumb.ratio);
  }
  $('zero-pick').textContent = thumb ? 'Trocar a imagem' : 'Escolher imagem';
}

$('zero-pick').addEventListener('click', () => $('zero-file').click());
$('zero-file').addEventListener('change', async () => {
  const [file] = $('zero-file').files;
  $('zero-file').value = '';
  if (!file) return;
  try {
    const id = newId();
    const buffer = await shrink(file, 1280);
    await addThumb(`zero-${id}`, buffer);
    await putPhoto(`zero-${id}`, buffer);
    listAdd(KEYS.send, [`zero-${id}`]);
    edit(setZero(state, id));
    $('zero-note').textContent = 'Já aparece nos dias com Times a zero.';
  } catch (error) {
    console.error(error);
    $('zero-note').textContent = 'Não consegui usar essa imagem. Experimenta outra.';
  }
});
$('zero-open').addEventListener('click', async () => {
  $('viewer-title').textContent = 'Dias a zero';
  $('viewer-caption').textContent = '';
  await showPicture(zeroName(state), true);
});

/* Ver em ecrã inteiro */

const viewer = { key: '', name: '', url: '' };
const photoDays = () => Object.keys(state.photos).filter(photoOf).sort();
const caption = (key) => {
  const day = getDay(state, key);
  return `MyP ${day.myp}, Eu ${day.eu}, Times ${dayTimes(day)}`;
};

async function showPicture(name, zero) {
  viewer.name = name;
  $('viewer').classList.toggle('zero', zero);
  $('viewer-actions').hidden = zero;
  if (!$('viewer').open) $('viewer').showModal();
  const photo = await getPhoto(name).catch(() => null);
  if (viewer.name !== name) return;
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  viewer.url = photo ? URL.createObjectURL(photo) : '';
  $('viewer-image').hidden = !photo;
  $('viewer-adjust').hidden = !photo || zero || isLocked(viewer.key);
  if (photo) $('viewer-image').src = viewer.url;
  else $('viewer-caption').textContent = 'Esta foto ainda está a chegar do outro telemóvel.';
}

async function showPhoto(key) {
  viewer.key = key;
  const days = photoDays();
  $('viewer-title').textContent = capital(longDate.format(fromKey(key)));
  $('viewer-caption').textContent = caption(key);
  $('viewer-prev').disabled = key === days[0];
  $('viewer-next').disabled = key === days[days.length - 1];
  $('viewer-remove').textContent = 'Tirar';
  $('viewer-change').hidden = isLocked(key);
  $('viewer-remove').hidden = isLocked(key);
  await showPicture(pictureOf(key), !photoOf(key));
}

const stepPhoto = (n) => {
  const days = photoDays();
  const next = days[days.indexOf(viewer.key) + n];
  if (next) showPhoto(next);
};
$('viewer-prev').addEventListener('click', () => stepPhoto(-1));
$('viewer-next').addEventListener('click', () => stepPhoto(1));
$('viewer-close').addEventListener('click', () => $('viewer').close());
$('viewer-change').addEventListener('click', () => pickPhoto(viewer.key));
// Pede um segundo toque, porque a foto sai dos dois telemóveis.
$('viewer-remove').addEventListener('click', () => {
  if ($('viewer-remove').textContent === 'Tirar') {
    $('viewer-remove').textContent = 'Tirar mesmo?';
    return;
  }
  edit(setPhoto(state, viewer.key, ''));
  $('viewer').close();
});
$('viewer').addEventListener('close', () => {
  viewer.key = '';
  viewer.name = '';
  $('viewer-image').removeAttribute('src');
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  viewer.url = '';
});

/* Ajustar a foto do dia na moldura */

const framer = { key: '', name: '', url: '', ratio: 1, at: null };
const touches = new Map(); // dedos pousados na foto

function showFraming(at) {
  framer.at = at;
  place($('framer-image'), at, framer.ratio);
  $('framer-zoom').value = at.zoom;
}

async function openFramer(key) {
  const name = photoName(state, key);
  const photo = await getPhoto(name);
  if (!photo || !thumbs.has(name)) return;
  const { ratio } = thumbs.get(name);
  Object.assign(framer, { key, name, ratio, url: URL.createObjectURL(photo) });
  $('framer-image').src = framer.url;
  $('framer-zoom').min = wholeZoom(ratio);
  $('framer-zoom').max = 4;
  showFraming(getFraming(state, key));
  $('framer').showModal();
}

$('viewer-adjust').addEventListener('click', () => {
  const { key } = viewer;
  $('viewer').close();
  openFramer(key);
});
$('framer-zoom').addEventListener('input', () => showFraming(reframe(framer.at, framer.ratio, Number($('framer-zoom').value))));
$('framer-cancel').addEventListener('click', () => $('framer').close());
$('framer-save').addEventListener('click', () => {
  // Entretanto o outro telemóvel pode ter trocado ou tirado a foto.
  if (photoName(state, framer.key) === framer.name) edit(setFraming(state, framer.key, framer.at));
  $('framer').close();
});
$('framer').addEventListener('close', () => {
  touches.clear();
  $('framer-image').removeAttribute('src');
  URL.revokeObjectURL(framer.url);
});

// Um dedo arrasta; dois também aproximam e afastam.
const gesture = () => {
  const [a, b = a] = [...touches.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y) };
};
$('framer-box').addEventListener('pointerdown', (event) => {
  if (touches.size === 2) return;
  $('framer-box').setPointerCapture(event.pointerId);
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
});
$('framer-box').addEventListener('pointermove', (event) => {
  if (!touches.has(event.pointerId)) return;
  const before = gesture();
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const after = gesture();
  const side = $('framer-box').clientWidth;
  const zoom = before.gap && after.gap ? framer.at.zoom * (after.gap / before.gap) : framer.at.zoom;
  showFraming(reframe(framer.at, framer.ratio, zoom, (after.x - before.x) / side, (after.y - before.y) / side));
});
for (const type of ['pointerup', 'pointercancel']) {
  $('framer-box').addEventListener(type, (event) => touches.delete(event.pointerId));
}

/* Memória ao acaso, no Dashboard */

const memory = { key: '', name: '', url: '' };

async function renderMemory() {
  const ready = photoDays().filter((key) => thumbs.has(photoName(state, key)));
  const box = $('memory');
  if (!box) return;
  box.hidden = !ready.length;
  if (!ready.length) return;
  if (!ready.includes(memory.key)) memory.key = ready[Math.floor(Math.random() * ready.length)];
  const { key } = memory;
  const name = photoName(state, key);
  if (memory.name !== name) {
    const photo = await getPhoto(name).catch(() => null);
    if (memory.key !== key || memory.name === name) return;
    if (memory.url) URL.revokeObjectURL(memory.url);
    memory.url = photo ? URL.createObjectURL(photo) : '';
    memory.name = photo ? name : '';
  }
  // O dashboard pode ter sido redesenhado enquanto a foto carregava.
  $('memory-open').dataset.photo = key;
  $('memory-open').setAttribute('aria-label', `Ver a foto de ${longDate.format(fromKey(key))}`);
  if (memory.url) {
    $('memory-image').src = memory.url;
    place($('memory-image'), getFraming(state, key), thumbs.get(name).ratio);
  }
  $('memory-title').textContent = capital(longDate.format(fromKey(key)));
  $('memory-caption').textContent = caption(key);
  $('memory-other').hidden = ready.length < 2;
}

function otherMemory() {
  const others = photoDays().filter((key) => key !== memory.key && thumbs.has(photoName(state, key)));
  memory.key = others[Math.floor(Math.random() * others.length)] ?? memory.key;
  renderMemory();
}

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
    const blob = buildWorkbook(periods(state, today).reverse().map((p) => ({ name: p.id === 'atual' ? 'Registos' : p.name, rows: buildRows(state, today, p) })));
    note.textContent = await saveFile(new File([blob], `Some Calculations ${today}.xlsx`, { type: blob.type }));
  } catch (error) {
    console.error(error);
    note.textContent = 'Não consegui criar o ficheiro. Tenta outra vez.';
  } finally {
    $('export-excel').disabled = false;
  }
});

/* ---------- Anos anteriores ---------- */

let imported = null;

function closeImport(note = '') {
  imported = null;
  $('import-review').hidden = true;
  $('import-pick').hidden = false;
  $('import-note').textContent = note;
}

$('import-pick').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async () => {
  const [file] = $('import-file').files;
  $('import-file').value = '';
  if (!file) return;
  $('import-pick').disabled = true;
  $('import-note').textContent = 'A ler o ficheiro…';
  try {
    const list = await readWorkbook(await file.arrayBuffer());
    const { added, kept, recent } = addPast(state, list);
    const days = (n) => (n === 1 ? '1 dia' : `${n} dias`);
    const notes = [
      kept && `${days(kept)} com registo na app ${kept === 1 ? 'fica como está' : 'ficam como estão'}.`,
      recent && `${days(recent)} do período atual ${recent === 1 ? 'fica' : 'ficam'} de fora.`,
    ].filter(Boolean).join(' ');
    if (!added.length) {
      closeImport(`Não há nada novo para guardar. ${notes}`);
      return;
    }
    imported = list;
    const fresh = new Set(added);
    const years = new Map();
    for (const row of list) {
      if (!fresh.has(row.key)) continue;
      const id = row.key.slice(0, 4);
      if (!years.has(id)) years.set(id, []);
      years.get(id).push({ ...row, total: row.myp + row.eu, times: dayTimes(row) });
    }
    const sum = (rows, field) => rows.reduce((n, r) => n + r[field], 0);
    $('import-years').replaceChildren(...[...years].map(([id, rows]) => el('tr', {},
      el('th', { scope: 'row', textContent: id }),
      ...['myp', 'eu', 'total', 'times'].map((field) => el('td', { textContent: sum(rows, field) })))));
    $('import-review').hidden = false;
    $('import-pick').hidden = true;
    $('import-note').textContent = `Confirma os totais antes de guardar. ${notes}`;
  } catch (error) {
    closeImport(error.message);
  } finally {
    $('import-pick').disabled = false;
  }
});
$('import-cancel').addEventListener('click', () => closeImport());
$('import-save').addEventListener('click', () => {
  if (!imported) return;
  // Volta a juntar aqui, porque a sincronização pode ter trazido registos entretanto.
  const { state: next, added } = addPast(state, imported);
  edit(next);
  closeImport(!added.length || state === next
    ? 'Guardado. Os anos já aparecem no Dashboard e no Histórico.'
    : 'Não consegui guardar: o telemóvel não tem espaço.');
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
  const photo = event.target.closest('[data-photo]');
  if (photo) {
    showPhoto(photo.dataset.photo);
    return;
  }
  if (event.target.closest('#memory-other')) {
    otherMemory();
    return;
  }
  const counter = event.target.closest('[data-delta]');
  if (counter) {
    if (isLocked(selected)) return;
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
  const chosen = event.target.closest('[data-year]');
  if (chosen) {
    year = chosen.dataset.year;
    render();
    return;
  }
  const day = event.target.closest('[data-day]');
  if (day) {
    if (day.dataset.day !== selected) unlocked = '';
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
$('past-edit').addEventListener('click', () => {
  unlocked = unlocked ? '' : selected;
  render();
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
  fitDay();
  if (innerWidth === lastWidth) return;
  lastWidth = innerWidth;
  revealDay();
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
document.fonts.ready.then(() => fitDay(true));
setInterval(refreshToday, 30_000);

// Com a app aberta, vai buscar o que o outro telemóvel registou. Depois de um erro espera mais tempo.
setInterval(() => {
  if (document.visibilityState !== 'visible' || !navigator.onLine) return;
  const wait = sync.error && !sync.error.offline ? 300_000 : 14_000;
  if (Date.now() - sync.at >= wait) runSync();
}, 15_000);

// Vindo da v0.0.8, a capa pode ainda não ter sido enviada.
if (localStorage.getItem(KEYS.send) === null) localStorage.setItem(KEYS.send, JSON.stringify(state.cover.value ? [`capa-${state.cover.value}`] : []));
allThumbs().then(async (all) => {
  for (const [name, { blob, ratio }] of all) keepThumb(name, blob, ratio);
  if (all.length) render();
  // As miniaturas antigas eram quadradas: refaz-as a partir da foto inteira.
  const old = all.filter(([, { ratio }]) => !ratio);
  for (const [name] of old) {
    const photo = await getPhoto(name);
    if (photo) await addThumb(name, await photo.arrayBuffer());
  }
  if (old.length) render();
}).catch(console.error);

$('version').textContent = `v${VERSION}`;
navigator.storage?.persist?.();
render();
showView(false);
scheduleSync(0);
