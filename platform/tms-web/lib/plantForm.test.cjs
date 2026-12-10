// Run from tms-web: node --test lib/plantForm.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const { outputText } = ts.transpileModule(readFileSync('lib/plantForm.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
const mod = {};
runInNewContext(outputText, { exports: mod, Date, Set, Map, Math, Number, String, Array });
const { SLOTS, normTs, check, payload, parseTable, slotEnd } = mod;

const fields = [
  { name: 'ts', required: true, min: null, max: null },
  { name: 'p_thuc_phat_mw', required: true, min: 0, max: null },
  { name: 'ghi', required: false, min: 0, max: 1500 },
  { name: 'che_do_dieu_khien', required: false, min: 0, max: 1 },
];
const now = Date.parse('2026-12-10T10:35:00+07:00');

test('27 daytime periods', () => {
  assert.equal(SLOTS.length, 27);
  assert.equal(SLOTS[0], '06:00');
  assert.equal(SLOTS[26], '19:00');
  assert.equal(slotEnd('19:00'), '19:30');
});

test('timestamps in the formats operators type', () => {
  assert.equal(normTs('10/12/2026 9:30'), '2026-12-10T09:30');
  assert.equal(normTs('2026-12-10 10:00'), '2026-12-10T10:00');
  assert.equal(normTs('hôm nay'), null);
});

test('period rules and contract limits', () => {
  assert.equal(Object.keys(check({ ts: '2026-12-10T10:00', p_thuc_phat_mw: '28,4' }, fields, 40, now)).length, 0);
  assert.match(check({ ts: '2026-12-10T10:30', p_thuc_phat_mw: '1' }, fields, 40, now).ts, /chưa kết thúc \(hết lúc 11:00\)/);
  assert.match(check({ ts: '2026-12-10T10:15', p_thuc_phat_mw: '1' }, fields, 40, now).ts, /:00 hoặc :30/);
  assert.match(check({ ts: '2026-12-10T05:30', p_thuc_phat_mw: '1' }, fields, 40, now).ts, /06:00–19:00/);
  const e = check({ ts: '2026-12-10T10:00', p_thuc_phat_mw: '43', ghi: '-1', che_do_dieu_khien: 'maybe' }, fields, 40, now);
  assert.match(e.p_thuc_phat_mw, /Vượt Pđm/);
  assert.match(e.ghi, /Tối thiểu/);
  assert.match(e.che_do_dieu_khien, /Remote/);
  assert.equal(check({ ts: '2026-12-10T10:00', p_thuc_phat_mw: '' }, fields, 40, now).p_thuc_phat_mw, 'Bắt buộc');
});

test('payload keeps only filled fields, as numbers', () => {
  assert.deepEqual({ ...payload({ ts: '10/12/2026 10:00', p_thuc_phat_mw: '28,41', ghi: '', che_do_dieu_khien: 'Remote' }, fields) },
    { ts: '2026-12-10T10:00', p_thuc_phat_mw: 28.41, che_do_dieu_khien: 1 });
});

test('cells pasted from Excel', () => {
  const t = parseTable('ts\tp_thuc_phat_mw\tghi chú\n10/12/2026 09:30\t27,5\tok\n\n10/12/2026 10:00\t28\t', ['ts', 'p_thuc_phat_mw', 'ghi']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0].p_thuc_phat_mw, '27,5');
  assert.deepEqual([...t.ignored], ['ghi chú']);
  assert.deepEqual([...parseTable('time,p\n1,2', ['ts', 'p_thuc_phat_mw']).missing], ['ts', 'p_thuc_phat_mw']);
});
