/* global Zotero, Services, ChromeUtils, Components, StorageMeterI18n, StorageMeterCalculator, StorageMeterPanel */
"use strict";

var chromeHandle = null;
var pluginRootURI = "";
var pluginVersion = "0.1.0";
var panelCssText = "";
var latestData = null;
var notifierID = null;
var debounceTimer = null;
var isScanning = false;

const STYLE_ID = "zotero-storage-meter-pill-style";
const PILL_ID = "zotero-storage-meter-pill";
const PANEL_ID = "zotero-storage-meter-panel";
const HTML_NS = "http://www.w3.org/1999/xhtml";

let _timerMod = null;
function getTimer() {
  if (!_timerMod) {
    try {
      _timerMod = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    } catch (_e) {
      let win = Zotero.getMainWindow && Zotero.getMainWindow();
      _timerMod = win
        ? { setTimeout: win.setTimeout.bind(win), clearTimeout: win.clearTimeout.bind(win) }
        : { setTimeout: (fn) => fn(), clearTimeout: () => {} };
    }
  }
  return _timerMod;
}

const PILL_CSS = `
  #${PILL_ID} {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px;
    margin: 0 4px 0 2px;
    border-radius: 999px;
    border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.3));
    background: var(--material-control, rgba(128, 128, 128, 0.08));
    color: var(--fill-primary, #1f2937);
    font-size: 11.5px;
    font-weight: 500;
    line-height: 1;
    cursor: pointer;
    vertical-align: middle;
    transition: border-color 120ms ease, background 120ms ease;
    -moz-window-dragging: no-drag;
  }
  #${PILL_ID}:hover {
    border-color: var(--accent-blue, #2563eb);
    background: rgba(37, 99, 235, 0.08);
  }
  #${PILL_ID}.is-warn {
    border-color: rgba(217, 119, 6, 0.55);
    color: #b45309;
    background: rgba(217, 119, 6, 0.1);
  }
  #${PILL_ID}.is-danger {
    border-color: rgba(220, 38, 38, 0.6);
    color: #b91c1c;
    background: rgba(220, 38, 38, 0.11);
  }
  #${PILL_ID} .sm-pill-bar {
    width: 34px;
    height: 5px;
    border-radius: 999px;
    background: rgba(128, 128, 128, 0.25);
    overflow: hidden;
    flex-shrink: 0;
  }
  #${PILL_ID} .sm-pill-fill {
    height: 100%;
    border-radius: 999px;
    background: #059669;
    transition: width 220ms ease;
  }
  #${PILL_ID}.is-warn .sm-pill-fill { background: #d97706; }
  #${PILL_ID}.is-danger .sm-pill-fill { background: #dc2626; }
  #${PILL_ID} .sm-pill-text {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  @media (prefers-color-scheme: dark) {
    #${PILL_ID}.is-warn { color: #fbbf24; }
    #${PILL_ID}.is-danger { color: #f87171; }
  }
`;

