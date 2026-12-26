import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayout } from '../../src/app/layout.js';

function fakePage(width) {
  const listeners = {};
  const el = (height) => {
    const classes = new Set();
    const attrs = {};
    const handlers = {};
    return {
      height,
      hidden: false,
      textContent: '',
      classList: {
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = v; },
      getAttribute: (k) => attrs[k],
      addEventListener: (type, fn) => { handlers[type] = fn; },
      click() { handlers.click(); },
      getBoundingClientRect() { return { height: this.height }; },
    };
  };
  const nodes = { '#title': el(88.4), '#panel': el(245), '#fold': el(23) };
  const vars = {};
  const media = { matches: width <= 720, addEventListener: (type, fn) => { listeners.media = fn; } };
  const doc = {
    documentElement: { style: { setProperty: (k, v) => { vars[k] = v; } } },
    querySelector: (s) => nodes[s],
  };
  const win = { matchMedia: () => media, addEventListener: (type, fn) => { listeners[type] = fn; } };
  const resize = (w) => { media.matches = w <= 720; listeners.media(); };
  return { doc, win, nodes, vars, resize };
}

test('phones start with the panel folded; the fold button opens it and the offsets follow', () => {
  const page = fakePage(390);
  createLayout(page.doc, page.win);
  const { '#panel': panel, '#fold': fold } = page.nodes;
  assert.equal(fold.hidden, false);
  assert.ok(panel.classList.contains('folded'));
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(page.vars['--title-h'], '89px');
  panel.height = 400;
  fold.click();
  assert.ok(!panel.classList.contains('folded'));
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(fold.textContent, '收起');
  assert.equal(page.vars['--panel-h'], '400px');
});

test('wide screens keep the panel open and the fold button hidden', () => {
  const page = fakePage(1280);
  createLayout(page.doc, page.win);
  assert.equal(page.nodes['#fold'].hidden, true);
  assert.ok(!page.nodes['#panel'].classList.contains('folded'));
  page.resize(600);
  assert.equal(page.nodes['#fold'].hidden, false);
  assert.ok(page.nodes['#panel'].classList.contains('folded'));
  page.resize(1280);
  assert.ok(!page.nodes['#panel'].classList.contains('folded'));
});
