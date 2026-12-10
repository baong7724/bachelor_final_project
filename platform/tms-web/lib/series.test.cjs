// Run from tms-web: node --test lib/series.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const { outputText } = ts.transpileModule(readFileSync('lib/series.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const mod = {};
runInNewContext(outputText, { exports: mod, Map, Set, Math, Array, Date });
const { scoreStreams, groupStreams, daySlots } = mod;

const pt = (series, valid_ts, p_pred_mw, p_actual_mw, extra = {}) =>
  ({ series, purpose: series.split(':')[0], model_version: series, valid_ts, p_pred_mw, p_actual_mw, cos_zenith: 0.8, curtailed: false, ...extra });

test('models are scored only on timestamps every stream graded', () => {
  const pts = [
    pt('official', 't1', 10, 8), pt('official', 't2', 20, 20), pt('official', 't3', 5, 5, { curtailed: true }),
    pt('shadow:m', 't1', 9, 8), pt('shadow:m', 't3', 5, 1),
  ];
  const [off, sh] = scoreStreams(pts, 40, 15);
  assert.equal(off.n, 1);
  assert.equal(sh.n, 1);
  assert.equal(off.mape, 5);
  assert.equal(sh.mape, 2.5);
  assert.equal(off.pass, true);
});

test('a stream with nothing graded yet does not blank the others', () => {
  const [off, an] = scoreStreams([pt('official', 't1', 10, 8), pt('analysis:new', 't1', 9, null)], 40, 15);
  assert.equal(off.n, 1);
  assert.equal(off.mape, 5);
  assert.equal(an.n, 0);
  assert.equal(an.mape, null);
});

test('official stream is listed first', () => {
  const order = groupStreams([pt('analysis:a', 't', 1, 1), pt('shadow:b', 't', 1, 1), pt('official', 't', 1, 1)]).map(([k]) => k);
  assert.equal(order.join(','), 'official,shadow:b,analysis:a');
});

test('a plant day has 48 slots starting at 00:00 VN', () => {
  const s = daySlots('2026-12-01');
  assert.equal(s.length, 48);
  assert.equal(new Date(s[0]).toISOString(), '2026-11-30T17:00:00.000Z');
});
