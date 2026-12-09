// Run from tms-web: node --test components/Chart.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

function load(path) {
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: (id) => id === '@/lib/utils' ? {} : require(id) });
  return exports;
}

test('chart window opens at the latest points and hides the slider for short series', () => {
  const { ChartWindow } = load('components/Chart.tsx');
  const data = Array.from({ length: 100 }, (_, i) => i);
  const render = (data) => renderToStaticMarkup(React.createElement(ChartWindow, {
    data,
    children: (visible) => React.createElement('p', null, `${visible[0]}–${visible.at(-1)}`),
  }));
  assert.match(render(data), /<p>64–99<\/p>.*aria-valuetext="Mốc 65 đến 100 trên 100"/);
  assert.doesNotMatch(render(data.slice(0, 36)), /type="range"/);
});

test('Vietnamese chart timestamps include seconds and the full year', () => {
  const { fmtDateTime } = load('lib/datetime.ts');
  assert.equal(fmtDateTime('2025-01-11T15:00:00Z'), '11/01/2025 22:00:00');
});
