// Encriptação: a palavra-passe dá uma chave AES-GCM que fica no telemóvel e nunca vai para o GitHub.
export const ENCRYPTED = 3; // formato do dados.json encriptado
const ITERATIONS = 600_000;

export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();

export const newLock = () => ({ salt: toBase64(crypto.getRandomValues(new Uint8Array(16))), iterations: ITERATIONS });

// A chave não é exportável: nem a própria app a consegue ler depois de criada.
export async function deriveKey(password, { salt, iterations }) {
  const base = await crypto.subtle.importKey('raw', utf8.encode(password.normalize('NFKC').trim()), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(salt), iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

// O nome vai autenticado com o conteúdo, para um ficheiro não poder passar por outro.
export async function seal(key, name, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(name) }, key, data);
  const out = new Uint8Array(12 + secret.byteLength);
  out.set(iv);
  out.set(new Uint8Array(secret), 12);
  return out.buffer;
}
export function open(key, name, sealed) {
  const bytes = new Uint8Array(sealed);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: utf8.encode(name) }, key, bytes.subarray(12));
}

export const sealText = async ({ key, salt, iterations }, name, text) => JSON.stringify({
  schema: ENCRYPTED, salt, iterations, data: toBase64(await seal(key, name, utf8.encode(text))),
});
export const openText = async (key, name, raw) => new TextDecoder().decode(await open(key, name, fromBase64(raw.data)));
