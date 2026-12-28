const WHITELIST_KEY = "autor.whitelist.v1";
const MODE_KEY = "autor.mode.v1";

function normalizeMode(value) {
  return value === "whitelist" ? "whitelist" : "all";
}

function isReaderUrl(url) {
  return typeof url === "string" && url.startsWith("about:reader?");
}

function articleUrl(readerUrl) {
  try {
    return new URL(readerUrl).searchParams.get("url") ?? readerUrl;
  } catch {
    return readerUrl;
  }
}

function stripFragment(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

function sameDocument(a, b) {
  return stripFragment(a) === stripFragment(b);
}

function canonicalHostname(hostname) {
  return hostname.toLowerCase().replace(/\.$/, "");
}

function normalizeDomain(input) {
  if (typeof input !== "string") {
    return "";
  }
  const value = input.trim();
  if (!value) {
    return "";
  }
  try {
    const parsed = new URL(value.includes("://") ? value : `http://${value}`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    const hostname = canonicalHostname(parsed.hostname);
    return /[\s*]/.test(hostname) ? "" : hostname;
  } catch {
    return "";
  }
}

function hostnameFromUrl(url) {
  if (typeof url !== "string") {
    return "";
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return canonicalHostname(parsed.hostname);
  } catch {
    return "";
  }
}

function matchingWhitelistEntry(hostname, domains) {
  if (!hostname || !Array.isArray(domains)) {
    return null;
  }
  let match = null;
  for (const domain of domains) {
    if (
      (hostname === domain || hostname.endsWith(`.${domain}`)) &&
      (match === null || domain.length > match.length)
    ) {
      match = domain;
    }
  }
  return match;
}

function matchingParentWhitelistEntry(hostname, domains) {
  if (!hostname || !Array.isArray(domains)) {
    return null;
  }
  let match = null;
  for (const domain of domains) {
    if (
      hostname !== domain &&
      hostname.endsWith(`.${domain}`) &&
      (match === null || domain.length > match.length)
    ) {
      match = domain;
    }
  }
  return match;
}

function normalizeWhitelist(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map(normalizeDomain).filter(Boolean))].sort();
}

async function readWhitelist() {
  const stored = await browser.storage.local.get(WHITELIST_KEY);
  return normalizeWhitelist(stored[WHITELIST_KEY]);
}

async function readMode() {
  const stored = await browser.storage.local.get(MODE_KEY);
  return normalizeMode(stored[MODE_KEY]);
}

async function requestSettings() {
  const response = await browser.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (!response?.ok) {
    throw new Error("settings-unavailable");
  }
  return {
    mode: normalizeMode(response.mode),
    whitelist: normalizeWhitelist(response.whitelist),
  };
}

async function requestSetListed(domain, listed) {
  const response = await browser.runtime.sendMessage({
    type: "SET_LISTED",
    domain,
    listed,
  });
  if (!response?.ok) {
    throw new Error("settings-unavailable");
  }
  return normalizeWhitelist(response.whitelist);
}

async function requestSetMode(mode) {
  const response = await browser.runtime.sendMessage({ type: "SET_MODE", mode });
  if (!response?.ok) {
    throw new Error("settings-unavailable");
  }
  return normalizeMode(response.mode);
}

async function requestRemoveDomains(domains) {
  const response = await browser.runtime.sendMessage({
    type: "REMOVE_DOMAINS",
    domains,
  });
  if (!response?.ok) {
    throw new Error("settings-unavailable");
  }
  return normalizeWhitelist(response.whitelist);
}

async function requestRestoreDomains(domains) {
  const response = await browser.runtime.sendMessage({
    type: "RESTORE_DOMAINS",
    domains,
  });
  if (!response?.ok) {
    throw new Error("settings-unavailable");
  }
  return normalizeWhitelist(response.whitelist);
}

function t(key, substitutions) {
  try {
    return browser.i18n.getMessage(key, substitutions) || key;
  } catch {
    return key;
  }
}

function applyI18n(root) {
  const scope = root || (typeof document !== "undefined" ? document : null);
  if (!scope) {
    return;
  }
  const doc = scope.ownerDocument || scope;
  if (doc.documentElement) {
    doc.documentElement.lang = browser.i18n.getUILanguage();
  }
  for (const element of scope.querySelectorAll("[data-i18n]")) {
    element.textContent = t(element.getAttribute("data-i18n"));
  }
  for (const element of scope.querySelectorAll("[data-i18n-title]")) {
    element.title = t(element.getAttribute("data-i18n-title"));
  }
  for (const element of scope.querySelectorAll("[data-i18n-aria-label]")) {
    element.setAttribute("aria-label", t(element.getAttribute("data-i18n-aria-label")));
  }
  for (const element of scope.querySelectorAll("[data-i18n-placeholder]")) {
    element.placeholder = t(element.getAttribute("data-i18n-placeholder"));
  }
}
