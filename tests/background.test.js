'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
const WHITELIST_KEY = 'autor.whitelist.v1';
const MODE_KEY = 'autor.mode.v1';
const STORAGE_KEY = 'autor.tabState.v1';
const META_KEY = 'autor.tabMeta.v1';
const ARTICLE = 'https://example.com/article';
const OTHER = 'https://example.com/other';

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function flushMany(times) {
  for (let index = 0; index < (times || 8); index += 1) {
    await flush();
  }
}

function createHarness(options) {
  const opts = options || {};
  const local = { ...(opts.local || {}) };
  const session = structuredClone(opts.session || {});
  const sessionSetAttempts = [];
  const tabs = new Map();
  const listeners = {
    storage: [],
    updated: [],
    created: [],
    removed: [],
    committed: [],
    command: [],
    message: []
  };
  const calls = { toggle: 0, remove: 0, goBack: 0, get: 0 };
  const control = {
    toggleFailures: 0,
    failSessionSet: false,
    sessionSetFailuresAfterToggle: 0,
    failLocalSet: false,
    tabGetFailures: []
  };
  let clock = 0;
  let nextTimer = 1;
  const timers = new Map();

  function fakeSetTimeout(callback, delay) {
    const id = nextTimer;
    nextTimer += 1;
    timers.set(id, {
      callback,
      at: clock + (Number(delay) || 0)
    });
    return id;
  }

  function fakeClearTimeout(id) {
    timers.delete(id);
  }

  async function advance(delay) {
    const target = clock + delay;
    while (true) {
      let next = null;
      for (const [id, timer] of timers) {
        if (timer.at > target) continue;
        if (!next || timer.at < next.timer.at) next = { id, timer };
      }
      if (!next) break;
      timers.delete(next.id);
      clock = next.timer.at;
      next.timer.callback();
      await flushMany();
    }
    clock = target;
    await flushMany();
  }

  function emitStorage(changes) {
    for (const listener of listeners.storage) {
      listener(changes, 'local');
    }
  }

  function localSet(values) {
    const changes = {};
    for (const [key, value] of Object.entries(values)) {
      changes[key] = { oldValue: local[key], newValue: value };
      local[key] = value;
    }
    emitStorage(changes);
  }

  const browser = {
    storage: {
      local: {
        async get(query) {
          if (typeof query === 'string') {
            return { [query]: local[query] };
          }
          const out = {};
          for (const [key, fallback] of Object.entries(query || {})) {
            out[key] = key in local ? local[key] : fallback;
          }
          return out;
        },
        async set(values) {
          if (control.failLocalSet) throw new Error('local storage unavailable');
          localSet(values);
        }
      },
      session: {
        async get(query) {
          if (typeof query === 'string') {
            return { [query]: session[query] };
          }
          const out = {};
          for (const [key, fallback] of Object.entries(query || {})) {
            out[key] = key in session ? session[key] : fallback;
          }
          return out;
        },
        async set(values) {
          sessionSetAttempts.push(structuredClone(values));
          if (control.failSessionSet) throw new Error('session unavailable');
          if (calls.toggle > 0 && control.sessionSetFailuresAfterToggle > 0) {
            control.sessionSetFailuresAfterToggle -= 1;
            throw new Error('session unavailable after toggle');
          }
          Object.assign(session, structuredClone(values));
        }
      },
      onChanged: {
        addListener(listener) {
          listeners.storage.push(listener);
        }
      }
    },
    tabs: {
      async get(tabId) {
        calls.get += 1;
        if (control.tabGetFailures.includes(calls.get)) {
          throw new Error('tab get failed');
        }
        const tab = tabs.get(tabId);
        if (!tab) throw new Error('tab missing');
        return { ...tab };
      },
      async query() {
        return Array.from(tabs.values()).map((tab) => ({ ...tab }));
      },
      async toggleReaderMode(tabId) {
        calls.toggle += 1;
        if (control.toggleFailures > 0) {
          control.toggleFailures -= 1;
          throw new Error('toggle failed');
        }
        const tab = tabs.get(tabId);
        if (tab) tab.reader = true;
      },
      async remove(tabId) {
        calls.remove += 1;
        tabs.delete(tabId);
      },
      async goBack() {
        calls.goBack += 1;
      },
      onUpdated: {
        addListener(listener) {
          listeners.updated.push(listener);
        }
      },
      onCreated: {
        addListener(listener) {
          listeners.created.push(listener);
        }
      },
      onRemoved: {
        addListener(listener) {
          listeners.removed.push(listener);
        }
      }
    },
    webNavigation: {
      onCommitted: {
        addListener(listener) {
          listeners.committed.push(listener);
        }
      }
    },
    commands: {
      onCommand: {
        addListener(listener) {
          listeners.command.push(listener);
        }
      }
    },
    runtime: {
      onStartup: { addListener() {} },
      onMessage: {
        addListener(listener) {
          listeners.message.push(listener);
        }
      }
    },
    i18n: {
      getMessage(key) {
        return key;
      },
      getUILanguage() {
        return 'en-US';
      }
    }
  };

  const context = vm.createContext({
    browser,
    console,
    URL,
    Promise,
    Map,
    Set,
    Date,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout
  });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'shared.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'background.js'), 'utf8'), context);

  function setTab(tab) {
    tabs.set(tab.id, {
      pinned: false,
      status: 'complete',
      isArticle: true,
      ...tab
    });
  }

  function commit(tabId, url, transitionQualifiers) {
    const details = {
      tabId,
      frameId: 0,
      url,
      transitionQualifiers: transitionQualifiers || []
    };
    for (const listener of listeners.committed) listener(details);
  }

  function update(tabId, changeInfo) {
    const tab = tabs.get(tabId);
    for (const listener of listeners.updated) {
      listener(tabId, changeInfo, { ...tab });
    }
  }

  function command(name, tab) {
    for (const listener of listeners.command) {
      listener(name, tab ? { ...tab } : undefined);
    }
  }

  function send(message) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`No response for ${message.type}`));
      }, 2000);
      const respond = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      };
      for (const listener of listeners.message) {
        listener(message, { id: 'test' }, respond);
      }
    });
  }

  return {
    advance,
    calls,
    command,
    commit,
    control,
    flush: flushMany,
    local,
    session,
    send,
    sessionSetAttempts,
    setTab,
    tabs,
    update,
    whitelist: {
      get: () => local[WHITELIST_KEY],
      set: (list) => localSet({ [WHITELIST_KEY]: list })
    },
    mode: {
      get: () => local[MODE_KEY],
      set: (value) => localSet({ [MODE_KEY]: value })
    },
    getState: () => session[STORAGE_KEY],
    getMeta: () => session[META_KEY]
  };
}

