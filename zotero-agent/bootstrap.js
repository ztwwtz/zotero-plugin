/* global Zotero, Services, ChromeUtils, Components, ZoteroAgentI18n, ZoteroAgentConfig, ZoteroAgentContext, ZoteroAgentPanel */
"use strict";

var chromeHandle = null;
var pluginRootURI = "";
var pluginIDGlobal = "agent@zotero.local";
var panelCssText = "";
var windowControllers = new Map(); // win -> { drawer, splitter, controller, keyHandler, resizeCleanup }
var readerToolbarHandler = null;
var readerSelectionHandler = null;
var readerViewMenuHandler = null;
var readerAnnMenuHandler = null;
var notifierID = null;
var ctxDebounceTimer = null;
var lastSelectionCache = { text: "", ts: 0 };

const STYLE_ID = "zotero-agent-host-style";
const TABBAR_BTN_ID = "zotero-agent-tabbar-btn";
const SPLITTER_ID = "zotero-agent-splitter";
const DRAWER_ID = "zotero-agent-drawer";
const READER_BTN_ID = "zotero-agent-reader-toggle-btn";
const HTML_NS = "http://www.w3.org/1999/xhtml";

let _timerMod = null;
function getTimer() {
  if (!_timerMod) {
    try {
      _timerMod = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    } catch (_e) {
      let mw = Zotero.getMainWindow && Zotero.getMainWindow();
      _timerMod = mw
        ? { setTimeout: mw.setTimeout.bind(mw), clearTimeout: mw.clearTimeout.bind(mw) }
        : { setTimeout: (fn) => fn(), clearTimeout: () => {} };
    }
  }
  return _timerMod;
}

const HOST_CSS = `
  #${TABBAR_BTN_ID} {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 9px;
    margin: 0 4px 0 2px;
    border-radius: 999px;
    border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.32));
    background: var(--material-control, rgba(128, 128, 128, 0.08));
    color: var(--fill-primary, #1f2937);
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    vertical-align: middle;
    transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
    -moz-window-dragging: no-drag;
  }
  #${TABBAR_BTN_ID}:hover {
    border-color: var(--accent-blue, #2563eb);
    color: var(--accent-blue, #2563eb);
    background: rgba(37, 99, 235, 0.08);
  }
  #${TABBAR_BTN_ID}.is-open {
    border-color: var(--accent-blue, #2563eb);
    background: rgba(37, 99, 235, 0.14);
    color: var(--accent-blue, #2563eb);
  }
  #${SPLITTER_ID} {
    width: 5px;
    min-width: 5px;
    cursor: ew-resize;
    background: transparent;
    border-left: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.24));
    transition: background 120ms ease;
    flex-shrink: 0;
  }
  #${SPLITTER_ID}:hover,
  #${SPLITTER_ID}.is-dragging {
    background: rgba(37, 99, 235, 0.22);
    border-left-color: #2563eb;
  }
  #${DRAWER_ID} {
    display: flex;
    flex-direction: column;
    min-width: 280px;
    max-width: 760px;
    height: 100%;
    flex-shrink: 0;
    overflow: hidden;
    background: var(--material-background, #ffffff);
  }
  #${DRAWER_ID}[hidden="true"],
  #${SPLITTER_ID}[hidden="true"] {
    display: none !important;
  }
  #${DRAWER_ID} > .za-shadow-host {
    display: flex;
    flex: 1;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
`;

function updateToggleVisuals(win, isOpen) {
  if (!win || !win.document) return;
  let btn = win.document.getElementById(TABBAR_BTN_ID);
  if (btn) btn.classList.toggle("is-open", !!isOpen);
}

function setDrawerVisible(win, open) {
  let rec = windowControllers.get(win);
  if (!rec) return;
  let wantOpen = !!open;
  rec.isOpen = wantOpen;
  if (wantOpen) {
    rec.splitter.removeAttribute("hidden");
    rec.drawer.removeAttribute("hidden");
    rec.drawer.style.width = ZoteroAgentConfig.getDrawerWidth() + "px";
    rec.controller.refreshContext();
  } else {
    rec.splitter.setAttribute("hidden", "true");
    rec.drawer.setAttribute("hidden", "true");
  }
  ZoteroAgentConfig.setDrawerOpen(wantOpen);
  updateToggleVisuals(win, wantOpen);
}