function injectWindowUI(win) {
  if (!win || !win.document) return;
  let doc = win.document;

  if (!doc.getElementById(STYLE_ID)) {
    let style = doc.createElementNS(HTML_NS, "style");
    style.id = STYLE_ID;
    style.textContent = PILL_CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }

  let syncBtn = doc.getElementById("zotero-tb-sync");
  if (!syncBtn || !syncBtn.parentNode) return;

  if (!doc.getElementById(PILL_ID)) {
    let pill = doc.createElementNS(HTML_NS, "button");
    pill.id = PILL_ID;
    pill.type = "button";
    pill.title = StorageMeterI18n.t("pillTooltip");

    let textSpan = doc.createElementNS(HTML_NS, "span");
    textSpan.className = "sm-pill-text";
    textSpan.textContent = "☁ " + StorageMeterI18n.t("pillLoading");

    let bar = doc.createElementNS(HTML_NS, "span");
    bar.className = "sm-pill-bar";
    let fill = doc.createElementNS(HTML_NS, "span");
    fill.className = "sm-pill-fill";
    fill.style.width = "0%";
    bar.appendChild(fill);

    pill.appendChild(textSpan);
    pill.appendChild(bar);

    pill.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof Zotero.__storageMeterTogglePanel === "function") {
        Zotero.__storageMeterTogglePanel(win, pill);
      }
    });

    let anchorBefore = doc.getElementById("zotero-tb-sync-error") || syncBtn;
    syncBtn.parentNode.insertBefore(pill, anchorBefore);
  }

  if (!doc.getElementById(PANEL_ID)) {
    let panel = doc.createXULElement("panel");
    panel.id = PANEL_ID;
    panel.setAttribute("type", "arrow");
    panel.setAttribute("animate", "false");
    panel.style.padding = "0";

    let hostDiv = doc.createElementNS(HTML_NS, "div");
    hostDiv.className = "sm-panel-host";
    hostDiv.attachShadow({ mode: "open" });
    panel.appendChild(hostDiv);

    syncBtn.parentNode.appendChild(panel);
  }

  updateWindowPill(win);
}

function removeWindowUI(win) {
  if (!win || !win.document) return;
  for (let id of [PILL_ID, PANEL_ID, STYLE_ID]) {
    let el = win.document.getElementById(id);
    if (el) el.remove();
  }
}

function updateWindowPill(win) {
  if (!win || !win.document) return;
  let pill = win.document.getElementById(PILL_ID);
  if (!pill) return;

  let t = StorageMeterI18n.t;
  let fmtMB = StorageMeterCalculator.formatMB;
  let fmtCompact = StorageMeterCalculator.formatCompactMB;
  let textSpan = pill.querySelector(".sm-pill-text");
  let bar = pill.querySelector(".sm-pill-bar");
  let fill = pill.querySelector(".sm-pill-fill");

  pill.classList.remove("is-warn", "is-danger");

  if (!latestData) {
    if (textSpan) textSpan.textContent = "☁ " + t("pillLoading");
    if (fill) fill.style.width = "0%";
    return;
  }

  let { settings, effectiveUsedMB, quotaMB, remainingMB, ratio } = latestData;
  let isUnlimited = settings.plan === "unlimited" || quotaMB <= 0;

  if (isUnlimited) {
    if (textSpan) textSpan.textContent = "☁ " + t("pillUnlimited", { val: fmtCompact(effectiveUsedMB) });
    if (bar) bar.style.display = "none";
    pill.title = `${t("panelTitle")} — ${fmtMB(effectiveUsedMB)}`;
  } else {
    if (bar) bar.style.display = "";
    let pct = Math.min(100, Math.max(0, ratio * 100));
    if (fill) fill.style.width = pct.toFixed(1) + "%";

    if (remainingMB < 0) {
      pill.classList.add("is-danger");
      if (textSpan) textSpan.textContent = "☁ " + t("pillOverQuota", { val: fmtCompact(Math.abs(remainingMB)) });
    } else {
      if (ratio >= 0.95) pill.classList.add("is-danger");
      else if (ratio >= 0.8) pill.classList.add("is-warn");
      if (textSpan) textSpan.textContent = "☁ " + t("pillRemaining", { val: fmtCompact(remainingMB) });
    }
    pill.title = `${t("panelTitle")}: ${fmtMB(effectiveUsedMB)} / ${fmtMB(quotaMB)} (${(ratio * 100).toFixed(1)}%)`;
  }

  // If panel is open, re-render it live
  let panel = win.document.getElementById(PANEL_ID);
  if (panel && panel.state === "open") {
    renderPanel(win, panel);
  }
}