async function createBackHarness(firstUrl, pinned) {
  const harness = createHarness({
    session: {
      [META_KEY]: {
        1: {
          tracked: true,
          firstUrl,
          skipOnBack: null,
          suppressSkipUntil: 0,
          maybeRestored: false,
          pendingUrl: null
        }
      }
    }
  });
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true, pinned });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  assert.equal(harness.calls.toggle, 1);
  return harness;
}

async function navigateBackToArticle(harness) {
  harness.tabs.get(1).url = ARTICLE;
  harness.commit(1, ARTICLE, ['forward_back']);
  await harness.flush();
}

test('list mutations are serialized and do not lose concurrent entries', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['a.com'] } });
  const [first, second] = await Promise.all([
    harness.send({ type: 'SET_LISTED', domain: 'b.com', listed: true }),
    harness.send({ type: 'SET_LISTED', domain: 'c.com', listed: true })
  ]);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['a.com', 'b.com', 'c.com']);
  assert.deepEqual(Array.from(second.whitelist), ['a.com', 'b.com', 'c.com']);

  const read = await harness.send({ type: 'GET_SETTINGS' });
  assert.equal(read.ok, true);
  assert.equal(read.mode, 'all');
  assert.deepEqual(Array.from(read.whitelist), ['a.com', 'b.com', 'c.com']);
});

test('list messages reject invalid input without writing', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['a.com'] } });
  const result = await harness.send({ type: 'SET_LISTED', domain: '*', listed: true });
  assert.equal(result.ok, false);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['a.com']);
});

test('mode messages persist valid modes and reject unknown ones', async () => {
  const harness = createHarness();
  const invalid = await harness.send({ type: 'SET_MODE', mode: 'bogus' });
  assert.equal(invalid.ok, false);
  assert.equal(harness.mode.get(), undefined);

  const result = await harness.send({ type: 'SET_MODE', mode: 'whitelist' });
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'whitelist');
  assert.equal(harness.mode.get(), 'whitelist');

  const read = await harness.send({ type: 'GET_SETTINGS' });
  assert.equal(read.mode, 'whitelist');
});

test('REMOVE_DOMAINS deletes several domains and stays serialized with other writes', async () => {
  const harness = createHarness({
    local: { [WHITELIST_KEY]: ['a.com', 'b.com', 'c.com'] }
  });
  const [removed, added] = await Promise.all([
    harness.send({ type: 'REMOVE_DOMAINS', domains: ['a.com', 'b.com', 'missing.com'] }),
    harness.send({ type: 'SET_LISTED', domain: 'd.com', listed: true })
  ]);

  assert.equal(removed.ok, true);
  assert.deepEqual(Array.from(removed.whitelist), ['c.com']);
  assert.equal(added.ok, true);
  assert.deepEqual(Array.from(added.whitelist), ['c.com', 'd.com']);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['c.com', 'd.com']);
});

