/* global Zotero, Services, ChromeUtils, Components, NoteMapI18n, NoteMapStore, NoteMapTagsBoxPatcher, NoteMapReaderTagSelectorPatcher, NoteMapTagManagerView, NoteMapCanvasView */
"use strict";

var chromeHandle;
var noteMapStore;
var noteMapPatcher;
var noteMapReaderSelectorPatcher;
var registeredMenuIDs = [];
var readerToolbarHandler = null;
var readerSidebarHeaderHandler = null;
var readerTabNotifierID = null;
var unsubscribeLocaleBootstrap = null;
var openTabID = null;
var openTabInstance = null;
var openCanvasTabID = null;
var openCanvasTabInstance = null;
var windowListener = null;
var pluginRootURI = "";
var pluginIDGlobal = "notemap@zotero.local";
var pluginVersionGlobal = "0.3.4";

const TOOLBAR_TAG_BTN_ID = "zotero-notemap-toolbar-tag-manager";
const TOOLBAR_CANVAS_BTN_ID = "zotero-notemap-toolbar-canvas-map";
const TAB_TYPE_MANAGER = "notemap-tag-manager";
const TAB_TYPE_CANVAS = "notemap-canvas-map";

function tr(key, vars) {
  return typeof NoteMapI18n !== "undefined" ? NoteMapI18n.t(key, vars) : key;
}

function log(msg) {
  Zotero.debug("[NoteMap] " + msg);
}

function getMainWindow() {
  return Zotero.getMainWindow();
}

function renderMountError(win, container, e) {
  let errDiv = win.document.createElementNS("http://www.w3.org/1999/xhtml", "div");
  errDiv.style.cssText =
    "padding:24px;font-family:sans-serif;color:#b91c1c;background:#fef2f2;height:100%;width:100%;box-sizing:border-box;white-space:pre-wrap;";
  errDiv.textContent = tr("mountErrorPrefix") + (e && e.message ? e.message : String(e)) + (e && e.stack ? "\n\n" + e.stack : "");
  container.replaceChildren(errDiv);
}

async function openTagManagerTab() {
  if (!noteMapStore) {
    if (typeof Zotero.__noteMapOpenTagManager === "function" && Zotero.__noteMapOpenTagManager !== openTagManagerTab) {
      return Zotero.__noteMapOpenTagManager();
    }
    return;
  }
  let win = getMainWindow();
  if (!win || !win.Zotero_Tabs) return;

  if (openTabID) {
    let existing = win.document.getElementById(openTabID);
    if (existing) {
      win.Zotero_Tabs.select(openTabID);
      return;
    }
    openTabID = null;
  }

  let { id, container } = win.Zotero_Tabs.add({
    type: TAB_TYPE_MANAGER,
    title: tr("pluginTitle"),
    data: {},
    select: true,
    onClose: () => {
      if (openTabInstance) {
        try {
          openTabInstance.destroy();
        } catch (_e) {}
        openTabInstance = null;
      }
      if (openTabID === id) {
        openTabID = null;
      }
    }
  });
  openTabID = id;

  try {
    let [cssText, htmlText] = await Promise.all([
      Zotero.File.getResourceAsync(pluginRootURI + "content/tag-manager.css"),
      Zotero.File.getResourceAsync(pluginRootURI + "content/tag-manager.html")
    ]);

    let host = {
      Zotero,
      Services,
      i18n: NoteMapI18n,
      mainWindow: win,
      store: noteMapStore,
      version: pluginVersionGlobal,
      openItem: async (itemSummary) => {
        await openTargetItem(itemSummary);
      },
      openCanvasMap: (collectionId) => {
        openCanvasMapTab(collectionId);
      }
    };

    openTabInstance = NoteMapTagManagerView.mount(container, host, cssText, htmlText);
  } catch (e) {
    Zotero.logError(e);
    renderMountError(win, container, e);
  }
}