function toggleDrawer(win) {
  let targetWin = win || (Zotero.getMainWindow && Zotero.getMainWindow());
  if (!targetWin) return;
  let rec = windowControllers.get(targetWin);
  if (!rec) return;
  setDrawerVisible(targetWin, !rec.isOpen);
}

async function handleSelectionAction(action, text) {
  let win = Zotero.getMainWindow && Zotero.getMainWindow();
  if (!win) return;
  let rec = windowControllers.get(win);
  if (!rec) return;
  if (!rec.isOpen) {
    setDrawerVisible(win, true);
  }
  await rec.controller.handleSelectionAction(action, text);
}

function focusAgentInput() {
  let win = Zotero.getMainWindow && Zotero.getMainWindow();
  if (!win) return;
  let rec = windowControllers.get(win);
  if (!rec) return;
  if (!rec.isOpen) {
    setDrawerVisible(win, true);
  }
  rec.controller.focusInput();
}

function getSelectedTextFromReader(reader) {
  try {
    let pdfView = typeof ZoteroAgentContext !== "undefined" ? ZoteroAgentContext.getPDFViewFromReader(reader) : null;
    if (pdfView && pdfView.doc && pdfView.doc.defaultView) {
      let s = String(pdfView.doc.defaultView.getSelection() || "").trim();
      if (s) return s;
    }
    if (reader && reader._iframeWindow) {
      let s2 = String(reader._iframeWindow.getSelection() || "").trim();
      if (s2) return s2;
      let iframes = reader._iframeWindow.document ? [...reader._iframeWindow.document.querySelectorAll("iframe")] : [];
      for (let f of iframes) {
        try {
          let s3 = String((f.contentWindow && f.contentWindow.getSelection()) || "").trim();
          if (s3) return s3;
        } catch (_e) {}
      }
    }
  } catch (_e) {}
  return "";
}

async function getAnnotationsTextFromReader(reader, ids) {
  if (!reader || !Array.isArray(ids) || ids.length === 0) return "";
  let chunks = [];
  try {
    let libID = Zotero.Libraries.userLibraryID;
    if (reader.itemID) {
      let att = await Zotero.Items.getAsync(reader.itemID);
      if (att && att.libraryID) libID = att.libraryID;
    }
    for (let key of ids.slice(0, 5)) {
      let ann = await Zotero.Items.getByLibraryAndKeyAsync(libID, key);
      if (!ann) continue;
      if (typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes([ann]);
      }
      let parts = [];
      let txt = String(ann.annotationText || "").trim();
      let cmt = String(ann.annotationComment || "").trim();
      if (txt) parts.push(txt);
      if (cmt) parts.push(`[批注] ${cmt}`);
      if (parts.length) chunks.push(parts.join("\n"));
    }
  } catch (e) {
    Zotero.logError(e);
  }
  return chunks.join("\n\n").trim();
}