test('REMOVE_DOMAINS normalizes input domains', async () => {
  const harness = createHarness({
    local: { [WHITELIST_KEY]: ['a.com', 'b.com'] }
  });
  const result = await harness.send({
    type: 'REMOVE_DOMAINS',
    domains: [' https://A.com/article ']
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['b.com']);
});

test('REMOVE_DOMAINS rejects payloads without valid domains', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['a.com'] } });
  const notArray = await harness.send({ type: 'REMOVE_DOMAINS', domains: 'a.com' });
  assert.equal(notArray.ok, false);
  const noValid = await harness.send({ type: 'REMOVE_DOMAINS', domains: ['*', ''] });
  assert.equal(noValid.ok, false);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['a.com']);
});

test('RESTORE_DOMAINS restores deletions and stays serialized with additions', async () => {
  const harness = createHarness({
    local: { [WHITELIST_KEY]: ['a.com', 'b.com', 'c.com'] }
  });
  const removed = await harness.send({
    type: 'REMOVE_DOMAINS', domains: ['a.com', 'b.com']
  });
  assert.equal(removed.ok, true);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['c.com']);

  const [restored, added] = await Promise.all([
    harness.send({ type: 'RESTORE_DOMAINS', domains: ['a.com', 'b.com'] }),
    harness.send({ type: 'SET_LISTED', domain: 'd.com', listed: true })
  ]);
  assert.equal(restored.ok, true);
  assert.equal(added.ok, true);
  assert.deepEqual(Array.from(harness.whitelist.get()), ['a.com', 'b.com', 'c.com', 'd.com']);
});

test('RESTORE_DOMAINS reports storage failure without changing the list', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['c.com'] } });
  harness.control.failLocalSet = true;
  const result = await harness.send({
    type: 'RESTORE_DOMAINS', domains: ['a.com', 'b.com']
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'storage');
  assert.deepEqual(Array.from(harness.whitelist.get()), ['c.com']);
});

test('auto-open commits state only after reader mode succeeds', async () => {
  const harness = createHarness();
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getState()[1].handledUrl, ARTICLE);
  assert.equal(harness.getMeta()[1].skipOnBack, ARTICLE);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
  const finalWrite = harness.sessionSetAttempts.at(-1);
  assert.deepEqual(Object.keys(finalWrite).sort(), [META_KEY, STORAGE_KEY].sort());
});

test('a completion write failure clears pending without a partial state', async () => {
  const harness = createHarness();
  harness.control.sessionSetFailuresAfterToggle = 1;
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getState()[1], undefined);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
  assert.equal(harness.getMeta()[1].skipOnBack, null);

  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  assert.equal(harness.calls.toggle, 2);
  assert.equal(harness.getState()[1].handledUrl, ARTICLE);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
});

test('background initialization reconciles stale session pending URLs', async () => {
  const harness = createHarness({
    session: {
      [META_KEY]: {
        1: {
          tracked: true,
          firstUrl: ARTICLE,
          skipOnBack: ARTICLE,
          suppressSkipUntil: 0,
          maybeRestored: false,
          pendingUrl: ARTICLE
        }
      }
    }
  });
  await harness.flush();

  assert.equal(harness.getMeta()[1].pendingUrl, null);
  assert.equal(harness.getMeta()[1].firstUrl, ARTICLE);
  assert.equal(harness.getMeta()[1].skipOnBack, ARTICLE);
});

test('a failed auto-open stays retryable after the final failure', async () => {
  const harness = createHarness();
  harness.control.toggleFailures = 2;
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  await harness.advance(1500);

  assert.equal(harness.calls.toggle, 2);
  assert.equal(harness.getState(), undefined);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
  assert.equal(harness.getMeta()[1].skipOnBack, null);

  harness.control.toggleFailures = 0;
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 3);
  assert.equal(harness.getState()[1].handledUrl, ARTICLE);
});

test('a queued retry rechecks policy and clears pending when now disallowed', async () => {
  const harness = createHarness();
  harness.control.toggleFailures = 1;
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getMeta()[1].pendingUrl, ARTICLE);

  harness.whitelist.set(['example.com']);
  await harness.advance(1500);

  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
  assert.equal(harness.getState(), undefined);
  await harness.advance(3000);
  assert.equal(harness.calls.toggle, 1);
});

test('an old auto-open timer does not operate on a newer navigation', async () => {
  const harness = createHarness();
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();

  harness.tabs.get(1).url = OTHER;
  harness.commit(1, OTHER);
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 0);
});

test('a session write failure prevents the reader toggle and can recover', async () => {
  const harness = createHarness();
  harness.control.failSessionSet = true;
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 0);

  harness.control.failSessionSet = false;
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 1);
});