async function openCanvasMapTab(collectionId = null) {
  if (!noteMapStore) {
    if (typeof Zotero.__noteMapOpenCanvasMap === "function" && Zotero.__noteMapOpenCanvasMap !== openCanvasMapTab) {
      return Zotero.__noteMapOpenCanvasMap(collectionId);
    }
    return;
  }
  let win = getMainWindow();
  if (!win || !win.Zotero_Tabs) return;

  if (openCanvasTabID) {
    let existing = win.document.getElementById(openCanvasTabID);
    if (existing) {
      win.Zotero_Tabs.select(openCanvasTabID);
      if (collectionId && openCanvasTabInstance && typeof openCanvasTabInstance.setCollectionScope === "function") {
        openCanvasTabInstance.setCollectionScope(collectionId);
      }
      return;
    }
    openCanvasTabID = null;
  }

  let { id, container } = win.Zotero_Tabs.add({
    type: TAB_TYPE_CANVAS,
    title: tr("canvasTitle"),
    data: {},
    select: true,
    onClose: () => {
      if (openCanvasTabInstance) {
        try {
          openCanvasTabInstance.destroy();
        } catch (_e) {}
        openCanvasTabInstance = null;
      }
      if (openCanvasTabID === id) {
        openCanvasTabID = null;
      }
    }
  });
  openCanvasTabID = id;

  try {
    let [cssText, htmlText] = await Promise.all([
      Zotero.File.getResourceAsync(pluginRootURI + "content/canvas-map.css"),
      Zotero.File.getResourceAsync(pluginRootURI + "content/canvas-map.html")
    ]);

    let host = {
      Zotero,
      Services,
      i18n: NoteMapI18n,
      mainWindow: win,
      store: noteMapStore,
      version: pluginVersionGlobal,
      openItem: async (itemSummary) => {
        await openTargetItem(itemSummary);
      },
      openPdf: async (attachmentID) => {
        if (attachmentID) {
          await Zotero.Reader.open(attachmentID);
        }
      },
      locatePaper: async (paperID) => {
        if (paperID && win.ZoteroPane) {
          win.Zotero_Tabs.select("zotero-pane");
          await win.ZoteroPane.selectItem(paperID);
        }
      },
      openTagManager: () => {
        openTagManagerTab();
      }
    };

    openCanvasTabInstance = NoteMapCanvasView.mount(container, host, cssText, htmlText, { collectionId });
  } catch (e) {
    Zotero.logError(e);
    renderMountError(win, container, e);
  }
}

async function openTargetItem(itemSummary) {
  let win = getMainWindow();
  if (!win || !itemSummary) return;

  if (itemSummary.kind === "annotation" && itemSummary.attachmentID) {
    await Zotero.Reader.open(itemSummary.attachmentID, { annotationKey: itemSummary.key });
    return;
  }

  if (itemSummary.kind === "note" && itemSummary.id) {
    if (Zotero.Notes && typeof Zotero.Notes.open === "function") {
      await Zotero.Notes.open(itemSummary.id, undefined, { openInWindow: false });
      return;
    }
  }

  let targetID = itemSummary.parentID || itemSummary.id;
  if (targetID && win.ZoteroPane) {
    win.Zotero_Tabs.select("zotero-pane");
    await win.ZoteroPane.selectItem(targetID);
  }
}

function addToolbarButtons(win) {
  if (!win || !win.document) return;
  let toolbar = win.document.getElementById("zotero-items-toolbar");
  if (!toolbar) return;

  let searchBox = win.document.getElementById("zotero-tb-search");
  let insertTarget = searchBox && searchBox.parentNode === toolbar ? searchBox : null;

  if (!win.document.getElementById(TOOLBAR_CANVAS_BTN_ID)) {
    let canvasBtn = win.document.createXULElement("toolbarbutton");
    canvasBtn.id = TOOLBAR_CANVAS_BTN_ID;
    canvasBtn.className = "zotero-tb-button";
    canvasBtn.setAttribute("tabindex", "-1");
    canvasBtn.setAttribute("tooltiptext", tr("canvasToolbarTooltip"));
    canvasBtn.setAttribute("aria-label", tr("canvasToolbarLabel"));
    canvasBtn.style.listStyleImage = `url("${pluginRootURI}content/icons/notemap-canvas.svg")`;
    canvasBtn.addEventListener("command", () => {
      if (typeof Zotero.__noteMapOpenCanvasMap === "function") {
        Zotero.__noteMapOpenCanvasMap();
      }
    });
    if (insertTarget) toolbar.insertBefore(canvasBtn, insertTarget);
    else toolbar.appendChild(canvasBtn);
  }

  if (!win.document.getElementById(TOOLBAR_TAG_BTN_ID)) {
    let tagBtn = win.document.createXULElement("toolbarbutton");
    tagBtn.id = TOOLBAR_TAG_BTN_ID;
    tagBtn.className = "zotero-tb-button";
    tagBtn.setAttribute("tabindex", "-1");
    tagBtn.setAttribute("tooltiptext", tr("toolbarTooltip"));
    tagBtn.setAttribute("aria-label", tr("toolbarLabel"));
    tagBtn.style.listStyleImage = `url("${pluginRootURI}content/icons/notemap-tag.svg")`;
    tagBtn.addEventListener("command", () => {
      if (typeof Zotero.__noteMapOpenTagManager === "function") {
        Zotero.__noteMapOpenTagManager();
      }
    });
    if (insertTarget) toolbar.insertBefore(tagBtn, insertTarget);
    else toolbar.appendChild(tagBtn);
  }
}

