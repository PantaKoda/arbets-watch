// Static guards on the shipped frontend: it must stay free of the things the Content-Security-Policy forbids, of
// markup-writing DOM calls, and of any third-party origin.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'ArbetsWatch.Web', 'wwwroot');

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

// wwwroot/app is the Vite build of ui/ (not in git): Solid's own runtime, held by the "solid" Trusted Types policy of
// that path's CSP. Its sources are checked below instead.
const all = files(root)
  .map((path) => ({ name: relative(root, path).replaceAll('\\', '/'), text: readFileSync(path, 'utf8') }))
  .filter((f) => !f.name.startsWith('app/'));
const scripts = all.filter((f) => f.name.endsWith('.js'));
const html = all.filter((f) => f.name.endsWith('.html'));

test('no script writes markup or evaluates text', () => {
  const forbidden = /innerHTML|outerHTML|insertAdjacentHTML|setHTML|createContextualFragment|document\.write|\beval\(|new Function|setTimeout\(['"`]|srcdoc|DOMParser/;
  for (const { name, text } of scripts) {
    assert.ok(!forbidden.test(text), name);
  }
});

test('the page has no inline script, style or event handler', () => {
  for (const { name, text } of html) {
    assert.ok(!/<style/i.test(text), `${name}: <style>`);
    assert.ok(!/\sstyle=/i.test(text), `${name}: style attribute`);
    assert.ok(!/\son[a-z]+=/i.test(text), `${name}: event handler attribute`);
    for (const [tag] of text.matchAll(/<script\b[^>]*>/gi)) {
      assert.ok(/\ssrc="\//.test(tag), `${name}: inline script ${tag}`);
    }
  }
});

test('nothing loads from another origin', () => {
  for (const { name, text } of html) {
    for (const [, url] of text.matchAll(/(?:src|href)="([^"]+)"/gi)) {
      assert.ok(url.startsWith('/'), `${name}: ${url}`);
    }
  }
  for (const { name, text } of all.filter((f) => f.name.endsWith('.css'))) {
    assert.ok(!/url\(|@import/.test(text), name);
  }
  for (const { name, text } of scripts) {
    const urls = text.match(/https?:\/\/[^\s'"`]+/g) ?? [];
    assert.deepEqual(urls.filter((u) => !u.includes('arbetsformedlingen')), [], name);
  }
});

test('every link that leaves the page drops the opener and the referrer', () => {
  for (const { name, text } of html) {
    for (const [tag] of text.matchAll(/<a\b[^>]*target=[^>]*>/gi)) {
      assert.ok(tag.includes('noopener') && tag.includes('noreferrer'), `${name}: ${tag}`);
    }
  }
});

test('links built in script drop the opener and the referrer too', () => {
  const app = scripts.find((f) => f.name.endsWith('app.js')).text;
  assert.ok(app.includes("anchor.rel = 'noopener noreferrer'"));
  assert.equal(app.match(/\.target = /g).length, 1, 'every external link goes through externalAnchor');
});

test('the phone interface writes no markup and builds no form', () => {
  const ui = join(root, '..', '..', '..', 'ui', 'src');
  const forbidden = /innerHTML|outerHTML|insertAdjacentHTML|setHTML|createContextualFragment|document\.write|\beval\(|new Function|srcdoc|DOMParser|<form\b/;
  const sources = files(ui).filter((path) => /\.tsx?$/.test(path) && !path.endsWith('trusted-types.ts'));
  assert.ok(sources.length > 5);
  for (const path of sources) {
    const text = readFileSync(path, 'utf8');
    assert.ok(!forbidden.test(text), relative(ui, path));
    if (/\.test\.tsx?$/.test(path)) continue; // tests hold sample addresses
    assert.ok(!/https?:\/\//.test(text.replace(/https:\/\/arbetsformedlingen\.se[^\s'"`]*/g, '')), `${relative(ui, path)}: outside origin`);
  }
});

test("the phone interface's page and its theme script stay within the CSP", () => {
  const ui = join(root, '..', '..', '..', 'ui');
  const forbidden = /innerHTML|outerHTML|insertAdjacentHTML|setHTML|createContextualFragment|document\.write|\beval\(|new Function|setTimeout\(['"`]|srcdoc|DOMParser|https?:\/\//;
  const publicScripts = files(join(ui, 'public')).filter((path) => path.endsWith('.js'));
  assert.ok(publicScripts.some((path) => path.endsWith('theme-boot.js')));
  for (const path of publicScripts) {
    assert.ok(!forbidden.test(readFileSync(path, 'utf8')), relative(ui, path));
  }
  const page = readFileSync(join(ui, 'index.html'), 'utf8');
  assert.ok(!/<style/i.test(page) && !/\sstyle=/i.test(page) && !/\son[a-z]+=/i.test(page), 'index.html: inline style or handler');
  for (const [tag] of page.matchAll(/<script\b[^>]*>/gi)) {
    assert.ok(/\ssrc="\//.test(tag), `index.html: inline script ${tag}`);
  }
  for (const [, url] of page.matchAll(/(?:src|href)="([^"]+)"/gi)) {
    assert.ok(url.startsWith('/'), `index.html: ${url}`);
  }
});

test('no key or token handling exists in the frontend', () => {
  for (const { name, text } of all) {
    assert.ok(!/DeepL-Auth-Key|authorization|api[_-]?key/i.test(text), name);
    assert.ok(!/document\.cookie/.test(text), name);
  }
});