function injectWindowUI(win) {
  if (!win || !win.document || windowControllers.has(win)) return;
  let doc = win.document;

  if (!doc.getElementById(STYLE_ID)) {
    let style = doc.createElementNS(HTML_NS, "style");
    style.id = STYLE_ID;
    style.textContent = HOST_CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // 1. Global top-right toggle pill next to sync button
  let syncBtn = doc.getElementById("zotero-tb-sync");
  if (syncBtn && syncBtn.parentNode && !doc.getElementById(TABBAR_BTN_ID)) {
    let btn = doc.createElementNS(HTML_NS, "button");
    btn.id = TABBAR_BTN_ID;
    btn.type = "button";
    btn.textContent = "✦ AI";
    btn.title = ZoteroAgentI18n.t("toggleTooltip");
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof Zotero.__zoteroAgentToggleDrawer === "function") {
        Zotero.__zoteroAgentToggleDrawer(win);
      }
    });
    let anchor = doc.getElementById("zotero-storage-meter-pill") || doc.getElementById("zotero-tb-sync-error") || syncBtn;
    syncBtn.parentNode.insertBefore(btn, anchor);
  }

  // 2. Full-height independent right drawer + draggable splitter next to #zotero-context-pane
  let contextPane = doc.getElementById("zotero-context-pane");
  if (!contextPane || !contextPane.parentNode) return;

  let splitter = doc.createElementNS(HTML_NS, "div");
  splitter.id = SPLITTER_ID;
  splitter.setAttribute("hidden", "true");

  let drawer = doc.createElementNS(HTML_NS, "div");
  drawer.id = DRAWER_ID;
  drawer.setAttribute("hidden", "true");
  drawer.style.width = ZoteroAgentConfig.getDrawerWidth() + "px";

  let hostDiv = doc.createElementNS(HTML_NS, "div");
  hostDiv.className = "za-shadow-host";
  let shadow = hostDiv.attachShadow({ mode: "open" });
  drawer.appendChild(hostDiv);

  let parent = contextPane.parentNode;
  let afterNode = contextPane.nextSibling;
  parent.insertBefore(splitter, afterNode);
  parent.insertBefore(drawer, afterNode);

  // Smooth horizontal drag resize
  let dragging = false;
  let startX = 0;
  let startWidth = 390;

  const onMouseMove = (ev) => {
    if (!dragging) return;
    let delta = startX - ev.clientX;
    let nextW = Math.max(280, Math.min(760, startWidth + delta));
    drawer.style.width = nextW + "px";
  };

  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove("is-dragging");
    let finalW = parseInt(drawer.style.width, 10) || 390;
    ZoteroAgentConfig.setDrawerWidth(finalW);
  };

  const onSplitterDown = (ev) => {
    ev.preventDefault();
    dragging = true;
    startX = ev.clientX;
    startWidth = drawer.getBoundingClientRect().width || ZoteroAgentConfig.getDrawerWidth();
    splitter.classList.add("is-dragging");
  };

  splitter.addEventListener("mousedown", onSplitterDown);
  win.addEventListener("mousemove", onMouseMove);
  win.addEventListener("mouseup", onMouseUp);

  // Keyboard shortcut Ctrl+Shift+A
  const keyHandler = (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey && String(ev.key || "").toLowerCase() === "a") {
      ev.preventDefault();
      if (typeof Zotero.__zoteroAgentToggleDrawer === "function") {
        Zotero.__zoteroAgentToggleDrawer(win);
      }
    }
  };
  win.addEventListener("keydown", keyHandler);

  let controller = new ZoteroAgentPanel.PanelController(win, shadow, panelCssText, {
    onClose: () => setDrawerVisible(win, false)
  });

  windowControllers.set(win, {
    drawer,
    splitter,
    controller,
    isOpen: false,
    cleanup: () => {
      splitter.removeEventListener("mousedown", onSplitterDown);
      win.removeEventListener("mousemove", onMouseMove);
      win.removeEventListener("mouseup", onMouseUp);
      win.removeEventListener("keydown", keyHandler);
      controller.destroy();
    }
  });

  if (ZoteroAgentConfig.getDrawerOpen()) {
    setDrawerVisible(win, true);
  }
}

function removeWindowUI(win) {
  let rec = windowControllers.get(win);
  if (rec) {
    try {
      rec.cleanup();
    } catch (_e) {}
    windowControllers.delete(win);
  }
  if (!win || !win.document) return;
  for (let id of [TABBAR_BTN_ID, SPLITTER_ID, DRAWER_ID, STYLE_ID]) {
    let el = win.document.getElementById(id);
    if (el) el.remove();
  }
}

