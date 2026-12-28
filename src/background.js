const STORAGE_KEY = "autor.tabState.v1";

const AUTO_OPEN_DELAY_MS = 100;
const RECHECK_DELAY_MS = 1200;
const RETRY_DELAY_MS = 1500;

const pendingAutoOpen = new Map();
const retryTimers = new Map();
const navigationGenerations = new Map();
const activeAutoOpen = new Set();

const META_KEY = "autor.tabMeta.v1";
const SKIP_SUPPRESS_MS = 3000;
const STARTUP_GRACE_MS = 30000;

let startupAt = 0;
browser.runtime.onStartup.addListener(() => {
  startupAt = Date.now();
});

const EMPTY_STATE = Object.freeze({ handledUrl: null, readerUrl: null });

let settingsPromise = null;

function getSettings() {
  if (!settingsPromise) {
    settingsPromise = Promise.all([readWhitelist(), readMode()]).then(
      ([whitelist, mode]) => ({ whitelist, mode })
    );
    settingsPromise.catch(() => {
      settingsPromise = null;
    });
  }
  return settingsPromise;
}

function autoOpenAllowed(url) {
  const hostname = hostnameFromUrl(url);
  if (!hostname) {
    return Promise.resolve(true);
  }
  return getSettings().then(({ whitelist, mode }) => {
    const listed = matchingWhitelistEntry(hostname, whitelist) !== null;
    return mode === "whitelist" ? listed : !listed;
  });
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (WHITELIST_KEY in changes || MODE_KEY in changes)) {
    settingsPromise = null;
  }
});

function sessionSnapshot(key) {
  return browser.storage.session
    .get(key)
    .then((stored) => stored[key] ?? {});
}

let statesPromise = null;

function getStates() {
  if (!statesPromise) {
    statesPromise = sessionSnapshot(STORAGE_KEY);
    statesPromise.catch(() => {
      statesPromise = null;
    });
  }
  return statesPromise;
}

let metaPromise = null;

function getMetas() {
  if (!metaPromise) {
    metaPromise = sessionSnapshot(META_KEY);
    metaPromise.catch(() => {
      metaPromise = null;
    });
  }
  return metaPromise;
}

let workQueue = Promise.resolve();

function enqueue(task) {
  const run = workQueue.then(task);
  workQueue = run.catch((error) => console.error("auto-reader:", error));
  run.catch(() => {});
  return run;
}

function getTabState(states, tabId) {
  return states[tabId] ?? EMPTY_STATE;
}

async function saveState(states) {
  try {
    await browser.storage.session.set({ [STORAGE_KEY]: states });
  } catch (error) {
    console.error("auto-reader:", error);
    throw error;
  }
}

async function commitState(states, tabId, state) {
  if (state.handledUrl === null && state.readerUrl === null) {
    if (!(tabId in states)) {
      return;
    }
    delete states[tabId];
  } else {
    states[tabId] = state;
  }
  await saveState(states);
}

function getMeta(metas, tabId) {
  return (metas[tabId] ??= {
    tracked: false,
    firstUrl: null,
    skipOnBack: null,
    suppressSkipUntil: 0,
    maybeRestored: false,
    pendingUrl: null,
  });
}

async function saveMeta(metas) {
  try {
    await browser.storage.session.set({ [META_KEY]: metas });
  } catch (error) {
    console.error("auto-reader:", error);
    throw error;
  }
}

async function clearPending(tabId, url) {
  const metas = await getMetas();
  const meta = metas[tabId];
  if (!meta || meta.pendingUrl === null) {
    activeAutoOpen.delete(tabId);
    return;
  }
  if (url && meta.pendingUrl !== url) {
    return;
  }
  activeAutoOpen.delete(tabId);
  meta.pendingUrl = null;
  await saveMeta(metas);
}

function currentGeneration(tabId) {
  return navigationGenerations.get(tabId) ?? 0;
}

function beginNavigation(tabId) {
  const generation = currentGeneration(tabId) + 1;
  navigationGenerations.set(tabId, generation);
  return generation;
}

function clearRetry(tabId) {
  const timer = retryTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(tabId);
  }
}

