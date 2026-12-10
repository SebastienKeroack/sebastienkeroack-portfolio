import { expect, mock, test } from 'bun:test';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const {
  outputs: [bundle],
} = await Bun.build({
  entrypoints: [
    resolve(
      import.meta.dir,
      '../../public_html/assets/scripts/footer/cookie-choices.mjs',
    ),
  ],
  format: 'iife',
});
const source = await bundle.text();
const key = 'privacy-choices-v1';
const now = Date.UTC(2026, 11, 10);

function visit({
  data = new Map(),
  full = true,
  preview = true,
  writable = true,
  onPolicy = true,
} = {}) {
  const metrics = { hidden: true };
  const values = [...(full ? ['verification', 'drafts'] : []), 'metrics'].map(
    (value) => ({ value }),
  );
  const output = {};
  const details = {};
  const form = Object.assign(new EventTarget(), {
    dataset: { saved: 'Saved', temporary: 'This page only' },
    append() {},
    querySelector: (selector) => ({ details, output })[selector],
    querySelectorAll: (selector) =>
      selector === '[data-metrics]' ?
        [metrics]
      : values.filter((input) => input.value !== 'metrics' || !metrics.hidden),
  });
  const settings = onPolicy ? { append() {} } : null;
  const nodes = [];
  const root = { dataset: {} };
  const document = Object.assign(new EventTarget(), {
    documentElement: root,
    head: { append: (node) => nodes.push(node) },
    getElementById: (id) =>
      ({
        'cookie-choices': form,
        'cookie-settings': settings,
        'cookie-status': output,
      })[id],
    querySelectorAll: () => nodes.filter((node) => node.dataset.service),
    querySelector: (selector) =>
      selector.includes('metrics') ?
        nodes.find((node) => node.dataset.service === 'metrics')
      : null,
    createElement: () => ({ dataset: {} }),
  });
  const location = {
    hostname: preview ? 'dev.sebastienkeroack.com' : 'localhost',
    reload: mock(),
  };
  const window = new EventTarget();
  const localStorage = {
    getItem: (name) => data.get(name) ?? null,
    setItem(name, value) {
      if (!writable) throw new Error('Storage blocked');
      data.set(name, value);
    },
    removeItem: (name) => data.delete(name),
  };
  runInNewContext(source, {
    document,
    window,
    location,
    localStorage,
    Event,
    Date: { now: () => now },
    setTimeout() {},
    clearTimeout() {},
  });
  function choose(value) {
    form.dispatchEvent(
      Object.assign(new Event('submit', { cancelable: true }), {
        submitter: { value },
      }),
    );
  }
  return {
    data,
    form,
    values,
    output,
    details,
    root,
    nodes,
    location,
    window,
    choose,
  };
}

test.each([
  [true, true, ['verification', 'drafts', 'metrics']],
  [true, false, ['verification', 'drafts']],
  [false, true, ['metrics']],
  [false, false, []],
])(
  'choices reflect the contact profile (%s) and preview hostname (%s)',
  (full, preview, expected) => {
    const site = visit({ full, preview });
    expect(site.form.hidden).toBe(!expected.length);
    expect(site.root.dataset.cookieChoices).toBe('');
    expect(site.nodes).toHaveLength(0);
    expect(site.data.size).toBe(0);
    if (!expected.length) return;
    site.choose('allow');
    expect(JSON.parse(site.data.get(key))).toEqual({
      allowed: expected,
      until: now + 180 * 86400000,
    });
    expect(site.nodes.map((node) => node.dataset.service)).toEqual(
      preview ? ['metrics'] : [],
    );
  },
);

test('granular choices survive navigation, and withdrawal clears drafts and stops an active service', () => {
  const site = visit();
  site.values.find((input) => input.value === 'drafts').checked = true;
  site.choose('save');
  expect(site.root.dataset.cookieChoices).toBe('drafts');
  expect(site.nodes).toHaveLength(0);
  const next = visit({ data: site.data });
  expect(next.root.dataset.cookieChoices).toBe('drafts');
  next.choose('allow');
  next.data.set('undefined-store-subject', 'local draft');
  next.data.set('undefined-store-message', 'local text');
  site.choose('deny');
  next.window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  expect(next.root.dataset.cookieChoices).toBe('');
  expect(next.data.size).toBe(1);
  expect(JSON.parse(next.data.get(key))).toEqual({
    allowed: [],
    until: now + 180 * 86400000,
  });
  expect(next.nodes.at(-1).httpEquiv).toBe('Content-Security-Policy');
  expect(next.location.reload).toHaveBeenCalledTimes(1);
  expect(visit({ data: next.data, onPolicy: false }).form.hidden).toBe(true);
});

test('an expired or malformed choice cannot start providers', () => {
  const old = new Map([
    [key, JSON.stringify({ allowed: ['metrics', 'drafts'], until: now - 1 })],
    ['undefined-store-message', 'expired'],
  ]);
  const expired = visit({ data: old, onPolicy: false });
  expect(expired.form.hidden).toBe(false);
  expect(expired.data.size).toBe(0);
  expect(expired.nodes).toHaveLength(0);
  for (const saved of [
    'bad json',
    '{}',
    JSON.stringify({ allowed: ['verification metrics'], until: now + 3000 }),
  ]) {
    const site = visit({ data: new Map([[key, saved]]) });
    expect(site.root.dataset.cookieChoices).toBe('');
    expect(site.nodes).toHaveLength(0);
  }
});

test('a blocked write applies a choice only to the current page', () => {
  const site = visit({ writable: false });
  site.choose('allow');
  expect(site.output.textContent).toBe('This page only');
  expect(site.root.dataset.cookieChoices).toContain('metrics');
  expect(site.data.size).toBe(0);
  expect(visit({ data: site.data }).nodes).toHaveLength(0);
});

test('a single optional service needs only the two first-visit actions', () => {
  const site = visit({ full: false, onPolicy: false });
  expect(site.form.hidden).toBe(false);
  expect(site.details.hidden).toBe(true);
});