function registerReaderHooks(pluginID) {
  if (!Zotero.Reader || typeof Zotero.Reader.registerEventListener !== "function") return;

  // 1. Add sleek AI toggle button directly into every PDF reader's top-right toolbar
  readerToolbarHandler = (event) => {
    let { doc, append } = event;
    if (!doc || doc.getElementById(READER_BTN_ID)) return;

    let btn = doc.createElement("button");
    btn.id = READER_BTN_ID;
    btn.className = "toolbar-button";
    btn.title = ZoteroAgentI18n.t("toggleTooltip");
    btn.setAttribute("aria-label", ZoteroAgentI18n.t("toggleTooltip"));
    btn.style.display = "inline-flex";
    btn.style.alignItems = "center";
    btn.style.justifyContent = "center";
    btn.style.cursor = "pointer";

    let svgNS = "http://www.w3.org/2000/svg";
    let svg = doc.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    let star = doc.createElementNS(svgNS, "path");
    star.setAttribute("d", "M10 3.2L11.55 7.45L15.8 9L11.55 10.55L10 14.8L8.45 10.55L4.2 9L8.45 7.45L10 3.2Z");
    star.setAttribute("stroke", "currentColor");
    star.setAttribute("stroke-width", "1.45");
    star.setAttribute("stroke-linejoin", "round");
    let dot = doc.createElementNS(svgNS, "circle");
    dot.setAttribute("cx", "15.2");
    dot.setAttribute("cy", "14.8");
    dot.setAttribute("r", "1.3");
    dot.setAttribute("fill", "currentColor");
    svg.appendChild(star);
    svg.appendChild(dot);
    btn.appendChild(svg);

    btn.addEventListener("click", () => {
      if (typeof Zotero.__zoteroAgentToggleDrawer === "function") {
        Zotero.__zoteroAgentToggleDrawer();
      }
    });
    append(btn);
  };
  Zotero.Reader.registerEventListener("renderToolbar", readerToolbarHandler, pluginID);

  // 2. Add 1-click Translate / Explain / Ask buttons to PDF text selection popup
  readerSelectionHandler = (event) => {
    let { doc, params, append } = event;
    let selectedText = params && params.annotation && params.annotation.text ? String(params.annotation.text).trim() : "";
    if (!selectedText || !doc) return;
    lastSelectionCache = { text: selectedText, ts: Date.now() };

    let wrap = doc.createElement("div");
    wrap.style.cssText =
      "display:flex;align-items:center;gap:5px;padding:5px 6px 2px 6px;border-top:1px solid rgba(128,128,128,0.2);margin-top:4px;";

    let t = ZoteroAgentI18n.t;
    let buttons = [
      { action: "translate", label: "✦ " + t("selTranslate"), tip: t("selTranslateTip") },
      { action: "explain", label: t("selExplain"), tip: t("selExplainTip") },
      { action: "ask", label: t("selAsk"), tip: t("selAskTip") }
    ];

    for (let spec of buttons) {
      let b = doc.createElement("button");
      b.type = "button";
      b.textContent = spec.label;
      b.title = spec.tip;
      b.style.cssText =
        "appearance:none;border:1px solid rgba(37,99,235,0.35);background:rgba(37,99,235,0.08);color:#2563eb;" +
        "border-radius:6px;padding:2px 8px;font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.4;";
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (typeof Zotero.__zoteroAgentSelectionAction === "function") {
          Zotero.__zoteroAgentSelectionAction(spec.action, selectedText);
        }
      });
      wrap.appendChild(b);
    }

    append(wrap);
  };
  Zotero.Reader.registerEventListener("renderTextSelectionPopup", readerSelectionHandler, pluginID);

  // 3. Add right-click context menu items on PDF page (selection or page)
  readerViewMenuHandler = (event) => {
    let { reader, append } = event;
    let t = ZoteroAgentI18n.t;
    let selectedText = getSelectedTextFromReader(reader);
    if (!selectedText && reader && reader._internalReader && reader._internalReader.canCopy && Date.now() - lastSelectionCache.ts < 30000) {
      selectedText = lastSelectionCache.text;
    }
    if (selectedText) {
      append({
        label: t("ctxMenuAskSelection"),
        onCommand: () => {
          if (typeof Zotero.__zoteroAgentSelectionAction === "function") {
            Zotero.__zoteroAgentSelectionAction("ask", selectedText);
          }
        }
      });
      append({
        label: t("ctxMenuTranslateSelection"),
        onCommand: () => {
          if (typeof Zotero.__zoteroAgentSelectionAction === "function") {
            Zotero.__zoteroAgentSelectionAction("translate", selectedText);
          }
        }
      });
      append({
        label: t("ctxMenuExplainSelection"),
        onCommand: () => {
          if (typeof Zotero.__zoteroAgentSelectionAction === "function") {
            Zotero.__zoteroAgentSelectionAction("explain", selectedText);
          }
        }
      });
    } else {
      append({
        label: t("ctxMenuAskPage"),
        onCommand: () => {
          if (typeof Zotero.__zoteroAgentFocusInput === "function") {
            Zotero.__zoteroAgentFocusInput();
          }
        }
      });
    }
  };
  Zotero.Reader.registerEventListener("createViewContextMenu", readerViewMenuHandler, pluginID);

  // 4. Add right-click context menu items on annotations (in PDF or left sidebar)
  readerAnnMenuHandler = (event) => {
    let { reader, params, append } = event;
    let ids = (params && params.ids) || [];
    if (ids.length === 0) return;
    let t = ZoteroAgentI18n.t;
    append({
      label: t("ctxMenuAskAnnotation"),
      onCommand: async () => {
        let text = await getAnnotationsTextFromReader(reader, ids);
        if (text && typeof Zotero.__zoteroAgentSelectionAction === "function") {
          Zotero.__zoteroAgentSelectionAction("ask", text);
        } else if (typeof Zotero.__zoteroAgentFocusInput === "function") {
          Zotero.__zoteroAgentFocusInput();
        }
      }
    });
    append({
      label: t("ctxMenuExplainAnnotation"),
      onCommand: async () => {
        let text = await getAnnotationsTextFromReader(reader, ids);
        if (text && typeof Zotero.__zoteroAgentSelectionAction === "function") {
          Zotero.__zoteroAgentSelectionAction("explain", text);
        }
      }
    });
  };
  Zotero.Reader.registerEventListener("createAnnotationContextMenu", readerAnnMenuHandler, pluginID);
}

