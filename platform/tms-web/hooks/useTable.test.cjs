// Run from tms-web: node --test hooks/useTable.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const { outputText } = ts.transpileModule(readFileSync('hooks/useTable.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const mod = {};
runInNewContext(outputText, { exports: mod, require: (id) => (id === './usePersisted' ? {} : require(id)) });
const { tableReducer, pageRows } = mod;

test('table reducer: search/page-size reset to page 1, sort toggles', () => {
  const s = { page: 3, pageSize: 20, sortKey: 'ts', sortDir: 'desc', search: '' };
  assert.equal(tableReducer(s, { type: 'SET_SEARCH', search: 'x' }).page, 1);
  assert.equal(tableReducer(s, { type: 'SET_PAGE_SIZE', size: 50 }).page, 1);
  assert.equal(tableReducer(s, { type: 'SET_SORT', key: 'ts' }).sortDir, 'asc');
});

test('a restored page is clamped when there are fewer rows', () => {
  const rows = pageRows([1, 2, 3], { page: 9, pageSize: 2, sortKey: null, sortDir: 'asc' });
  assert.deepEqual(rows, [3]);
});
