import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Node cannot import a stylesheet, so load the entry without that line.
// Node has no window either, so none of its start-up runs.
const source = (await readFile(new URL('../../src/boot.js', import.meta.url), 'utf8'))
  .replace("import './style.css';", '')
  .replace("'./app/problem.js'", `'${new URL('../../src/app/problem.js', import.meta.url).href}'`);
const { showProblem, webgl2Available } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

function fakeDoc(context) {
  const nodes = [];
  const make = (tag) => ({ tag, children: [], textContent: '', append(...c) { this.children.push(...c); } });
  const gate = { hidden: true, children: [], replaceChildren(...c) { this.children = c; } };
  const stats = { textContent: '' };
  return {
    gate,
    stats,
    nodes,
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => context() };
      const n = make(tag);
      nodes.push(n);
      return n;
    },
    querySelector: (s) => ({ '#gate': gate, '#stats': stats }[s]),
  };
}

test('WebGL 2 is detected, and a canvas that throws counts as missing', () => {
  let lost = false;
  const gl = { getExtension: () => ({ loseContext: () => { lost = true; } }) };
  assert.equal(webgl2Available(fakeDoc(() => gl)), true);
  assert.ok(lost, 'the probe context is released');
  assert.equal(webgl2Available(fakeDoc(() => null)), false);
  assert.equal(webgl2Available(fakeDoc(() => { throw new Error('blocked'); })), false);
});

test('a start-up problem replaces the gate text and the status line', () => {
  const doc = fakeDoc(() => null);
  showProblem('标题', '说明', doc);
  assert.equal(doc.gate.hidden, false);
  assert.equal(doc.gate.children[0].children.map((c) => c.textContent).join('|'), '标题|说明');
  assert.equal(doc.stats.textContent, '标题');
});