function removeReaderButtons() {
  try {
    let readers = (Zotero.Reader && Zotero.Reader._readers) || [];
    for (let r of readers) {
      let doc = r && r._iframeWindow && r._iframeWindow.document;
      let btn = doc && doc.getElementById(READER_BTN_ID);
      if (btn) btn.remove();
    }
  } catch (_e) {}
}

function scheduleContextRefresh(delayMs = 260) {
  let timer = getTimer();
  if (ctxDebounceTimer) timer.clearTimeout(ctxDebounceTimer);
  ctxDebounceTimer = timer.setTimeout(() => {
    ctxDebounceTimer = null;
    for (let rec of windowControllers.values()) {
      if (rec.isOpen) {
        rec.controller.refreshContext();
      }
    }
  }, delayMs);
}

function install() {}
function uninstall() {}

async function startup({ id, rootURI }) {
  pluginIDGlobal = id;
  pluginRootURI = rootURI;

  const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup
  );
  const manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [["content", "zotero-agent", "content/"]]);

  try {
    Services.obs.notifyObservers(null, "chrome-flush-caches");
  } catch (_e) {}

  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/i18n.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/config.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/history.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/agy.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/llm.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/context.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/mdCache.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/tools.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/markdown.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/panel.js", { ignoreCache: true });

  panelCssText = await Zotero.File.getResourceAsync(rootURI + "content/panel.css");

  Zotero.__zoteroAgentToggleDrawer = toggleDrawer;
  Zotero.__zoteroAgentSelectionAction = handleSelectionAction;
  Zotero.__zoteroAgentFocusInput = focusAgentInput;

  registerReaderHooks(id);

  if (Zotero.Notifier) {
    notifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event, type) => {
          if (type === "tab" && (event === "select" || event === "add" || event === "close")) {
            scheduleContextRefresh(220);
          } else if (type === "item" && (event === "add" || event === "modify" || event === "delete")) {
            scheduleContextRefresh(600);
          }
        }
      },
      ["tab", "item"],
      "zotero-agent"
    );
  }

  for (let win of Zotero.getMainWindows()) {
    if (win.ZoteroPane) {
      onMainWindowLoad({ window: win });
    }
  }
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
    if (ctxDebounceTimer) {
      getTimer().clearTimeout(ctxDebounceTimer);
      ctxDebounceTimer = null;
    }
    if (notifierID && Zotero.Notifier) {
      Zotero.Notifier.unregisterObserver(notifierID);
      notifierID = null;
    }
    if (readerToolbarHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("renderToolbar", readerToolbarHandler);
      } catch (_e) {}
    }
    readerToolbarHandler = null;
    if (readerSelectionHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("renderTextSelectionPopup", readerSelectionHandler);
      } catch (_e) {}
    }
    readerSelectionHandler = null;
    if (readerViewMenuHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("createViewContextMenu", readerViewMenuHandler);
      } catch (_e) {}
    }
    readerViewMenuHandler = null;
    if (readerAnnMenuHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("createAnnotationContextMenu", readerAnnMenuHandler);
      } catch (_e) {}
    }
    readerAnnMenuHandler = null;
    removeReaderButtons();

    if (Zotero.__zoteroAgentToggleDrawer === toggleDrawer) {
      delete Zotero.__zoteroAgentToggleDrawer;
    }
    if (Zotero.__zoteroAgentSelectionAction === handleSelectionAction) {
      delete Zotero.__zoteroAgentSelectionAction;
    }
    if (Zotero.__zoteroAgentFocusInput === focusAgentInput) {
      delete Zotero.__zoteroAgentFocusInput;
    }
    for (let win of [...windowControllers.keys()]) {
      removeWindowUI(win);
    }
    if (chromeHandle) {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  } catch (e) {
    Zotero.logError(e);
  }
}
