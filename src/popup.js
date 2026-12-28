const hostElement = document.getElementById("host");
const toggle = document.getElementById("auto-toggle");
const note = document.getElementById("note");
const hint = document.getElementById("hint");
const supported = document.getElementById("supported");
const unsupported = document.getElementById("unsupported");
const manage = document.getElementById("manage");
const manageExceptions = document.getElementById("manage-exceptions");
const error = document.getElementById("error");

let hostname = "";
let whitelist = [];
let mode = "all";
let ready = false;
let busy = false;

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

function currentMatch() {
  return matchingWhitelistEntry(hostname, whitelist);
}

function render() {
  const whitelistMode = mode === "whitelist";
  manageExceptions.textContent = t(
    whitelistMode ? "popupManageWhitelist" : "popupManage"
  );

  if (!ready) {
    toggle.disabled = true;
    toggle.closest("label").classList.add("disabled");
    return;
  }

  if (!hostname) {
    toggle.disabled = true;
    toggle.closest("label").classList.add("disabled");
    hint.classList.add("hidden");
    return;
  }

  const match = currentMatch();
  const parentMatch = matchingParentWhitelistEntry(hostname, whitelist);
  const coveredByParent = parentMatch !== null;
  const enabled = whitelistMode ? match !== null : match === null;

  toggle.checked = enabled;
  toggle.disabled = busy || coveredByParent;
  toggle.closest("label").classList.toggle("disabled", busy || coveredByParent);
  note.classList.toggle("off", !enabled);

  if (coveredByParent) {
    note.textContent = t(
      whitelistMode ? "popupNoteCoveredOn" : "popupNoteCoveredOff",
      parentMatch
    );
  } else if (whitelistMode) {
    note.textContent = t(enabled ? "popupNoteOn" : "popupNoteNotListed");
  } else {
    note.textContent = t(enabled ? "popupNoteOn" : "popupNoteExcluded");
  }

  hint.textContent = t(whitelistMode ? "popupHintWhitelist" : "popupHintAll");
  hint.classList.toggle("hidden", coveredByParent);
}

async function openOptions() {
  try {
    await browser.runtime.openOptionsPage();
    window.close();
  } catch {
    showError(t("popupOpenSettingsFailed"));
  }
}

manage.addEventListener("click", openOptions);
manageExceptions.addEventListener("click", openOptions);

toggle.addEventListener("change", async () => {
  if (
    !ready ||
    busy ||
    matchingParentWhitelistEntry(hostname, whitelist) !== null
  ) {
    render();
    return;
  }
  const desired = toggle.checked;
  busy = true;
  toggle.disabled = true;
  try {
    whitelist = await requestSetListed(
      hostname,
      mode === "whitelist" ? desired : !desired
    );
    showError("");
  } catch {
    toggle.checked = !desired;
    showError(t("saveFailed"));
  } finally {
    busy = false;
    render();
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (!ready || area !== "local") {
    return;
  }
  let changed = false;
  if (WHITELIST_KEY in changes) {
    whitelist = normalizeWhitelist(changes[WHITELIST_KEY].newValue);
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
  toggle.disabled = true;
  toggle.closest("label").classList.add("disabled");

  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const pageUrl = isReaderUrl(tab?.url) ? articleUrl(tab.url) : tab?.url;
    hostname = hostnameFromUrl(pageUrl);

    if (!hostname) {
      supported.classList.add("hidden");
      unsupported.classList.remove("hidden");
      hint.classList.add("hidden");
    } else {
      hostElement.textContent = hostname;
    }

    ({ mode, whitelist } = await requestSettings());
    ready = true;
    render();
  } catch {
    showError(t("loadFailed"));
  }
})();