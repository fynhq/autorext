const form = document.getElementById("add-form");
const input = document.getElementById("domain");
const addButton = document.getElementById("add-button");
const list = document.getElementById("list");
const empty = document.getElementById("empty");
const error = document.getElementById("error");
const about = document.getElementById("about");
const listHeading = document.getElementById("list-heading");
const listDesc = document.getElementById("list-desc");
const toolbar = document.getElementById("list-toolbar");
const selectAll = document.getElementById("select-all");
const selectionCount = document.getElementById("selection-count");
const removeSelectedButton = document.getElementById("remove-selected");
const undoBar = document.getElementById("undo-bar");
const undoMessage = document.getElementById("undo-message");
const undoButton = document.getElementById("undo-button");
const modeInputs = Array.from(document.querySelectorAll('input[name="mode"]'));

let domains = [];
let selected = new Set();
let mode = "all";
let ready = false;
let busy = false;
let undoState = null;
const rows = new Map();

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

function renderSelection() {
  const total = domains.length;
  const count = selected.size;
  selectAll.checked = total > 0 && count === total;
  selectAll.indeterminate = count > 0 && count < total;
  selectAll.disabled = !ready || busy || total === 0;
  selectionCount.textContent = count > 0 ? t("selectionCount", count) : "";
  removeSelectedButton.disabled = !ready || busy || count === 0;
}

function renderUndo() {
  undoBar.hidden = undoState === null;
  undoButton.disabled = !ready || busy || undoState === null;
  if (undoState === null) {
    undoMessage.textContent = "";
  }
}

function createRow(domain) {
  const item = document.createElement("li");

  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "row-select";
  check.addEventListener("change", () => {
    if (check.checked) {
      selected.add(domain);
    } else {
      selected.delete(domain);
    }
    renderSelection();
  });

  const name = document.createElement("span");
  name.textContent = domain;

  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = t("remove");
  remove.addEventListener("click", () => removeDomain(domain));

  item.append(check, name, remove);
  const row = { item, check, remove };
  rows.set(domain, row);
  return row;
}

function render() {
  const whitelistMode = mode === "whitelist";
  const domainSet = new Set(domains);
  selected = new Set([...selected].filter((domain) => domainSet.has(domain)));

  for (const radio of modeInputs) {
    radio.checked = radio.value === mode;
    radio.disabled = !ready || busy;
  }

  listHeading.textContent = t(
    whitelistMode ? "whitelistHeadingWhitelist" : "whitelistHeadingAll"
  );
  listDesc.textContent = t(
    whitelistMode ? "whitelistDescWhitelist" : "whitelistDescAll"
  );
  empty.textContent = t(
    whitelistMode ? "whitelistEmptyWhitelist" : "whitelistEmptyAll"
  );
  input.setAttribute(
    "aria-label",
    t(whitelistMode ? "whitelistInputAriaWhitelist" : "whitelistInputAriaAll")
  );

  input.disabled = !ready || busy;
  addButton.disabled = !ready || busy;
  toolbar.hidden = !ready || domains.length === 0;
  empty.hidden = !ready || domains.length > 0;

  for (const [domain, row] of rows) {
    if (!domainSet.has(domain)) {
      row.item.remove();
      rows.delete(domain);
    }
  }

  for (let index = 0; index < domains.length; index += 1) {
    const domain = domains[index];
    const row = rows.get(domain) || createRow(domain);
    row.check.checked = selected.has(domain);
    row.check.disabled = !ready || busy;
    row.check.setAttribute("aria-label", t("selectDomainAria", domain));
    row.remove.disabled = !ready || busy;
    row.remove.setAttribute(
      "aria-label",
      t(
        whitelistMode ? "removeFromWhitelistAria" : "removeFromExceptionsAria",
        domain
      )
    );

    const current = list.children[index];
    if (current !== row.item) {
      list.insertBefore(row.item, current || null);
    }
  }

  renderSelection();
  renderUndo();
}

function setUndo(removedDomains, focusDomain) {
  undoState = {
    domains: removedDomains,
    focusDomain,
  };
  undoMessage.textContent = t(
    removedDomains.length === 1 ? "undoRemovedSingle" : "undoRemovedMultiple",
    removedDomains.length === 1 ? removedDomains[0] : removedDomains.length
  );
}

