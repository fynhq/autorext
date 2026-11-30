const hostElement = document.getElementById("host");
const toggle = document.getElementById("auto-toggle");
const note = document.getElementById("note");
const hint = document.getElementById("hint");
const supported = document.getElementById("supported");
const unsupported = document.getElementById("unsupported");
const manage = document.getElementById("manage");
const manageExceptions = document.getElementById("manage-exceptions");

let hostname = "";
let whitelist = [];

function currentMatch() {
  return matchingWhitelistEntry(hostname, whitelist);
}

function render() {
  const match = currentMatch();
  const coveredByParent = match !== null && match !== hostname;
  const enabled = match === null;
  toggle.checked = enabled;
  toggle.disabled = coveredByParent;
  toggle.closest("label").classList.toggle("disabled", coveredByParent);
  note.classList.toggle("off", !enabled);
  note.textContent = coveredByParent
    ? t("popupNoteCovered", match)
    : enabled
      ? t("popupNoteOn")
      : t("popupNoteWhitelisted");
}

function openOptions() {
  browser.runtime.openOptionsPage();
  window.close();
}

manage.addEventListener("click", openOptions);
manageExceptions.addEventListener("click", openOptions);

toggle.addEventListener("change", async () => {
  whitelist = toggle.checked
    ? whitelist.filter((domain) => domain !== hostname)
    : [...whitelist, hostname].sort();
  await browser.storage.local.set({ [WHITELIST_KEY]: whitelist });
  render();
});

(async function init() {
  applyI18n();
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const pageUrl = isReaderUrl(tab?.url) ? articleUrl(tab.url) : tab?.url;
  hostname = hostnameFromUrl(pageUrl);

  if (!hostname) {
    supported.classList.add("hidden");
    unsupported.classList.remove("hidden");
    hint.classList.add("hidden");
    return;
  }

  hostElement.textContent = hostname;
  whitelist = await readWhitelist();
  render();
})();