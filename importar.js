// Lê registos de um .xlsx: qualquer folha com as colunas DiaMês, MyP e Eu, e NºTimes se existir.
import { MAX_COUNT, addDays, isDateKey } from './core.js';

const FAIL = 'Não consegui ler o ficheiro. Tem de ser um Excel (.xlsx).';

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Um .xlsx é um zip. O índice está no fim do ficheiro.
export async function unzip(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(FAIL);
  const files = new Map();
  const decoder = new TextDecoder();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(new Uint8Array(buffer, at + 46, nameLength));
    const head = view.getUint32(at + 42, true);
    const start = head + 30 + view.getUint16(head + 26, true) + view.getUint16(head + 28, true);
    files.set(name, async () => {
      const data = new Uint8Array(buffer, start, size);
      return decoder.decode(method === 0 ? data : await inflate(data));
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (xml) => xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
  (hex || dec ? String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)) : ENTITIES[name] ?? all));
const texts = (xml) => plain([...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));
const attribute = (tag, name) => plain(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? '');

// Devolve um Map por linha: coluna → valor. As fórmulas trazem o resultado guardado pelo Excel.
function readRows(xml, shared) {
  const rows = new Map();
  for (const [, attrs, body] of xml.matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, column, row] = attribute(attrs, 'r').match(/^([A-Z]+)(\d+)$/) ?? [];
    if (!column || !body) continue;
    const raw = body.match(/<v(?:\s[^>]*)?>([^<]*)<\/v>/)?.[1];
    const type = attribute(attrs, 't');
    let value;
    if (type === 's') value = shared[Number(raw)];
    else if (type === 'inlineStr') value = texts(body);
    else if (raw !== undefined) value = ['', 'n'].includes(type) ? Number(raw) : plain(raw);
    if (value === undefined || value === '') continue;
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row).set(column, value);
  }
  return rows;
}

const same = (a, b) => String(a).normalize('NFC').trim().toLowerCase() === b;

// Devolve [{ key, myp, eu, times }] por ordem de data, ou lança erro se algum valor não fizer sentido.
export async function readWorkbook(buffer) {
  let sheets;
  let epoch;
  try {
    const files = await unzip(buffer);
    const text = async (name) => (files.has(name) ? files.get(name)() : '');
    const book = await text('xl/workbook.xml');
    epoch = /<workbookPr[^>]*\sdate1904="(?:1|true)"/.test(book) ? '1904-01-01' : '1899-12-30';
    const shared = [...(await text('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
    const links = new Map([...(await text('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\s[^>]*>/g)]
      .map(([tag]) => [attribute(tag, 'Id'), attribute(tag, 'Target')]));
    sheets = await Promise.all([...book.matchAll(/<sheet\s[^>]*>/g)].map(async ([tag]) => {
      const target = links.get(attribute(tag, 'r:id')) ?? '';
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      return { name: attribute(tag, 'name'), rows: readRows(await text(path), shared) };
    }));
  } catch (error) {
    console.error(error);
    throw new Error(FAIL);
  }

  const days = new Map();
  for (const { name, rows } of sheets) {
    let columns = null;
    for (const [number, cells] of rows) {
      if (!columns) {
        const find = (title) => [...cells].find(([, value]) => same(value, title))?.[0];
        const found = { date: find('diamês'), myp: find('myp'), eu: find('eu'), times: find('nºtimes') };
        if (found.date && found.myp && found.eu) columns = found;
        continue;
      }
      const serial = cells.get(columns.date);
      if (serial === undefined) continue;
      const key = Number.isFinite(serial) ? addDays(epoch, Math.floor(serial)) : '';
      if (!isDateKey(key)) throw new Error(`Folha ${name}, linha ${number}: não percebo a data. Não guardei nada.`);
      if (days.has(key)) throw new Error(`O dia ${key.split('-').reverse().join('/')} aparece duas vezes. Não guardei nada.`);
      const day = { key };
      for (const field of ['myp', 'eu', 'times']) {
        const value = cells.get(columns[field]) ?? 0;
        if (!Number.isInteger(value) || value < 0 || value > MAX_COUNT) {
          throw new Error(`Folha ${name}, linha ${number}: não percebo o valor de ${{ myp: 'MyP', eu: 'Eu', times: 'NºTimes' }[field]}. Não guardei nada.`);
        }
        day[field] = value;
      }
      days.set(key, day);
    }
  }
  if (!days.size) throw new Error('Não encontrei nenhuma folha com as colunas DiaMês, MyP e Eu.');
  return [...days.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}
