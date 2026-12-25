// Run from tms-web: node --test lib/search.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const load = (file, extra = {}) => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const mod = {};
  runInNewContext(outputText, { exports: mod, Intl, Date, ...extra });
  return mod;
};
const { fold, searchText, matchesSearch, numberForms } = load('lib/search.ts');
const { fmtDateTime, fmtDateShort } = load('lib/datetime.ts');
const nf2 = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test('folding drops Vietnamese marks and case', () => {
  assert.equal(fold('Mô hình CHÍNH đã chạy'), 'mo hinh chinh da chay');
  assert.ok(matchesSearch(searchText(['Mô hình chính']), 'mo hinh chinh'));
  assert.ok(matchesSearch(searchText(['mô hình chính']), 'Mô Hình'));
});

test('a measurement row is found by what the table shows, in VN time', () => {
  const ts = '2026-12-25T03:30:00Z'; // 10:30 in Vietnam
  const row = searchText([fmtDateTime(ts), fmtDateShort(ts), ...numberForms(13.978, nf2), 442, 'thực đo']);
  for (const q of ['10:30', '25/12', '25/12/2026 10:30', '13,98', '13.98', '442', 'thuc do', '25-12']) {
    assert.ok(matchesSearch(row, q), `should match "${q}"`);
  }
  for (const q of ['03:30', '2026-12-25T03', '24/12', 'nội suy']) {
    assert.ok(!matchesSearch(row, q), `should not match "${q}"`);
  }
});

test('every word must match, in any order; an empty query keeps the row', () => {
  const row = searchText(['mv-D1-nwp-20261208-151200', 'Chạy song song']);
  assert.ok(matchesSearch(row, 'song 20261208'));
  assert.ok(!matchesSearch(row, 'song 20261209'));
  assert.ok(matchesSearch(row, '   '));
});

test('number forms keep thousands readable both ways', () => {
  assert.deepEqual(Array.from(numberForms(1234.5, nf2)), ['1.234,50', '1234.50']);
  assert.equal(numberForms(null, nf2).length, 0);
});
