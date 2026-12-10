// Run from tms-web: node --test lib/datetime.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const { outputText } = ts.transpileModule(readFileSync('lib/datetime.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});
const mod = {};
runInNewContext(outputText, { exports: mod, Intl, Date });
const { setRangeEnd, fmtDateTime, rangePreset, snapRange } = mod;

test('date-time reads day first in VN time, whatever the engine orders', () => {
  assert.equal(fmtDateTime('2026-11-30T17:05:09Z'), '01/12/2026 00:05:09');
  assert.equal(fmtDateTime('2026-12-01T08:30:00Z').slice(0, 16), '01/12/2026 15:30');
});

test('editing a date keeps that date and preserves the range order', () => {
  const range = { from: '2025-06-10', to: '2025-06-20' };
  assert.deepEqual({ ...setRangeEnd(range, 'to', '2025-06-05') }, { from: '2025-06-05', to: '2025-06-05' });
  assert.deepEqual({ ...setRangeEnd(range, 'from', '2025-06-25') }, { from: '2025-06-25', to: '2025-06-25' });
  assert.deepEqual({ ...setRangeEnd(range, 'to', '2025-06-15') }, { ...range, to: '2025-06-15' });
});

test('presets and period snapping give whole calendar periods', () => {
  assert.deepEqual({ ...rangePreset('prev', '2026-03-10') }, { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual({ ...rangePreset('prev', '2026-01-05') }, { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual({ ...rangePreset('7d', '2026-12-09') }, { from: '2026-12-03', to: '2026-12-09' });
  assert.deepEqual({ ...snapRange({ from: '2025-12-10', to: '2026-12-09' }, 'month') }, { from: '2025-12-01', to: '2026-12-31' });
  // 2026-12-09 is a Wednesday, 2026-09-17 a Thursday
  assert.deepEqual({ ...snapRange({ from: '2026-09-17', to: '2026-12-09' }, 'week') }, { from: '2026-09-14', to: '2026-12-13' });
});