function removeToolbarButtons(win) {
  if (!win || !win.document) return;
  for (let id of [TOOLBAR_CANVAS_BTN_ID, TOOLBAR_TAG_BTN_ID]) {
    let btn = win.document.getElementById(id);
    if (btn) btn.remove();
  }
}

function registerMenus(pluginID) {
  if (!Zotero.MenuManager || typeof Zotero.MenuManager.registerMenu !== "function") {
    return;
  }

  let toolsReg = Zotero.MenuManager.registerMenu({
    menuID: "notemap-tools-menu",
    pluginID,
    target: "main/menubar/tools",
    menus: [
      {
        menuType: "menuitem",
        l10nID: "notemap-menu-open-canvas-map",
        icon: `${pluginRootURI}content/icons/notemap-canvas.svg`,
        onCommand: () => {
          if (typeof Zotero.__noteMapOpenCanvasMap === "function") {
            Zotero.__noteMapOpenCanvasMap();
          }
        }
      },
      {
        menuType: "menuitem",
        l10nID: "notemap-menu-open-tag-manager",
        icon: `${pluginRootURI}content/icons/notemap-tag.svg`,
        onCommand: () => {
          if (typeof Zotero.__noteMapOpenTagManager === "function") {
            Zotero.__noteMapOpenTagManager();
          }
        }
      }
    ]
  });
  if (toolsReg) registeredMenuIDs.push(toolsReg);

  let colReg = Zotero.MenuManager.registerMenu({
    menuID: "notemap-collection-menu",
    pluginID,
    target: "main/library/collection",
    menus: [
      {
        menuType: "menuitem",
        l10nID: "notemap-menu-open-canvas-map",
        icon: `${pluginRootURI}content/icons/notemap-canvas.svg`,
        onCommand: () => {
          let win = getMainWindow();
          let col = win && win.ZoteroPane && win.ZoteroPane.getSelectedCollection();
          if (typeof Zotero.__noteMapOpenCanvasMap === "function") {
            Zotero.__noteMapOpenCanvasMap(col ? col.id : null);
          }
        }
      },
      {
        menuType: "menuitem",
        l10nID: "notemap-menu-open-tag-manager",
        icon: `${pluginRootURI}content/icons/notemap-tag.svg`,
        onCommand: () => {
          if (typeof Zotero.__noteMapOpenTagManager === "function") {
            Zotero.__noteMapOpenTagManager();
          }
        }
      }
    ]
  });
  if (colReg) registeredMenuIDs.push(colReg);
}

function registerReaderToolbarButton(pluginID) {
  if (!Zotero.Reader || typeof Zotero.Reader.registerEventListener !== "function") {
    return;
  }
  readerToolbarHandler = (event) => {
    let { doc, append } = event;
    if (noteMapReaderSelectorPatcher && doc) {
      noteMapReaderSelectorPatcher.attachDocument(doc);
    }
    if (doc.getElementById("zotero-notemap-reader-tag-btn")) return;
    let btn = doc.createElement("button");
    btn.id = "zotero-notemap-reader-tag-btn";
    btn.className = "toolbar-button";
    btn.title = tr("toolbarTooltip");
    btn.setAttribute("aria-label", tr("toolbarTooltip"));
    btn.style.display = "inline-flex";
    btn.style.alignItems = "center";
    btn.style.justifyContent = "center";
    btn.style.cursor = "pointer";

    let svgNS = "http://www.w3.org/2000/svg";
    let svg = doc.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    let path = doc.createElementNS(svgNS, "path");
    path.setAttribute(
      "d",
      "M2.25 3.75A1.5 1.5 0 0 1 3.75 2.25h4.19a1.5 1.5 0 0 1 1.06.44l4.56 4.56a1.5 1.5 0 0 1 0 2.12l-4.19 4.19a1.5 1.5 0 0 1-2.12 0L2.69 9a1.5 1.5 0 0 1-.44-1.06V3.75Z"
    );
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.35");
    path.setAttribute("stroke-linejoin", "round");
    let dot = doc.createElementNS(svgNS, "circle");
    dot.setAttribute("cx", "5.4");
    dot.setAttribute("cy", "5.4");
    dot.setAttribute("r", "1.1");
    dot.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    svg.appendChild(dot);
    btn.appendChild(svg);

    btn.addEventListener("click", () => {
      if (typeof Zotero.__noteMapOpenTagManager === "function") {
        Zotero.__noteMapOpenTagManager();
      }
    });
    append(btn);
  };
  Zotero.Reader.registerEventListener("renderToolbar", readerToolbarHandler, pluginID);

  readerSidebarHeaderHandler = (event) => {
    if (noteMapReaderSelectorPatcher && event && event.doc) {
      noteMapReaderSelectorPatcher.attachDocument(event.doc);
    }
  };
  Zotero.Reader.registerEventListener("renderSidebarAnnotationHeader", readerSidebarHeaderHandler, pluginID);

  if (Zotero.Notifier && !readerTabNotifierID) {
    readerTabNotifierID = Zotero.Notifier.registerObserver(
      {
        notify: (event, type) => {
          if (type === "tab" && (event === "select" || event === "add") && noteMapReaderSelectorPatcher) {
            noteMapReaderSelectorPatcher.attachExistingReaders();
          }
        }
      },
      ["tab"],
      "zotero-notemap-reader-selector"
    );
  }
}

