// Cria um .xlsx igual ao template: resumo em cima, uma linha por dia e fórmulas vivas.
import { autoTimes, summarize } from './core.js';

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Um .xlsx é um zip de ficheiros XML. Vão sem compressão, que para este tamanho não faz falta.
function zip(files) {
  const encoder = new TextEncoder();
  const parts = [];
  const directory = [];
  let offset = 0;
  const block = (fields) => {
    const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
    let at = 0;
    for (const [size, value] of fields) {
      if (size === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
      at += size;
    }
    return new Uint8Array(view.buffer);
  };
  for (const [path, text] of files) {
    const name = encoder.encode(path);
    const data = encoder.encode(text);
    // Versão, opções, método, hora, data (1/1/1980), CRC e tamanhos.
    const common = [[2, 20], [2, 0], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
    const head = block([[4, 0x04034b50], ...common]);
    directory.push(block([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
    parts.push(head, name, data);
    offset += head.length + name.length + data.length;
  }
  const size = directory.reduce((n, part) => n + part.length, 0);
  const end = block([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, offset], [2, 0]]);
  return new Blob([...parts, ...directory, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

// Estilos, pela ordem em que aparecem em cellXfs.
const [CENTER, DECIMAL, DATE, HEAD, HEAD_LEFT] = [1, 2, 3, 4, 5];
const STYLES = `${XML}<styleSheet xmlns="${MAIN}">
<numFmts count="1"><numFmt numFmtId="164" formatCode="[$-816]dddd, d &quot;de&quot; mmmm &quot;de&quot; yyyy"/></numFmts>
<fonts count="2"><font><sz val="12"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF570A2B"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="2" fontId="0" fillId="0" borderId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const serial = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000 + 25569;
};
const text = (ref, value, style) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (ref, value, style = CENTER) => `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
// O resultado vai junto com a fórmula, para se ver também na pré-visualização do iPhone.
const formula = (ref, code, value, style = CENTER) => `<c r="${ref}" s="${style}"><f>${code}</f><v>${value}</v></c>`;

export function buildSheet(rows) {
  const end = rows.length + 6;
  const sum = summarize(rows);
  const top = [
    ['NºTrips/NºTimes', `IF(SUM(H7:H${end})=0,0,SUM(C7:D${end})/SUM(H7:H${end}))`, sum.tripsPerTime ?? 0],
    ['NºTimes/day', `SUM(H7:H${end})/COUNT(B7:B${end})`, sum.timesPerDay],
    ['NºTrips/day', `SUM(C7:D${end})/COUNT(B7:B${end})`, sum.tripsPerDay],
  ].map(([label, code, value], i) => `<row r="${i + 2}">${text(`C${i + 2}`, label, CENTER)}${formula(`E${i + 2}`, code, value, DECIMAL)}</row>`);
  const heads = ['DiaMês', 'MyP', 'Eu', 'Total', 'TotMyp', 'TotEu', 'NºTimes']
    .map((name, i) => text(`${'BCDEFGH'[i]}6`, name, i ? HEAD : HEAD_LEFT));
  const body = rows.map((r, i) => {
    const n = i + 7;
    const times = r.times === autoTimes(r)
      ? formula(`H${n}`, `IF(AND(C${n}=0,D${n}=0),0,1)`, r.times)
      : number(`H${n}`, r.times);
    return `<row r="${n}">${number(`B${n}`, serial(r.key), DATE)}${number(`C${n}`, r.myp)}${number(`D${n}`, r.eu)}`
      + formula(`E${n}`, `C${n}+D${n}`, r.total)
      + formula(`F${n}`, i ? `C${n}+F${n - 1}` : `C${n}`, r.totMyp)
      + formula(`G${n}`, i ? `D${n}+G${n - 1}` : `D${n}`, r.totEu)
      + `${times}</row>`;
  });
  return `${XML}<worksheet xmlns="${MAIN}">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols><col min="2" max="2" width="38" customWidth="1"/><col min="3" max="8" width="11" customWidth="1"/></cols>
<sheetData>${top.join('')}<row r="6">${heads.join('')}</row>${body.join('')}</sheetData>
<mergeCells count="3"><mergeCell ref="C2:D2"/><mergeCell ref="C3:D3"/><mergeCell ref="C4:D4"/></mergeCells>
</worksheet>`;
}

// sheets: [{ name, rows }], uma folha por período.
export function buildWorkbook(sheets) {
  const each = (make) => sheets.map((sheet, i) => make(i + 1, sheet)).join('');
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${each((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${TYPE}.worksheet+xml"/>`)}<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${each((n, { name }) => `<sheet name="${name}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${PACKAGE}/relationships">${each((n) => `<Relationship Id="rId${n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ...sheets.map(({ rows }, i) => [`xl/worksheets/sheet${i + 1}.xml`, buildSheet(rows)]),
  ]);
}
