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
const modeInputs = Array.from(document.querySelectorAll('input[name="mode"]'));

let domains = [];
let selected = new Set();
let mode = "all";
let ready = false;
let busy = false;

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
  list.textContent = "";
  empty.hidden = !ready || domains.length > 0;

  for (const domain of domains) {
    const item = document.createElement("li");

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "row-select";
    check.checked = selected.has(domain);
    check.disabled = busy;
    check.setAttribute("aria-label", t("selectDomainAria", domain));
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
    remove.disabled = busy;
    remove.setAttribute(
      "aria-label",
      t(
        whitelistMode ? "removeFromWhitelistAria" : "removeFromExceptionsAria",
        domain
      )
    );
    remove.addEventListener("click", () => removeDomain(domain));

    item.append(check, name, remove);
    list.append(item);
  }

  renderSelection();
}

async function removeDomain(domain) {
  if (!ready || busy) {
    return;
  }
  busy = true;
  render();
  try {
    domains = await requestSetListed(domain, false);
    selected.delete(domain);
    showError("");
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
}

async function removeSelectedDomains() {
  if (!ready || busy || selected.size === 0) {
    return;
  }
  busy = true;
  render();
  try {
    domains = await requestRemoveDomains([...selected]);
    selected.clear();
    showError("");
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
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