function cancelPendingAutoOpen(tabId, url) {
  const pending = pendingAutoOpen.get(tabId);
  if (!pending || (url && sameDocument(pending.url, url))) {
    return;
  }
  clearTimeout(pending.timer);
  pendingAutoOpen.delete(tabId);
}

function scheduleAutoOpen(tabId, url, delay) {
  const pending = pendingAutoOpen.get(tabId);
  if (pending?.url === url) {
    return;
  }
  if (pending) {
    clearTimeout(pending.timer);
  }
  const timer = setTimeout(() => {
    pendingAutoOpen.delete(tabId);
    const generation = currentGeneration(tabId);
    enqueue(() => attemptAutoOpen(tabId, url, generation));
  }, delay);
  pendingAutoOpen.set(tabId, { url, timer });
}

function scheduleReaderRetry(tabId, url, generation, retriesLeft) {
  clearRetry(tabId);
  const timer = setTimeout(() => {
    retryTimers.delete(tabId);
    enqueue(() => enableReaderMode(tabId, url, generation, retriesLeft));
  }, RETRY_DELAY_MS);
  retryTimers.set(tabId, timer);
}

async function attemptAutoOpen(tabId, url, generation) {
  let tab;
  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    return;
  }
  if (tab.url !== url || tab.isArticle !== true) {
    return;
  }

  const states = await getStates();
  const state = { ...getTabState(states, tabId) };
  if (state.handledUrl !== null || state.readerUrl !== null) {
    return;
  }
  if (!(await autoOpenAllowed(url))) {
    return;
  }

  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    return;
  }
  if (tab.url !== url || tab.isArticle !== true ||
      generation !== currentGeneration(tabId)) {
    return;
  }

  const metas = await getMetas();
  const meta = getMeta(metas, tabId);
  if (meta.pendingUrl !== null) {
    return;
  }
  activeAutoOpen.add(tabId);
  meta.pendingUrl = url;
  try {
    await saveMeta(metas);
  } catch (error) {
    activeAutoOpen.delete(tabId);
    meta.pendingUrl = null;
    throw error;
  }

  await enableReaderMode(tabId, url, generation, 1);
}

async function enableReaderMode(tabId, url, generation, retriesLeft) {
  let tab;
  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    await clearPending(tabId, url);
    return;
  }
  if (tab.url !== url || tab.isArticle !== true ||
      generation !== currentGeneration(tabId)) {
    await clearPending(tabId, url);
    return;
  }

  let allowed;
  try {
    allowed = await autoOpenAllowed(url);
  } catch (error) {
    await clearPending(tabId, url);
    throw error;
  }
  if (!allowed) {
    clearRetry(tabId);
    await clearPending(tabId, url);
    return;
  }

  try {
    tab = await browser.tabs.get(tabId);
  } catch {
    await clearPending(tabId, url);
    return;
  }
  if (tab.url !== url || tab.isArticle !== true ||
      generation !== currentGeneration(tabId)) {
    await clearPending(tabId, url);
    return;
  }

  try {
    await browser.tabs.toggleReaderMode(tabId);
  } catch (error) {
    console.warn("auto-reader: failed to enable reader mode", error);
    if (retriesLeft > 0) {
      scheduleReaderRetry(tabId, url, generation, retriesLeft - 1);
      activeAutoOpen.delete(tabId);
    } else {
      await clearPending(tabId, url);
    }
    return;
  }

  try {
    await completeAutoOpen(tabId, url);
  } finally {
    activeAutoOpen.delete(tabId);
  }
}