function focusDomainRow(domain, selectionControl = false) {
  const row = rows.get(domain);
  if (!row) {
    input.focus();
    return;
  }
  (selectionControl ? row.check : row.remove).focus();
}

function focusAfterRemoval(index) {
  if (domains.length === 0) {
    input.focus();
    return;
  }
  const nextIndex = Math.min(Math.max(index, 0), domains.length - 1);
  focusDomainRow(domains[nextIndex]);
}

async function removeDomain(domain) {
  if (!ready || busy) {
    return;
  }
  const removedIndex = domains.indexOf(domain);
  const previousDomains = domains;
  busy = true;
  render();
  let succeeded = false;
  try {
    domains = await requestSetListed(domain, false);
    if (previousDomains.includes(domain) && !domains.includes(domain)) {
      setUndo([domain], domain);
    }
    selected.delete(domain);
    showError("");
    succeeded = true;
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
  if (succeeded) {
    focusAfterRemoval(removedIndex);
  } else {
    focusDomainRow(domain);
  }
}

async function removeSelectedDomains() {
  if (!ready || busy || selected.size === 0) {
    return;
  }
  const previousDomains = domains;
  const targets = [...selected];
  const targetSet = new Set(targets);
  const removedIndex = Math.min(
    ...targets.map((domain) => previousDomains.indexOf(domain))
  );
  busy = true;
  render();
  let succeeded = false;
  try {
    domains = await requestRemoveDomains(targets);
    const removed = previousDomains.filter(
      (domain) => targetSet.has(domain) && !domains.includes(domain)
    );
    if (removed.length > 0) {
      setUndo(removed, removed[0]);
    }
    selected.clear();
    showError("");
    succeeded = true;
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
  if (succeeded) {
    focusAfterRemoval(removedIndex);
  } else {
    removeSelectedButton.focus();
  }
}

async function undoRemoval() {
  if (!ready || busy || undoState === null) {
    return;
  }
  const snapshot = undoState;
  busy = true;
  render();
  let restored = false;
  try {
    domains = await requestRestoreDomains(snapshot.domains);
    undoState = null;
    showError("");
    restored = true;
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
  if (restored) {
    focusDomainRow(snapshot.focusDomain, snapshot.domains.length > 1);
  } else {
    undoButton.focus();
  }
}

selectAll.addEventListener("change", () => {
  if (!ready || busy) {
    return;
  }
  if (selectAll.checked) {
    for (const domain of domains) {
      selected.add(domain);
    }
  } else {
    selected.clear();
  }
  render();
});

removeSelectedButton.addEventListener("click", removeSelectedDomains);
undoButton.addEventListener("click", undoRemoval);

async function changeMode(next) {
  if (!ready || busy || next === mode) {
    return;
  }
  busy = true;
  render();
  try {
    mode = await requestSetMode(next);
    showError("");
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
}

for (const radio of modeInputs) {
  radio.addEventListener("change", () => {
    if (radio.checked) {
      changeMode(radio.value);
    }
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!ready || busy) {
    return;
  }
  const domain = normalizeDomain(input.value);
  if (!domain) {
    showError(t("invalidDomain"));
    return;
  }

  busy = true;
  render();
  let saved = false;
  try {
    domains = await requestSetListed(domain, true);
    showError("");
    saved = true;
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
  if (saved) {
    input.value = "";
    input.focus();
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (!ready || area !== "local") {
    return;
  }
  let changed = false;
  if (WHITELIST_KEY in changes) {
    domains = normalizeWhitelist(changes[WHITELIST_KEY].newValue);
    changed = true;
  }
  if (MODE_KEY in changes) {
    mode = normalizeMode(changes[MODE_KEY].newValue);
    changed = true;
  }
  if (changed) {
    render();
  }
});

(async function init() {
  applyI18n();
  about.textContent = `AutoR v${browser.runtime.getManifest().version}`;
  input.disabled = true;
  addButton.disabled = true;
  empty.hidden = true;

  try {
    ({ mode, whitelist: domains } = await requestSettings());
    ready = true;
    render();
  } catch {
    showError(t("loadFailed"));
    render();
  }
})();
