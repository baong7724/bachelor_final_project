// Run from tms-web: node --test lib/utils.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const load = (file, req) => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const mod = {};
  runInNewContext(outputText, { exports: mod, require: req, Intl, Date });
  return mod;
};
const datetime = load('lib/datetime.ts', require);
const { fmtBytes } = load('lib/utils.ts', (m) => (m === './datetime' ? datetime : require(m)));

test('file sizes read in binary units with a Vietnamese decimal comma', () => {
  assert.equal(fmtBytes(null), '—');
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(31 * 1024 * 1024 + 300 * 1024), '31 MB');
  assert.equal(fmtBytes(1.84 * 1024 ** 3), '1,8 GB');
  assert.equal(fmtBytes(244 * 1024 ** 3), '244 GB');
});