async function completeAutoOpen(tabId, url) {
  const states = await getStates();
  const metas = await getMetas();
  const nextStates = { ...states };
  const nextMetas = { ...metas };

  const state = { ...getTabState(states, tabId) };
  if (state.handledUrl === null && state.readerUrl === null) {
    state.handledUrl = url;
  }
  nextStates[tabId] = state;

  const meta = { ...getMeta(nextMetas, tabId) };
  nextMetas[tabId] = meta;
  if (meta.pendingUrl === url) {
    meta.pendingUrl = null;
  }
  meta.skipOnBack = url;
  meta.suppressSkipUntil = 0;

  try {
    await browser.storage.session.set({
      [STORAGE_KEY]: nextStates,
      [META_KEY]: nextMetas,
    });
  } catch (error) {
    console.error("auto-reader:", error);
    const cleanupMetas = { ...metas };
    const previousMeta = metas[tabId];
    if (previousMeta?.pendingUrl === url) {
      cleanupMetas[tabId] = { ...previousMeta, pendingUrl: null };
    }
    statesPromise = Promise.resolve(states);
    metaPromise = Promise.resolve(cleanupMetas);
    try {
      await browser.storage.session.set({
        [STORAGE_KEY]: states,
        [META_KEY]: cleanupMetas,
      });
    } catch (cleanupError) {
      console.error("auto-reader: failed to clear pending auto-open", cleanupError);
    }
    throw error;
  }

  statesPromise = Promise.resolve(nextStates);
  metaPromise = Promise.resolve(nextMetas);
}

async function reconcilePendingAutoOpen() {
  const metas = await getMetas();
  const nextMetas = { ...metas };
  let changed = false;

  for (const [key, meta] of Object.entries(metas)) {
    const tabId = Number(key);
    if (
      meta.pendingUrl !== null &&
      !activeAutoOpen.has(tabId) &&
      !pendingAutoOpen.has(tabId) &&
      !retryTimers.has(tabId)
    ) {
      nextMetas[key] = { ...meta, pendingUrl: null };
      changed = true;
    }
  }

  if (changed) {
    metaPromise = Promise.resolve(nextMetas);
    await saveMeta(nextMetas);
  }
}

async function handleCommitted(details, generation) {
  const metas = await getMetas();
  const meta = metas[details.tabId];
  if (!meta) {
    return;
  }

  if (meta.tracked && meta.firstUrl === null && /^https?:/.test(details.url)) {
    meta.firstUrl = details.url;
    await saveMeta(metas);
  }

  const articleUrl = meta.skipOnBack;
  if (articleUrl === null || isReaderUrl(details.url)) {
    return;
  }

  meta.skipOnBack = null;
  const suppressed = meta.suppressSkipUntil > Date.now();
  meta.suppressSkipUntil = 0;
  await saveMeta(metas);

  if (
    suppressed ||
    !sameDocument(details.url, articleUrl) ||
    !(details.transitionQualifiers ?? []).includes("forward_back")
  ) {
    return;
  }

  let tab;
  try {
    tab = await browser.tabs.get(details.tabId);
  } catch {
    return;
  }
  if (generation !== currentGeneration(details.tabId) ||
      !sameDocument(tab.url, details.url)) {
    return;
  }

  if (
    meta.tracked &&
    !meta.maybeRestored &&
    meta.firstUrl !== null &&
    sameDocument(meta.firstUrl, articleUrl)
  ) {
    if (!tab.pinned) {
      try {
        await browser.tabs.remove(details.tabId);
        return;
      } catch (error) {
        console.warn("auto-reader: failed to close the article tab", error);
      }
    }
  }

  try {
    await browser.tabs.goBack(details.tabId);
  } catch (error) {
    console.warn("auto-reader: failed to skip the article page", error);
  }
}