test('manual reader toggles commit their state only after the API succeeds', async () => {
  const harness = createHarness();
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.command('toggle-reader', harness.tabs.get(1));
  await harness.flush();

  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getState()[1].handledUrl, ARTICLE);

  const readerUrl = `about:reader?url=${encodeURIComponent(ARTICLE)}`;
  harness.tabs.get(1).url = readerUrl;
  harness.command('toggle-reader', harness.tabs.get(1));
  await harness.flush();

  assert.equal(harness.calls.toggle, 2);
  assert.equal(harness.getState()[1].handledUrl, ARTICLE);
  assert.ok(harness.getMeta()[1].suppressSkipUntil > Date.now());
});

test('a failed manual toggle does not leave the tab marked as handled', async () => {
  const harness = createHarness();
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.control.toggleFailures = 1;
  harness.command('toggle-reader', harness.tabs.get(1));
  await harness.flush();

  assert.equal(harness.calls.toggle, 1);
  assert.equal(harness.getState(), undefined);
  assert.equal(harness.getMeta()[1].skipOnBack, null);
});

test('a failed second tabs.get rolls back manual toggle metadata', async () => {
  const harness = createHarness({
    session: {
      [META_KEY]: {
        1: {
          tracked: true,
          firstUrl: ARTICLE,
          skipOnBack: ARTICLE,
          suppressSkipUntil: 123,
          maybeRestored: false,
          pendingUrl: null
        }
      }
    }
  });
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.control.tabGetFailures = [2];
  harness.command('toggle-reader', harness.tabs.get(1));
  await harness.flush();

  assert.equal(harness.calls.get, 2);
  assert.equal(harness.calls.toggle, 0);
  assert.equal(harness.getMeta()[1].skipOnBack, ARTICLE);
  assert.equal(harness.getMeta()[1].suppressSkipUntil, 123);
  assert.equal(harness.getMeta()[1].pendingUrl, null);
});

test('an excepted site is skipped after a live list update', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['example.com'] } });
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(1000);

  assert.equal(harness.calls.toggle, 0);

  const result = await harness.send({
    type: 'SET_LISTED',
    domain: 'example.com',
    listed: false
  });
  assert.equal(result.ok, true);

  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 1);
});

test('whitelist mode opens only listed domains and their subdomains', async () => {
  const harness = createHarness({
    local: { [MODE_KEY]: 'whitelist', [WHITELIST_KEY]: ['example.com'] }
  });

  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  assert.equal(harness.calls.toggle, 1);

  const SUB = 'https://news.example.com/post';
  harness.setTab({ id: 2, url: SUB, isArticle: true });
  harness.commit(2, SUB);
  harness.update(2, { isArticle: true });
  await harness.flush();
  await harness.advance(100);
  assert.equal(harness.calls.toggle, 2);

  const OTHER_SITE = 'https://other.com/article';
  harness.setTab({ id: 3, url: OTHER_SITE, isArticle: true });
  harness.commit(3, OTHER_SITE);
  harness.update(3, { isArticle: true });
  await harness.flush();
  await harness.advance(1000);
  assert.equal(harness.calls.toggle, 2);
});

test('an unlisted site opens after a live switch to whitelist mode', async () => {
  const harness = createHarness({ local: { [WHITELIST_KEY]: ['example.com'] } });
  harness.setTab({ id: 1, url: ARTICLE, isArticle: true });
  harness.commit(1, ARTICLE);
  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(1000);

  assert.equal(harness.calls.toggle, 0);

  const result = await harness.send({ type: 'SET_MODE', mode: 'whitelist' });
  assert.equal(result.ok, true);

  harness.update(1, { isArticle: true });
  await harness.flush();
  await harness.advance(100);

  assert.equal(harness.calls.toggle, 1);
});

test('going back from the first article closes its unpinned tab', async () => {
  const harness = await createBackHarness(ARTICLE, false);
  await navigateBackToArticle(harness);

  assert.equal(harness.calls.remove, 1);
  assert.equal(harness.calls.goBack, 0);
  assert.equal(harness.tabs.has(1), false);
});

test('going back from a later article goes back instead of closing', async () => {
  const harness = await createBackHarness(OTHER, false);
  await navigateBackToArticle(harness);

  assert.equal(harness.calls.remove, 0);
  assert.equal(harness.calls.goBack, 1);
  assert.equal(harness.tabs.has(1), true);
});

test('going back from the first article never closes a pinned tab', async () => {
  const harness = await createBackHarness(ARTICLE, true);
  await navigateBackToArticle(harness);

  assert.equal(harness.calls.remove, 0);
  assert.equal(harness.calls.goBack, 1);
  assert.equal(harness.tabs.has(1), true);
});