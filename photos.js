// Fotos: reduzir, guardar no telemóvel (IndexedDB) e enquadrar a capa.
const PHOTOS = 'fotos';
const THUMBS = 'miniaturas';
const KEYS = 'chaves';
const THUMB_SIDE = 240;

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let opening;
async function table(name, mode) {
  opening ??= (() => {
    const request = indexedDB.open('somecalculations', 3);
    request.onupgradeneeded = () => {
      for (const store of [PHOTOS, THUMBS, KEYS]) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    return done(request).then((db) => {
      // Deixa uma versão mais recente da app, aberta noutro lado, mudar a base de dados.
      db.onversionchange = () => { db.close(); opening = null; };
      return db;
    });
  })();
  try {
    return (await opening).transaction(name, mode).objectStore(name);
  } catch (error) {
    // O iPhone pode fechar a base de dados com a app em fundo: abre outra vez no próximo pedido.
    opening = null;
    throw error;
  }
}

const asBlob = (buffer) => new Blob([buffer], { type: 'image/jpeg' });

// A v0.0.8 guardava a capa só pelo identificador, sem o prefixo.
const oldKey = (name) => name.replace(/^capa-/, '');

export async function getPhoto(name) {
  const photo = await done((await table(PHOTOS, 'readonly')).get(name))
    ?? await done((await table(PHOTOS, 'readonly')).get(oldKey(name)));
  return photo ? asBlob(photo.buffer) : null;
}
export async function putPhoto(name, buffer) {
  await done((await table(PHOTOS, 'readwrite')).put({ buffer }, name));
}
export async function removePhoto(name) {
  await done((await table(PHOTOS, 'readwrite')).delete(name));
  await done((await table(PHOTOS, 'readwrite')).delete(oldKey(name)));
  await done((await table(THUMBS, 'readwrite')).delete(name));
}
export const photoKeys = async () => new Set(await done((await table(PHOTOS, 'readonly')).getAllKeys()));
export const hasPhoto = (keys, name) => keys.has(name) || keys.has(oldKey(name));

// A chave da encriptação, tal como o browser a guarda: utilizável mas não legível.
export const loadKey = async () => done((await table(KEYS, 'readonly')).get('atual'));
export const saveKey = async (key) => done((await table(KEYS, 'readwrite')).put(key, 'atual'));
export const forgetKey = async () => done((await table(KEYS, 'readwrite')).delete('atual'));

// As miniaturas são pequenas, por isso carregam-se todas de uma vez. Cada uma é a foto inteira: { buffer, ratio }.
// Até à v0.1.3 eram só o buffer de um quadrado já cortado, que vem aqui com ratio 0 para se voltar a fazer.
export async function putThumb(name, thumb) {
  await done((await table(THUMBS, 'readwrite')).put(thumb, name));
}
export async function allThumbs() {
  const names = await done((await table(THUMBS, 'readonly')).getAllKeys());
  const saved = await done((await table(THUMBS, 'readonly')).getAll());
  return names.map((name, i) => [name, { blob: asBlob(saved[i].buffer ?? saved[i]), ratio: saved[i].ratio ?? 0 }]);
}

async function redraw(blob, size) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const { naturalWidth: w, naturalHeight: h } = image;
    const box = size(w, h);
    canvas.width = box.width;
    canvas.height = box.height;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    // Um PNG transparente ficaria preto em JPEG.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, box.width, box.height);
    context.drawImage(image, 0, 0, box.width, box.height);
    const out = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', .82); });
    return { buffer: await out.arrayBuffer(), ratio: w / h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Redesenhar a foto deixa de fora tudo o que vinha escondido no ficheiro, incluindo o local onde foi tirada.
const scaled = (w, h, scale) => ({ width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) });
export const shrink = async (file, side) => (await redraw(file, (w, h) => scaled(w, h, Math.min(1, side / Math.max(w, h))))).buffer;
export const thumbnail = (buffer) => redraw(asBlob(buffer), (w, h) =>
  scaled(w, h, Math.min(THUMB_SIDE / Math.min(w, h), (THUMB_SIDE * 3) / Math.max(w, h))));

/* Fotos do dia, numa moldura quadrada. zoom 1 enche a moldura; menos do que isso mostra mais foto, com margens. */

// Tamanho da foto, com o lado da moldura a valer 1.
const spread = (ratio, zoom) => ({ w: Math.max(1, ratio) * zoom, h: Math.max(1, 1 / ratio) * zoom });
// O zoom que mostra a foto inteira.
export const wholeZoom = (ratio) => Math.min(ratio, 1 / ratio);

export function place(image, { x, y, zoom }, ratio) {
  const { w, h } = spread(ratio || 1, zoom);
  Object.assign(image.style, {
    position: 'absolute',
    maxWidth: 'none',
    width: `${w * 100}%`,
    height: `${h * 100}%`,
    left: `${x * (1 - w) * 100}%`,
    top: `${y * (1 - h) * 100}%`,
  });
}

// Novo enquadramento: aproxima à volta do centro da moldura e desloca dx, dy (em lados da moldura).
export function reframe({ x, y, zoom }, ratio, next, dx = 0, dy = 0) {
  const to = Math.min(4, Math.max(wholeZoom(ratio), next));
  const a = spread(ratio, zoom);
  const b = spread(ratio, to);
  const move = (at, before, after, delta) => {
    // Sem nada por mostrar deste lado, a foto fica ao centro.
    if (after - 1 < 1e-4) return .5;
    const center = (at * (before - 1) + .5) / before;
    return Math.min(1, Math.max(0, (center * after - .5 - delta) / (after - 1)));
  };
  return { x: move(x, a.w, b.w, dx), y: move(y, a.h, b.h, dy), zoom: to };
}

// x e y vão de 0 a 1 (margem a margem). Com a mesma origem no zoom, a foto nunca deixa espaço vazio.
export function frame(image, { x, y, zoom }) {
  const at = `${x * 100}% ${y * 100}%`;
  image.style.objectPosition = at;
  image.style.transformOrigin = at;
  image.style.transform = `scale(${zoom})`;
}

// O enquadramento é escolhido numa moldura com a forma da capa de um telemóvel fechado. Noutras formas adapta-se:
// numa capa muito larga guarda a parte de cima do que se escolheu, onde costumam estar as caras;
// numa capa ao alto mostra a altura toda da foto, à volta do centro escolhido.
const FRAME = { w: 390, h: 224 };
export function adapt({ x, y, zoom }, { w, h, nw, nh }) {
  const ratio = w / h;
  if (!nw || !h || (ratio > 1.2 && ratio < 2.2)) return { x, y, zoom };
  const chosen = Math.max(FRAME.w / nw, FRAME.h / nh) * zoom;
  const box = { w: FRAME.w / chosen, h: FRAME.h / chosen };
  const left = x * (nw - box.w);
  const top = y * (nh - box.h);
  const cover = Math.max(w / nw, h / nh);
  const wide = ratio >= 2.2;
  const scale = wide ? Math.max(cover, w / box.w) : cover;
  const at = (start, spare) => (spare < 1e-6 ? .5 : Math.min(1, Math.max(0, start / spare)));
  return {
    x: at(left + (box.w - w / scale) / 2, nw - w / scale),
    y: at(wide ? top : top + (box.h - h / scale) / 2, nh - h / scale),
    zoom: scale / cover,
  };
}

// Nova posição depois de arrastar a capa dx, dy píxeis dentro da moldura.
export function drag(image, { x, y, zoom }, dx, dy) {
  const { clientWidth: w, clientHeight: h, naturalWidth, naturalHeight } = image;
  const scale = Math.max(w / naturalWidth, h / naturalHeight) * zoom;
  const move = (at, delta, extra) => (extra < 1 ? at : Math.min(1, Math.max(0, at - delta / extra)));
  return { x: move(x, dx, naturalWidth * scale - w), y: move(y, dy, naturalHeight * scale - h), zoom };
}
