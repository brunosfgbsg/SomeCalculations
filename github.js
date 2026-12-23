// Leitura e escrita do ficheiro de dados num repositório privado do GitHub.
import { SCHEMA, merge, parseState, serialize } from './core.js';

const API = 'https://api.github.com';
const FILE = 'dados.json';

export class SyncError extends Error {
  constructor(message, offline = false) {
    super(message);
    this.offline = offline;
  }
}

async function call(cfg, path, options = {}) {
  let res;
  try {
    res = await fetch(`${API}/repos/${cfg.repo}${path}`, {
      ...options,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch {
    throw new SyncError('Sem ligação ao GitHub', true);
  }
  if (res.status === 401) throw new SyncError('A chave não é válida ou expirou. Cria uma nova e volta a ligar.');
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new SyncError('O GitHub pediu uma pausa. A app tenta de novo mais tarde.');
  }
  if (res.status === 403) throw new SyncError('A chave não tem permissão para guardar. Precisa de “Contents: Read and write”.');
  if (res.status >= 500) throw new SyncError('O GitHub está com problemas. A app tenta de novo mais tarde.');
  return res;
}

// O repositório tem de existir e ser privado antes de lá guardar alguma coisa.
export async function checkRepo(cfg) {
  const res = await call(cfg, '');
  if (!res.ok) throw new SyncError('Não encontro esse repositório. Confirma o nome e se a chave lhe dá acesso.');
  const info = await res.json();
  if (info.private !== true) throw new SyncError('Esse repositório é público. Usa um privado para os teus dados.');
}

async function read(cfg) {
  const res = await call(cfg, `/contents/${FILE}`);
  if (res.status === 404) {
    // 404 tanto pode ser "ainda não há ficheiro" como "perdeste o acesso".
    await checkRepo(cfg);
    return null;
  }
  if (!res.ok) throw new SyncError(`O GitHub respondeu com o erro ${res.status}.`);
  const file = await res.json();
  let raw = null;
  try {
    raw = JSON.parse(atob(file.content.replace(/\s/g, '')));
  } catch {
    // Fica null e o parseState recusa-o.
  }
  try {
    const state = parseState(raw);
    // Um ficheiro num formato antigo é sempre regravado no atual.
    return { sha: file.sha, state, old: raw.schema !== SCHEMA };
  } catch (error) {
    throw new SyncError(error.message);
  }
}

// getLocal é lido só depois da resposta da rede, para apanhar toques feitos entretanto.
export async function syncOnce(cfg, getLocal, setLocal) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const remote = await read(cfg);
    const local = getLocal();
    const merged = remote ? merge(local, remote.state) : local;
    const text = serialize(merged);
    if (text !== serialize(local)) setLocal(merged);
    if (remote && !remote.old && text === serialize(remote.state)) return text;

    const res = await call(cfg, `/contents/${FILE}`, {
      method: 'PUT',
      body: JSON.stringify({ message: 'Sincronizar', content: btoa(text), ...(remote && { sha: remote.sha }) }),
    });
    if (res.ok) return text;
    // 409/422: outro aparelho gravou primeiro. Lê outra vez e junta.
    if (res.status !== 409 && res.status !== 422) throw new SyncError(`Não consegui guardar (erro ${res.status}).`);
  }
  throw new SyncError('Outro aparelho está a guardar ao mesmo tempo. A app tenta de novo mais tarde.');
}
