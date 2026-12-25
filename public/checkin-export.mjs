const encoder = new TextEncoder();
const xml = value => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);

export function checkinReport(name, now = new Date(), heldAt = now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const {year, month, day, hour, minute, second} = Object.fromEntries(parts.map(p => [p.type, p.value]));
  // The report is titled by the session date, which can differ from the export date.
  const today = `${year}/${month}/${day}`;
  const held = new Date(heldAt.getTime() + 8 * 3600000).toISOString().slice(0, 10).replaceAll('-', '/');
  const base = name + '－報到紀錄';
  return {
    filename: base.replace(/[\\/:*?"<>|]/g, '_') + `_${held.replaceAll('/', '')}_${hour}${minute}${second}`,
    title: `${base}　${held}`,
    exportedAt: `匯出時間 ${held === today ? '' : today + ' '}${hour}:${minute}:${second}`,
  };
}

export function csvBytes(rows) {
  const cell = value => {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return encoder.encode('\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n'));
}

// XLSX is a ZIP archive. These small reports use uncompressed ZIP entries.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const local = [], central = [];
  let offset = 0, directorySize = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path), bytes = encoder.encode(content), crc = crc32(bytes);
    const header = new Uint8Array(30 + name.length), entry = new Uint8Array(46 + name.length);
    const h = new DataView(header.buffer), e = new DataView(entry.buffer);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(12, 33, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, bytes.length, true);
    h.setUint32(22, bytes.length, true);
    h.setUint16(26, name.length, true);
    header.set(name, 30);
    e.setUint32(0, 0x02014b50, true);
    e.setUint16(4, 20, true);
    e.setUint16(6, 20, true);
    e.setUint16(14, 33, true);
    e.setUint32(16, crc, true);
    e.setUint32(20, bytes.length, true);
    e.setUint32(24, bytes.length, true);
    e.setUint16(28, name.length, true);
    e.setUint32(42, offset, true);
    entry.set(name, 46);
    local.push(header, bytes);
    central.push(entry);
    offset += header.length + bytes.length;
    directorySize += entry.length;
  }
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, central.length, true);
  e.setUint16(10, central.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  return new Blob([...local, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export function excelBlob(rows, title, exportedAt) {
  const width = Math.max(...rows.map(row => row.length));
  if (title) rows = [[title], [exportedAt], ...rows];
  const sheet = rows.map((row, index) => '<row r="' + (index + 1) + '">' + row.map((value, column) => {
    const ref = String.fromCharCode(65 + column) + (index + 1);
    return typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }).join('') + '</row>').join('');
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="報到" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="' + width + '" width="20" customWidth="1"/></cols><sheetData>' + sheet + '</sheetData>' + (title ? '<mergeCells count="2">' + [1, 2].map(row => `<mergeCell ref="A${row}:${String.fromCharCode(64 + width)}${row}"/>`).join('') + '</mergeCells>' : '') + '</worksheet>',
  });
}

export function downloadReport(data, filename, type) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function printReport(title, rows, filename = title, exportedAt = "") {
  const page = window.open('', '_blank');
  if (!page) throw new Error('請允許開啟列印視窗，再匯出 PDF。');
  const rowHtml = (row, tag) => `<tr>${row.map(value => `<${tag}>${xml(value)}</${tag}>`).join('')}</tr>`;
  const cells = `<thead>${rowHtml(rows[0], 'th')}</thead><tbody>${rows.slice(1).map(row => rowHtml(row, 'td')).join('')}</tbody>`;
  page.document.write(`<!doctype html><html lang="zh-Hant"><meta charset="UTF-8"><title>${xml(filename)}</title><style>body{font:14px/1.5 system-ui,sans-serif;padding:20px;color:#302c25}table{border-collapse:collapse;width:100%}th,td{text-align:left;border:1px solid #bbb;padding:8px}th{background:#f6edd9}tr{break-inside:avoid}@media print{button{display:none}thead{display:table-header-group}}</style><h1>${xml(title)}</h1><p>${xml(exportedAt)}</p><button onclick="window.print()">列印／儲存 PDF</button><table>${cells}</table></html>`);
  page.document.close();
  page.focus();
  setTimeout(() => page.print(), 250);
}