async function handleUpdate(tabId, changeInfo, tab) {
  const states = await getStates();
  const state = { ...getTabState(states, tabId) };
  const url = tab.url ?? "";
  let dirty = false;

  if (changeInfo.url) {
    cancelPendingAutoOpen(tabId, changeInfo.url);
    clearRetry(tabId);

    const metas = await getMetas();
    const meta = metas[tabId];
    if (meta?.pendingUrl && !isReaderUrl(changeInfo.url) &&
        !sameDocument(changeInfo.url, meta.pendingUrl)) {
      meta.pendingUrl = null;
      await saveMeta(metas);
    }

    if (isReaderUrl(changeInfo.url)) {
      state.readerUrl = articleUrl(changeInfo.url);
      dirty = true;
    } else if (state.readerUrl !== null) {
      const closedReader = sameDocument(changeInfo.url, state.readerUrl);
      state.readerUrl = null;
      state.handledUrl = closedReader ? changeInfo.url : null;
      dirty = true;
    } else if (state.handledUrl !== null) {
      if (!sameDocument(changeInfo.url, state.handledUrl)) {
        state.handledUrl = null;
        dirty = true;
      }
    }
  }

  const eligible =
    /^https?:/.test(url) &&
    !isReaderUrl(url) &&
    (state.handledUrl === null || !sameDocument(state.handledUrl, url));

  if (eligible) {
    const article = changeInfo.isArticle === true || tab.isArticle === true;
    if (article || tab.status === "complete") {
      const delay = article ? AUTO_OPEN_DELAY_MS : RECHECK_DELAY_MS;
      if (await autoOpenAllowed(url)) {
        scheduleAutoOpen(tabId, url, delay);
      }
    }
  }

  if (dirty) {
    await commitState(states, tabId, state);
  }
}

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (
    !changeInfo.url &&
    changeInfo.isArticle !== true &&
    changeInfo.status !== "complete"
  ) {
    return;
  }
  enqueue(() => handleUpdate(tabId, changeInfo, tab));
});

browser.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) {
    return;
  }
  const generation = beginNavigation(details.tabId);
  enqueue(() => handleCommitted(details, generation));
});

browser.tabs.onCreated.addListener((tab) => {
  if (tab.id === undefined) {
    return;
  }
  navigationGenerations.set(tab.id, 0);
  enqueue(async () => {
    const metas = await getMetas();
    metas[tab.id] = {
      tracked: true,
      firstUrl: null,
      skipOnBack: null,
      suppressSkipUntil: 0,
      maybeRestored: startupAt !== 0 && Date.now() - startupAt < STARTUP_GRACE_MS,
      pendingUrl: null,
    };
    await saveMeta(metas);
  });
});

browser.tabs.onRemoved.addListener((tabId) => {
  enqueue(async () => {
    cancelPendingAutoOpen(tabId);
    clearRetry(tabId);
    activeAutoOpen.delete(tabId);
    navigationGenerations.delete(tabId);

    const metas = await getMetas();
    if (tabId in metas) {
      delete metas[tabId];
      await saveMeta(metas);
    }
    const states = await getStates();
    if (tabId in states) {
      delete states[tabId];
      await saveState(states);
    }
  });
});

async function toggleReader(tab) {
  if (!tab) {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  }
  if (!tab || tab.id === undefined) {
    return;
  }

  let current;
  try {
    current = await browser.tabs.get(tab.id);
  } catch {
    return;
  }
  if (!current.url) {
    return;
  }

  cancelPendingAutoOpen(tab.id);
  clearRetry(tab.id);
  const targetUrl = current.url;
  const leavingReader = isReaderUrl(targetUrl);
  const metas = await getMetas();
  const meta = getMeta(metas, tab.id);
  const previous = {
    skipOnBack: meta.skipOnBack,
    suppressSkipUntil: meta.suppressSkipUntil,
    pendingUrl: meta.pendingUrl,
  };
  if (leavingReader) {
    meta.suppressSkipUntil = Date.now() + SKIP_SUPPRESS_MS;
  } else {
    meta.skipOnBack = null;
  }
  meta.pendingUrl = null;
  await saveMeta(metas);

  try {
    current = await browser.tabs.get(tab.id);
  } catch {
    Object.assign(meta, previous);
    await saveMeta(metas);
    return;
  }
  if (current.url !== targetUrl) {
    Object.assign(meta, previous);
    await saveMeta(metas);
    return;
  }

  try {
    await browser.tabs.toggleReaderMode(tab.id);
  } catch (error) {
    Object.assign(meta, previous);
    await saveMeta(metas);
    console.warn("auto-reader: failed to toggle reader mode", error);
    return;
  }

  const states = await getStates();
  const handledUrl = leavingReader ? articleUrl(targetUrl) : targetUrl;
  await commitState(states, tab.id, {
    ...getTabState(states, tab.id),
    handledUrl: handledUrl ?? null,
  });
}