function removeReaderToolbarButtons() {
  try {
    let readers = (Zotero.Reader && Zotero.Reader._readers) || [];
    for (let r of readers) {
      let doc = r && r._iframeWindow && r._iframeWindow.document;
      let btn = doc && doc.getElementById("zotero-notemap-reader-tag-btn");
      if (btn) btn.remove();
    }
  } catch (_e) {}
}

function watchAuxiliaryWindows() {
  if (windowListener) return;
  windowListener = {
    onOpenWindow(xulWindow) {
      let domWindow = xulWindow.docShell && xulWindow.docShell.domWindow;
      if (!domWindow) return;
      let onLoad = () => {
        domWindow.removeEventListener("load", onLoad, false);
        let href = domWindow.location && domWindow.location.href;
        if (href && (href.includes("reader.xhtml") || href.includes("note.xhtml") || href.includes("zoteroPane.xhtml"))) {
          if (noteMapPatcher) {
            noteMapPatcher.patchWindow(domWindow);
          }
        }
      };
      domWindow.addEventListener("load", onLoad, false);
    },
    onCloseWindow(xulWindow) {
      let domWindow = xulWindow.docShell && xulWindow.docShell.domWindow;
      if (domWindow && noteMapPatcher) {
        noteMapPatcher.unpatchWindow(domWindow);
      }
    }
  };
  Services.wm.addListener(windowListener);

  let enumerator = Services.wm.getEnumerator(null);
  while (enumerator.hasMoreElements()) {
    let w = enumerator.getNext();
    let href = w.location && w.location.href;
    if (href && (href.includes("reader.xhtml") || href.includes("note.xhtml"))) {
      noteMapPatcher.patchWindow(w);
    }
  }
}

function install() {}

function uninstall() {}

async function startup({ id, version, rootURI }) {
  pluginIDGlobal = id;
  pluginVersionGlobal = version;
  pluginRootURI = rootURI;
  log(`Starting v${version}`);

  const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup
  );
  const manifestURI = Services.io.newURI(rootURI + "manifest.json");
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zotero-notemap", "content/"]
  ]);

  try {
    Services.obs.notifyObservers(null, "chrome-flush-caches");
  } catch (_e) {}

  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/i18n.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/store.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/tagsBoxPatcher.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/readerTagSelectorPatcher.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/tag-manager.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/canvas-map.js", { ignoreCache: true });

  noteMapStore = new NoteMapStore();
  Zotero.__noteMapOpenTagManager = openTagManagerTab;
  Zotero.__noteMapOpenCanvasMap = openCanvasMapTab;

  const openManagerSafe = () => {
    if (typeof Zotero.__noteMapOpenTagManager === "function") {
      Zotero.__noteMapOpenTagManager();
    }
  };

  noteMapPatcher = new NoteMapTagsBoxPatcher(noteMapStore, openManagerSafe);
  noteMapReaderSelectorPatcher = new NoteMapReaderTagSelectorPatcher(noteMapStore, openManagerSafe);
  noteMapStore.initSync().catch((e) => Zotero.logError(e));

  unsubscribeLocaleBootstrap = NoteMapI18n.subscribe(() => {
    for (let win of Zotero.getMainWindows()) {
      let tagBtn = win.document && win.document.getElementById(TOOLBAR_TAG_BTN_ID);
      if (tagBtn) {
        tagBtn.setAttribute("tooltiptext", tr("toolbarTooltip"));
        tagBtn.setAttribute("aria-label", tr("toolbarLabel"));
      }
      let canvasBtn = win.document && win.document.getElementById(TOOLBAR_CANVAS_BTN_ID);
      if (canvasBtn) {
        canvasBtn.setAttribute("tooltiptext", tr("canvasToolbarTooltip"));
        canvasBtn.setAttribute("aria-label", tr("canvasToolbarLabel"));
      }
      if (openTabID && win.Zotero_Tabs) {
        try {
          win.Zotero_Tabs.rename(openTabID, tr("pluginTitle"));
        } catch (_e) {}
      }
      if (openCanvasTabID && win.Zotero_Tabs) {
        try {
          win.Zotero_Tabs.rename(openCanvasTabID, tr("canvasTitle"));
        } catch (_e) {}
      }
    }
  });

  registerMenus(id);
  registerReaderToolbarButton(id);
  if (noteMapReaderSelectorPatcher) {
    noteMapReaderSelectorPatcher.attachExistingReaders();
  }
  watchAuxiliaryWindows();

  for (let win of Zotero.getMainWindows()) {
    if (win.ZoteroPane) {
      onMainWindowLoad({ window: win });
    }
  }
}

