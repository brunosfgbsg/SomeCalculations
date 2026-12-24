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

// As miniaturas são pequenas, por isso carregam-se todas de uma vez.
export async function putThumb(name, buffer) {
  await done((await table(THUMBS, 'readwrite')).put(buffer, name));
}
export async function allThumbs() {
  const names = await done((await table(THUMBS, 'readonly')).getAllKeys());
  const buffers = await done((await table(THUMBS, 'readonly')).getAll());
  return names.map((name, i) => [name, asBlob(buffers[i])]);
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
    // Preenche a caixa e corta o que sobra, ao centro.
    const scale = Math.max(box.width / w, box.height / h);
    context.drawImage(image, (box.width - w * scale) / 2, (box.height - h * scale) / 2, w * scale, h * scale);
    const out = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', .82); });
    return await out.arrayBuffer();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Redesenhar a foto deixa de fora tudo o que vinha escondido no ficheiro, incluindo o local onde foi tirada.
export const shrink = (file, side) => redraw(file, (w, h) => {
  const scale = Math.min(1, side / Math.max(w, h));
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
});
export const thumbnail = (buffer) => redraw(asBlob(buffer), () => ({ width: THUMB_SIDE, height: THUMB_SIDE }));

// x e y vão de 0 a 1 (margem a margem). Com a mesma origem no zoom, a foto nunca deixa espaço vazio.
export function frame(image, { x, y, zoom }) {
  const at = `${x * 100}% ${y * 100}%`;
  image.style.objectPosition = at;
  image.style.transformOrigin = at;
  image.style.transform = `scale(${zoom})`;
}

// Nova posição depois de arrastar a foto dx, dy píxeis dentro da moldura.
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

export function drag(image, { x, y, zoom }, dx, dy) {
  const { clientWidth: w, clientHeight: h, naturalWidth, naturalHeight } = image;
  const scale = Math.max(w / naturalWidth, h / naturalHeight) * zoom;
  const move = (at, delta, extra) => (extra < 1 ? at : Math.min(1, Math.max(0, at - delta / extra)));
  return { x: move(x, dx, naturalWidth * scale - w), y: move(y, dy, naturalHeight * scale - h), zoom };
}
