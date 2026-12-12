import test from 'node:test';
import assert from 'node:assert/strict';
import { getLinpxSources, normalizeLinpxSource } from '../src/linpx.js';

const SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json';
const DOCUMENTATION_URL = 'https://pixivsource.pages.dev/Linpx';

test('Linpx metadata round-trips with fixed identities and an honest unsupported status', () => {
  const sources = getLinpxSources();
  assert.deepEqual(sources.map(source => source.id), ['linpx-novel', 'furrynovel-novel']);
  assert.deepEqual(sources.map(source => source.name), ['🦊 Linpx', '🐯 兽人小说站']);
  for (const source of sources) {
    assert.deepEqual(normalizeLinpxSource(JSON.parse(JSON.stringify(source))), source);
    assert.equal(source.type, 'unsupported');
    assert.equal(source.compatibility.supported, false);
    assert.equal(source.compatibility.mode, 'unsupported');
    assert.match(source.compatibility.issues.join(' '), /Legado.*尚未适配/);
    assert.match(source.compatibility.issues.join(' '), /2026-12-12.*403.*验证页/);
    assert.equal(source.sourceUrl, SOURCE_URL);
    assert.equal(source.documentationUrl, DOCUMENTATION_URL);
  }
  sources[0].compatibility.issues[0] = 'changed';
  assert.notEqual(getLinpxSources()[0].compatibility.issues[0], 'changed');
});

test('only the two registered root sites, with an optional slash, identify Legado imports', () => {
  for (const source of getLinpxSources()) {
    for (const base of [source.baseUrl, source.baseUrl + '/']) {
      assert.deepEqual(normalizeLinpxSource({ bookSourceUrl: base, bookSourceName: '上游名称' }), source);
      assert.deepEqual(normalizeLinpxSource({ ...source, baseUrl: base }), source);
    }
    const invalid = [
      'https://example.org', source.baseUrl.replace('https:', 'http:'),
      source.baseUrl + '.example.org', source.baseUrl + '/novel', source.baseUrl + '?a=1',
      source.baseUrl + '#fragment', source.baseUrl + ':8443', source.baseUrl + '/x/..',
      source.baseUrl + '/%2e%2e/', source.baseUrl.replace('https://', 'https://user@'),
    ];
    for (const base of invalid) {
      assert.equal(normalizeLinpxSource({ bookSourceUrl: base }), null);
      assert.equal(normalizeLinpxSource({ ...source, baseUrl: base }), null);
    }
  }
});

test('conflicting identities and foreign roots cannot impersonate a registered source', () => {
  const [linpx, furry] = getLinpxSources();
  assert.equal(normalizeLinpxSource({ ...linpx, baseUrl: furry.baseUrl }), null);
  assert.equal(normalizeLinpxSource({ ...linpx, bookSourceUrl: furry.baseUrl }), null);
  assert.equal(normalizeLinpxSource({ ...linpx, id: 'unknown' }), null);
  assert.equal(normalizeLinpxSource({ id: linpx.id, type: 'unsupported' }), null);
  for (const value of [null, [], 'linpx', { id: linpx.id }, { bookSourceUrl: DOCUMENTATION_URL }]) {
    assert.equal(normalizeLinpxSource(value), null);
  }
});

test('normalization fixes provenance and discards remote scripts, headers and executable rules', () => {
  for (const source of getLinpxSources()) {
    const imported = normalizeLinpxSource({
      bookSourceUrl: source.baseUrl, bookSourceName: 'changed', sourceUrl: 'https://example.org/source.json',
      documentationUrl: 'https://example.org/docs', jsLib: 'eval(remoteScript)',
      ruleSearch: { bookList: '@js:java.ajax(url)' }, ruleContent: { content: '<js>unsafe()</js>' },
      header: '{"Cookie":"private"}', loginUrl: 'https://example.org/login',
      compatibility: { supported: true, mode: 'native-linpx' },
    });
    assert.deepEqual(imported, source);
    assert.equal(imported.jsLib, undefined);
    assert.equal(imported.ruleSearch, undefined);
    assert.equal(imported.ruleContent, undefined);
    assert.equal(imported.header, undefined);
    assert.equal(imported.loginUrl, undefined);
  }
});
