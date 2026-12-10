// Run from tms-web: node --test lib/datasets.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const { outputText } = ts.transpileModule(readFileSync('lib/datasets.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
const mod = {};
runInNewContext(outputText, { exports: mod, Date, Set, Map, Math });
const { toSpans, fromSpans, summarize, splitHoldout, suggestName, sparseDays, dayCount } = mod;
const plain = (v) => JSON.parse(JSON.stringify(v));

test('excluded days merge into runs and back, across month ends', () => {
  const spans = plain(toSpans(['2026-03-02', '2026-02-28', '2026-03-01', '2026-03-05', '2026-03-01']));
  assert.deepEqual(spans, [{ from: '2026-02-28', to: '2026-03-02' }, { from: '2026-03-05', to: '2026-03-05' }]);
  assert.deepEqual(plain(fromSpans(spans)), ['2026-02-28', '2026-03-01', '2026-03-02', '2026-03-05']);
  assert.equal(dayCount({ from: '2024-11-30', to: '2026-12-30' }), 761);
});

test('summary counts only kept days in the range', () => {
  const rows = [
    { day: '2026-01-01', n_observed: 27, energy_mwh: 200, n_curtailed: 2, completeness_pct: 100 },
    { day: '2026-01-02', n_observed: 27, energy_mwh: 210, n_curtailed: 0, completeness_pct: 100 },
    { day: '2026-01-03', n_observed: 10, energy_mwh: 50, n_curtailed: 0, completeness_pct: 37 },
    { day: '2026-01-09', n_observed: 27, energy_mwh: 999, n_curtailed: 0, completeness_pct: 100 },
  ];
  const s = plain(summarize(rows, { from: '2026-01-01', to: '2026-01-04' }, new Set(['2026-01-02'])));
  assert.deepEqual(s, { days_in_range: 4, days_excluded: 1, days_with_data: 2, days_missing: 1, coverage_pct: 45.7,
    energy_mwh: 250, curtailed: 2, excluded_with_data: 1 });
  assert.deepEqual(plain(sparseDays(rows, { from: '2026-01-01', to: '2026-01-04' }, 80)), ['2026-01-03', '2026-01-04']);
});

test('holdout is the last N days; too short a version is flagged', () => {
  assert.deepEqual(plain(splitHoldout({ from: '2026-01-01', to: '2026-11-30' }, 60)),
    { train: { from: '2026-01-01', to: '2026-09-30' }, test: { from: '2026-10-01', to: '2026-11-30' }, ok: true });
  assert.equal(splitHoldout({ from: '2026-10-01', to: '2026-11-30' }, 60).ok, false);
});

test('suggested names read like the range', () => {
  assert.equal(suggestName({ from: '2026-01-01', to: '2026-11-30' }), '01/2026 – 11/2026');
  assert.equal(suggestName({ from: '2026-02-01', to: '2026-02-28' }), 'Tháng 02/2026');
  assert.equal(suggestName({ from: '2024-11-30', to: '2026-12-30' }), '30/11/2024 – 30/12/2026');
  assert.equal(suggestName({ from: '2026-03-15', to: '2026-09-30' }), '15/03 – 30/09/2026');
});
