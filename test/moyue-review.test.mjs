import test from 'node:test';
import assert from 'node:assert/strict';
import { MoyueLibrary, SCHEMA_VERSION } from '../moyue/src/library.js';

const clone = value => value === undefined ? undefined : structuredClone(value);
class ReviewStorage {
  constructor() { this.data = new Map([['schema', SCHEMA_VERSION]]); this.offline = false; this.afterPut = null; }
  guard() { if (this.offline) throw new Error('simulated process loss'); }
  async get(key) { this.guard(); return clone(this.data.get(key)); }
  async put(key, value) {
    this.guard();
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 128 * 1024) throw new Error('storage value exceeds 128 KiB');
    this.data.set(key, clone(value));
    this.afterPut?.(key, value);
  }
  async delete(key) { this.guard(); for (const item of Array.isArray(key) ? key : [key]) this.data.delete(item); }
  async list({ prefix = '' } = {}) { this.guard(); return new Map([...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, clone(value)])); }
  async setAlarm() { this.guard(); }
  async deleteAlarm() { this.guard(); }
  async transaction(callback) {
    const snapshot = clone(this.data);
    try { return await callback(this); } catch (error) { this.data = snapshot; throw error; }
  }
}
const rawSource = name => ({ bookSourceName: name, bookSourceUrl: 'https://' + name.toLowerCase() + '.readers.org/' });
const supportedSource = {
  schemaVersion: 1, name: 'Review Source', type: 'json', baseUrl: 'https://books.readers.org',
  search: { url: '/search?q={{query}}', items: 'books', fields: { title: 'title', bookUrl: 'url' } },
  book: { url: '{{bookUrl}}', fields: { title: 'title' }, chapters: { items: 'chapters', fields: { title: 'title', url: 'url' } } },
  chapter: { url: '{{chapterUrl}}', fields: { title: 'title', content: 'content' } },
};
function library(storage, engine) { return new MoyueLibrary({ storage, blockConcurrencyWhile: callback => callback() }, { ENGINE: engine }); }
async function runToEnd(instance, id, max = 20) {
  for (let i = 0; i < max; i++) { if ((await instance.job(id)).status !== 'running') return instance.job(id); await instance.alarm(); }
  throw new Error('Task never completed');
}

test('review: UI cancel POST with no JSON body cancels its task', async () => {
  const storage = new ReviewStorage(), instance = library(storage);
  await instance.ready;
  const job = await instance.startImport({ json: [rawSource('Alpha')] });
  const response = await instance.fetch(new Request('https://moyue.readers.org/api/jobs/' + job.id + '/cancel', { method: 'POST' }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).status, 'cancelled');
});

test('review: valid long search descriptions do not exceed per-value persistent storage limits', async () => {
  const storage = new ReviewStorage();
  const instance = library(storage, async action => {
    assert.equal(action, 'search');
    return { books: Array.from({ length: 20 }, (_, index) => ({ title: '修仙作品' + index, bookUrl: 'https://books.readers.org/book/' + index, description: '界'.repeat(5000) })) };
  });
  await instance.ready;
  await instance.saveSource(supportedSource);
  const job = await instance.startSearch({ query: '修仙', scope: 'all' });
  const completed = await runToEnd(instance, job.id);
  assert.equal(completed.status, 'completed');
  assert.ok(completed.results.length > 0 && completed.results.length <= 20);
  assert.equal(completed.resultsTruncated, completed.results.length < 20);
});

test('review: every published search result still has a readable book record at the result cap', async () => {
  const storage = new ReviewStorage();
  const instance = library(storage, async (action, payload) => {
    assert.equal(action, 'search');
    return { books: Array.from({ length: 20 }, (_, index) => ({ title: payload.source.name + index, bookUrl: payload.source.baseUrl + '/book/' + index })) };
  });
  await instance.ready;
  for (let index = 0; index < 6; index++) await instance.saveSource({ ...supportedSource, name: 'Source ' + index, baseUrl: 'https://books' + index + '.readers.org' });
  const job = await instance.startSearch({ query: '修仙', scope: 'all' });
  const completed = await runToEnd(instance, job.id);
  assert.equal(completed.status, 'completed');
  assert.ok(completed.results.length > 0);
  const missing = [];
  for (const book of completed.results) if (!await storage.get('book:' + book.id)) missing.push(book.id);
  assert.deepEqual(missing, [], 'published search results must not link to evicted books');
});

test('review: process loss between progress writes does not skip later import entries', async () => {
  const storage = new ReviewStorage();
  let instance = library(storage);
  await instance.ready;
  const job = await instance.startImport({ json: [rawSource('Alpha'), rawSource('Beta')] });
  storage.afterPut = (key, value) => {
    if (key === 'job:' + job.id && value.done === 1) { storage.offline = true; throw new Error('simulated process loss after progress'); }
  };
  await assert.rejects(instance.alarm(), /simulated process loss/);
  storage.offline = false; storage.afterPut = null;
  instance = library(storage); await instance.ready;
  const completed = await runToEnd(instance, job.id);
  assert.equal(completed.status, 'completed');
  const sources = await instance.sources();
  assert.deepEqual(sources.sources.map(source => source.name).sort(), ['Alpha', 'Beta']);
  assert.equal(completed.done, 2);
});

test('review: cancel while a chapter is fetching leaves no unpublished TXT parts', async () => {
  const storage = new ReviewStorage();
  let release, entered;
  const inFlight = new Promise(resolve => { entered = resolve; });
  const remote = new Promise(resolve => { release = resolve; });
  const instance = library(storage, async action => {
    if (action === 'book') return { book: { title: '测试书', chapters: [{ title: '第一章', url: 'https://books.readers.org/chapter/1' }] } };
    assert.equal(action, 'chapter'); entered(); return remote;
  });
  await instance.ready;
  const { source } = await instance.saveSource(supportedSource);
  const storedSource = await storage.get('source:' + source.id);
  const book = await instance.putBook({ title: '测试书', bookUrl: 'https://books.readers.org/book/1' }, storedSource);
  const job = await instance.startDownload({ bookId: book.id });
  await instance.alarm();
  const advancing = instance.alarm(); await inFlight;
  await instance.cancel(job.id);
  release({ chapter: { title: '第一章', content: '春'.repeat(1001) } });
  await advancing;
  assert.equal((await instance.job(job.id)).status, 'cancelled');
  assert.equal((await storage.list({ prefix: 'part:' + job.id + ':' })).size, 0);
  const file = await instance.fetch(new Request('https://moyue.readers.org/api/downloads/' + job.id + '/file'));
  assert.equal(file.status, 409);
});
