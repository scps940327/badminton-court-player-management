import test from 'node:test';
import assert from 'node:assert/strict';
import { checkinReport, csvBytes, excelBlob, printReport } from '../public/checkin-export.mjs';

test('Taipei midnight produces matching title and safe filename', () => {
  const report = checkinReport('A/B', new Date('2026-12-31T16:00:03Z'));
  assert.equal(report.filename, 'A_B－報到紀錄_20270101_000003');
  assert.equal(report.title, 'A/B－報到紀錄　2027/01/01');
  assert.equal(report.exportedAt, '匯出時間 00:00:03');
});
test('Excel, CSV and print view carry the report title and preserve headers', async t => {
  const {title,filename,exportedAt} = checkinReport('羽球', new Date('2026-12-21T06:08:09Z'));
  const rows = [['球員','付款方式','金額','時間','狀態'],['UU','現金',200,'13:30','已報到']];
  const csv = new TextDecoder().decode(csvBytes([[title,'','','',''],[exportedAt,'','','',''],...rows]));
  assert.ok(csv.startsWith('"'+title+'","","","",""\r\n"'+exportedAt+'","","","",""\r\n"球員"'));
  const sheet = await excelBlob(rows,title,exportedAt).text();
  assert.ok(sheet.includes(title) && sheet.includes('A1:E1') && sheet.includes('A2:E2') && sheet.includes(exportedAt) && sheet.includes('<c r="C4"><v>200</v>'));
  let html;
  t.mock.method(globalThis,'setTimeout',fn=>fn());
  globalThis.window = {open:()=>({document:{write:s=>html=s,close(){}},focus(){},print(){}})};
  t.after(()=>{delete globalThis.window});
  printReport(title,rows,filename,exportedAt);
  assert.ok(html.includes('<title>'+filename+'</title>') && html.includes('<h1>'+title+'</h1><p>'+exportedAt+'</p>') && html.includes('<th>球員</th>'));
});