function onMainWindowLoad({ window }) {
  try {
    if (window.MozXULElement && typeof window.MozXULElement.insertFTLIfNeeded === "function") {
      window.MozXULElement.insertFTLIfNeeded("zotero-notemap.ftl");
    }
    addToolbarButtons(window);
    if (noteMapPatcher) {
      noteMapPatcher.patchWindow(window);
    }
  } catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowUnload({ window }) {
  try {
    removeToolbarButtons(window);
    if (noteMapPatcher) {
      noteMapPatcher.unpatchWindow(window);
    }
  } catch (e) {
    Zotero.logError(e);
  }
}

function shutdown() {
  log("Shutting down");
  try {
    if (openTabInstance) {
      try {
        openTabInstance.destroy();
      } catch (_e) {}
      openTabInstance = null;
    }
    if (openCanvasTabInstance) {
      try {
        openCanvasTabInstance.destroy();
      } catch (_e) {}
      openCanvasTabInstance = null;
    }

    let win = getMainWindow();
    if (win && win.Zotero_Tabs) {
      if (openTabID) {
        try {
          win.Zotero_Tabs.close(openTabID);
        } catch (_e) {}
      }
      if (openCanvasTabID) {
        try {
          win.Zotero_Tabs.close(openCanvasTabID);
        } catch (_e) {}
      }
    }
    openTabID = null;
    openCanvasTabID = null;

    for (let menuID of registeredMenuIDs) {
      try {
        Zotero.MenuManager.unregisterMenu(menuID);
      } catch (_e) {}
    }
    registeredMenuIDs = [];

    if (readerToolbarHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("renderToolbar", readerToolbarHandler);
      } catch (_e) {}
    }
    readerToolbarHandler = null;
    if (readerSidebarHeaderHandler && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === "function") {
      try {
        Zotero.Reader.unregisterEventListener("renderSidebarAnnotationHeader", readerSidebarHeaderHandler);
      } catch (_e) {}
    }
    readerSidebarHeaderHandler = null;
    if (readerTabNotifierID && Zotero.Notifier) {
      try {
        Zotero.Notifier.unregisterObserver(readerTabNotifierID);
      } catch (_e) {}
      readerTabNotifierID = null;
    }
    removeReaderToolbarButtons();

    if (Zotero.__noteMapOpenTagManager === openTagManagerTab) {
      delete Zotero.__noteMapOpenTagManager;
    }
    if (Zotero.__noteMapOpenCanvasMap === openCanvasMapTab) {
      delete Zotero.__noteMapOpenCanvasMap;
    }

    if (windowListener) {
      Services.wm.removeListener(windowListener);
      windowListener = null;
    }

    for (let w of Zotero.getMainWindows()) {
      removeToolbarButtons(w);
    }

    if (unsubscribeLocaleBootstrap) {
      unsubscribeLocaleBootstrap();
      unsubscribeLocaleBootstrap = null;
    }
    if (noteMapReaderSelectorPatcher) {
      noteMapReaderSelectorPatcher.destroy();
      noteMapReaderSelectorPatcher = null;
    }
    if (noteMapPatcher) {
      noteMapPatcher.destroy();
      noteMapPatcher = null;
    }
    if (noteMapStore) {
      noteMapStore.destroy();
      noteMapStore = null;
    }

    if (chromeHandle) {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  } catch (e) {
    Zotero.logError(e);
  }
}