function renderPanel(win, panel) {
  let hostDiv = panel.querySelector(".sm-panel-host");
  if (!hostDiv || !hostDiv.shadowRoot) return;
  StorageMeterPanel.renderIntoShadow(hostDiv.shadowRoot, panelCssText, latestData, {
    onRefresh: async () => {
      await runScan();
    },
    onOpenWeb: () => {
      panel.hidePopup();
      if (typeof Zotero.launchURL === "function") {
        Zotero.launchURL("https://www.zotero.org/settings/storage");
      } else if (win.ZoteroPane && typeof win.ZoteroPane.loadURI === "function") {
        win.ZoteroPane.loadURI("https://www.zotero.org/settings/storage");
      }
    },
    onSaveSettings: async (newSettings) => {
      StorageMeterCalculator.saveSettings(newSettings);
      await runScan();
    },
    onLocateItem: async (itemID) => {
      panel.hidePopup();
      if (win.Zotero_Tabs) win.Zotero_Tabs.select("zotero-pane");
      if (win.ZoteroPane && typeof win.ZoteroPane.selectItem === "function") {
        await win.ZoteroPane.selectItem(itemID);
      }
    }
  });
}

function togglePanel(win, anchorEl) {
  let panel = win.document.getElementById(PANEL_ID);
  if (!panel) return;
  if (panel.state === "open") {
    panel.hidePopup();
    return;
  }
  renderPanel(win, panel);
  panel.openPopup(anchorEl, "bottomcenter topright", 0, 4, false, false);
  if (!latestData) {
    runScan();
  }
}

async function runScan() {
  if (isScanning) return;
  isScanning = true;
  try {
    latestData = await StorageMeterCalculator.computeUsage();
    for (let win of Zotero.getMainWindows()) {
      updateWindowPill(win);
    }
  } catch (e) {
    Zotero.logError(e);
  } finally {
    isScanning = false;
  }
}

function scheduleScan(delayMs = 1800) {
  let timer = getTimer();
  if (debounceTimer) timer.clearTimeout(debounceTimer);
  debounceTimer = timer.setTimeout(() => {
    debounceTimer = null;
    runScan();
  }, delayMs);
}

function install() {}
function uninstall() {}

async function startup({ version, rootURI }) {
  pluginVersion = version;
  pluginRootURI = rootURI;

  const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup
  );
  const manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zotero-storage-meter", "content/"]
  ]);

  try {
    Services.obs.notifyObservers(null, "chrome-flush-caches");
  } catch (_e) {}

  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/i18n.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/calculator.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/panel.js", { ignoreCache: true });

  panelCssText = await Zotero.File.getResourceAsync(rootURI + "content/panel.css");
  Zotero.__storageMeterTogglePanel = togglePanel;

  if (Zotero.Notifier) {
    notifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event, type, ids) => {
          if (type === "item" && (event === "add" || event === "delete" || event === "trash" || event === "modify")) {
            scheduleScan(2000);
          }
        }
      },
      ["item"],
      "zotero-storage-meter"
    );
  }

  for (let win of Zotero.getMainWindows()) {
    if (win.ZoteroPane) {
      onMainWindowLoad({ window: win });
    }
  }

  // Initial scan shortly after startup so Zotero launch stays snappy
  scheduleScan(600);
}

function onMainWindowLoad({ window }) {
  try {
    injectWindowUI(window);
  } catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowUnload({ window }) {
  try {
    removeWindowUI(window);
  } catch (e) {
    Zotero.logError(e);
  }
}

function shutdown() {
  try {
    if (debounceTimer) {
      getTimer().clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (notifierID && Zotero.Notifier) {
      Zotero.Notifier.unregisterObserver(notifierID);
      notifierID = null;
    }
    if (Zotero.__storageMeterTogglePanel === togglePanel) {
      delete Zotero.__storageMeterTogglePanel;
    }
    for (let win of Zotero.getMainWindows()) {
      removeWindowUI(win);
    }
    latestData = null;
    if (chromeHandle) {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  } catch (e) {
    Zotero.logError(e);
  }
}
