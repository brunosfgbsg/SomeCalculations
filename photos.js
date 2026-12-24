// Foto de capa: reduzir, guardar no telemóvel (IndexedDB) e enquadrar.
const STORE = 'fotos';
const MAX_SIDE = 1600;

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let opening;
async function table(mode) {
  opening ??= (() => {
    const request = indexedDB.open('somecalculations', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    return done(request);
  })();
  try {
    return (await opening).transaction(STORE, mode).objectStore(STORE);
  } catch (error) {
    // O iPhone pode fechar a base de dados com a app em fundo: abre outra vez no próximo pedido.
    opening = null;
    throw error;
  }
}

// Cada registo é { buffer, sent }: a imagem e se já está no GitHub.
export const getPhoto = async (id) => done((await table('readonly')).get(id));
export const putPhoto = async (id, photo) => done((await table('readwrite')).put(photo, id));
export const removePhoto = async (id) => done((await table('readwrite')).delete(id));
export const photoIds = async () => done((await table('readonly')).getAllKeys());

// Redesenhar a foto deixa de fora tudo o que vinha escondido no ficheiro, incluindo o local onde foi tirada.
export async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', .82); });
    return await blob.arrayBuffer();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// x e y vão de 0 a 1 (margem a margem). Com a mesma origem no zoom, a foto nunca deixa espaço vazio.
export function frame(image, { x, y, zoom }) {
  const at = `${x * 100}% ${y * 100}%`;
  image.style.objectPosition = at;
  image.style.transformOrigin = at;
  image.style.transform = `scale(${zoom})`;
}

// Nova posição depois de arrastar a foto dx, dy píxeis dentro da moldura.
export function drag(image, { x, y, zoom }, dx, dy) {
  const { clientWidth: w, clientHeight: h, naturalWidth, naturalHeight } = image;
  const scale = Math.max(w / naturalWidth, h / naturalHeight) * zoom;
  const move = (at, delta, extra) => (extra < 1 ? at : Math.min(1, Math.max(0, at - delta / extra)));
  return { x: move(x, dx, naturalWidth * scale - w), y: move(y, dy, naturalHeight * scale - h), zoom };
}
