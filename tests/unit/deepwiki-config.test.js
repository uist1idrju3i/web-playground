import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../../.devin/wiki.json', import.meta.url), 'utf8'));

function assertNoteShape(note) {
  assert.deepEqual(Object.keys(note).sort(), ['author', 'content']);
  assert.equal(typeof note.content, 'string');
  assert.notEqual(note.content.trim(), '');
  assert.ok(note.content.length <= 10_000, 'note exceeds the documented 10,000 character limit');
  assert.equal(typeof note.author, 'string');
  assert.notEqual(note.author.trim(), '');
}

test('DeepWiki wiki.json uses the documented shape and limits', () => {
  assert.deepEqual(Object.keys(config).sort(), ['pages', 'repo_notes']);
  assert.ok(Array.isArray(config.repo_notes));
  assert.ok(Array.isArray(config.pages));
  assert.equal(config.pages.length, 30);
  assert.equal(config.repo_notes.length, 10);

  const pageNotes = config.pages.flatMap((page) => page.page_notes);
  const allNotes = [...config.repo_notes, ...pageNotes];
  assert.equal(allNotes.length, 100);
  for (const note of allNotes) assertNoteShape(note);
});

test('DeepWiki page hierarchy is unique, acyclic, and fully noted', () => {
  const titles = config.pages.map((page) => page.title);
  assert.equal(new Set(titles).size, titles.length);
  const titleSet = new Set(titles);

  for (const page of config.pages) {
    assert.deepEqual(
      Object.keys(page).sort(),
      ['page_notes', 'purpose', 'title'].concat(page.parent ? ['parent'] : []).sort(),
    );
    assert.notEqual(page.title.trim(), '');
    assert.notEqual(page.purpose.trim(), '');
    assert.ok(Array.isArray(page.page_notes));
    assert.equal(page.page_notes.length, 3);
    if (page.parent) {
      assert.ok(titleSet.has(page.parent), `${page.title} has unknown parent ${page.parent}`);
      assert.notEqual(page.parent, page.title);
    }
  }

  const parentByTitle = new Map(config.pages.map((page) => [page.title, page.parent]));
  for (const title of titles) {
    const seen = new Set();
    let current = title;
    while (parentByTitle.get(current)) {
      current = parentByTitle.get(current);
      assert.ok(!seen.has(current), `cycle in page hierarchy at ${current}`);
      seen.add(current);
    }
  }
});