browser.commands.onCommand.addListener((command, tab) => {
  if (command !== "toggle-reader") {
    return;
  }
  enqueue(() => toggleReader(tab));
});

function settingsResponse({ whitelist, mode }) {
  return {
    ok: true,
    whitelist: normalizeWhitelist(whitelist),
    mode: normalizeMode(mode),
  };
}

async function setListed(domain, listed) {
  const hostname = normalizeDomain(domain);
  if (!hostname) {
    return { ok: false, error: "invalid" };
  }

  const settings = await getSettings();
  const domains = new Set(settings.whitelist);
  if (listed) {
    domains.add(hostname);
  } else {
    domains.delete(hostname);
  }
  const next = [...domains].sort();
  await browser.storage.local.set({ [WHITELIST_KEY]: next });
  settingsPromise = Promise.resolve({ whitelist: next, mode: settings.mode });
  return { ok: true, whitelist: next };
}

async function setMode(mode) {
  if (mode !== "all" && mode !== "whitelist") {
    return { ok: false, error: "invalid" };
  }

  const settings = await getSettings();
  await browser.storage.local.set({ [MODE_KEY]: mode });
  settingsPromise = Promise.resolve({ whitelist: settings.whitelist, mode });
  return { ok: true, mode };
}

async function removeDomains(values) {
  const targets = new Set(values.map(normalizeDomain).filter(Boolean));
  if (targets.size === 0) {
    return { ok: false, error: "invalid" };
  }

  const settings = await getSettings();
  const next = settings.whitelist.filter((domain) => !targets.has(domain));
  if (next.length === settings.whitelist.length) {
    return { ok: true, whitelist: settings.whitelist };
  }
  await browser.storage.local.set({ [WHITELIST_KEY]: next });
  settingsPromise = Promise.resolve({ whitelist: next, mode: settings.mode });
  return { ok: true, whitelist: next };
}

async function restoreDomains(values) {
  const targets = new Set(values.map(normalizeDomain).filter(Boolean));
  if (targets.size === 0) {
    return { ok: false, error: "invalid" };
  }

  const settings = await getSettings();
  const next = [...new Set([...settings.whitelist, ...targets])].sort();
  if (next.length === settings.whitelist.length) {
    return { ok: true, whitelist: settings.whitelist };
  }
  await browser.storage.local.set({ [WHITELIST_KEY]: next });
  settingsPromise = Promise.resolve({ whitelist: next, mode: settings.mode });
  return { ok: true, whitelist: next };
}

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "GET_SETTINGS") {
    enqueue(getSettings).then(
      (settings) => sendResponse(settingsResponse(settings)),
      () => sendResponse({ ok: false, error: "storage" })
    );
    return true;
  }

  if (message.type === "SET_LISTED") {
    if (typeof message.domain !== "string" ||
        typeof message.listed !== "boolean") {
      sendResponse({ ok: false, error: "invalid" });
      return false;
    }
    enqueue(() => setListed(message.domain, message.listed)).then(
      sendResponse,
      () => sendResponse({ ok: false, error: "storage" })
    );
    return true;
  }

  if (message.type === "SET_MODE") {
    if (typeof message.mode !== "string") {
      sendResponse({ ok: false, error: "invalid" });
      return false;
    }
    enqueue(() => setMode(message.mode)).then(
      sendResponse,
      () => sendResponse({ ok: false, error: "storage" })
    );
    return true;
  }

  if (message.type === "REMOVE_DOMAINS") {
    if (!Array.isArray(message.domains)) {
      sendResponse({ ok: false, error: "invalid" });
      return false;
    }
    enqueue(() => removeDomains(message.domains)).then(
      sendResponse,
      () => sendResponse({ ok: false, error: "storage" })
    );
    return true;
  }

  if (message.type === "RESTORE_DOMAINS") {
    if (!Array.isArray(message.domains)) {
      sendResponse({ ok: false, error: "invalid" });
      return false;
    }
    enqueue(() => restoreDomains(message.domains)).then(
      sendResponse,
      () => sendResponse({ ok: false, error: "storage" })
    );
    return true;
  }

  return false;
});

enqueue(reconcilePendingAutoOpen);