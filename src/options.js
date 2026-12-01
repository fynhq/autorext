const form = document.getElementById("add-form");
const input = document.getElementById("domain");
const addButton = document.getElementById("add-button");
const list = document.getElementById("list");
const empty = document.getElementById("empty");
const error = document.getElementById("error");
const about = document.getElementById("about");

let domains = [];
let ready = false;
let busy = false;

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

function render() {
  input.disabled = !ready || busy;
  addButton.disabled = !ready || busy;
  list.textContent = "";
  empty.hidden = !ready || domains.length > 0;

  for (const domain of domains) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = domain;

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = t("remove");
    remove.disabled = busy;
    remove.setAttribute("aria-label", t("removeFromWhitelistAria", domain));
    remove.addEventListener("click", () => removeDomain(domain));

    item.append(name, remove);
    list.append(item);
  }
}

async function removeDomain(domain) {
  if (!ready || busy) {
    return;
  }
  busy = true;
  render();
  try {
    domains = await requestSetException(domain, false);
    showError("");
  } catch {
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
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
    domains = await requestSetException(domain, true);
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
  if (!ready || area !== "local" || !(WHITELIST_KEY in changes)) {
    return;
  }
  domains = normalizeWhitelist(changes[WHITELIST_KEY].newValue);
  render();
});

(async function init() {
  applyI18n();
  about.textContent = `AutoR v${browser.runtime.getManifest().version}`;
  input.disabled = true;
  addButton.disabled = true;
  empty.hidden = true;

  try {
    domains = await requestWhitelist();
    ready = true;
    render();
  } catch {
    showError(t("loadFailed"));
    render();
  }
})();