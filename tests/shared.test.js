'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadShared() {
  const context = vm.createContext({ URL });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'src', 'shared.js'), 'utf8'),
    context
  );
  return context;
}

test('matchingWhitelistEntry returns the longest exact or parent entry', () => {
  const shared = loadShared();
  const domains = ['example.com', 'news.example.com', 'other.com'];
  assert.equal(shared.matchingWhitelistEntry('news.example.com', domains), 'news.example.com');
  assert.equal(shared.matchingWhitelistEntry('www.news.example.com', domains), 'news.example.com');
  assert.equal(shared.matchingWhitelistEntry('unrelated.net', domains), null);
});

test('matchingParentWhitelistEntry ignores an exact entry but keeps its parent', () => {
  const shared = loadShared();
  const domains = ['example.com', 'news.example.com'];
  assert.equal(
    shared.matchingParentWhitelistEntry('news.example.com', domains),
    'example.com'
  );
  assert.equal(shared.matchingParentWhitelistEntry('example.com', domains), null);
});

test('matchingParentWhitelistEntry chooses the longest covering parent', () => {
  const shared = loadShared();
  const domains = ['example.com', 'news.example.com'];
  assert.equal(
    shared.matchingParentWhitelistEntry('www.news.example.com', domains),
    'news.example.com'
  );
});

test('parent matching rejects lookalike suffixes and invalid input', () => {
  const shared = loadShared();
  assert.equal(
    shared.matchingParentWhitelistEntry('notexample.com', ['example.com']),
    null
  );
  assert.equal(shared.matchingParentWhitelistEntry('', ['example.com']), null);
  assert.equal(shared.matchingParentWhitelistEntry('a.example.com', null), null);
});
