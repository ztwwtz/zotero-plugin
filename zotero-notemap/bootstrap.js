/* global Zotero, Services, ChromeUtils, Components */
"use strict";

var chromeHandle;
var noteMapStore;
var noteMapPatcher;
var registeredMenuIDs = [];
var readerToolbarHandler = null;
var unsubscribeLocaleBootstrap = null;
var openTabID = null;
var openTabInstance = null;
var windowListener = null;
var pluginRootURI = "";
var pluginIDGlobal = "notemap@zotero.local";
var pluginVersionGlobal = "0.1.9";

function tr(key, vars) {
  return typeof NoteMapI18n !== "undefined" ? NoteMapI18n.t(key, vars) : key;
}

const TOOLBAR_BTN_ID = "zotero-notemap-toolbar-tag-manager";
const TAB_TYPE = "notemap-tag-manager";

function log(msg) {
  Zotero.debug("[NoteMap] " + msg);
}

function getMainWindow() {
  return Zotero.getMainWindow();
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

  // Reuse existing tab if already open
  if (openTabID) {
    let existing = win.document.getElementById(openTabID);
    if (existing) {
      win.Zotero_Tabs.select(openTabID);
      return;
    }
    openTabID = null;
  }

  let { id, container } = win.Zotero_Tabs.add({
    type: TAB_TYPE,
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
      }
    };

    openTabInstance = NoteMapTagManagerView.mount(container, host, cssText, htmlText);
  } catch (e) {
    Zotero.logError(e);
    let errDiv = win.document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    errDiv.style.cssText = "padding:24px;font-family:sans-serif;color:#b91c1c;background:#fef2f2;height:100%;width:100%;box-sizing:border-box;";
    errDiv.textContent = tr("mountErrorPrefix") + (e && e.message ? e.message : String(e)) + (e && e.stack ? "\n\n" + e.stack : "");
    errDiv.style.whiteSpace = "pre-wrap";
    container.replaceChildren(errDiv);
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

function addToolbarButton(win) {
  if (!win || !win.document) return;
  if (win.document.getElementById(TOOLBAR_BTN_ID)) return;

  let toolbar = win.document.getElementById("zotero-items-toolbar");
  if (!toolbar) return;

  let btn = win.document.createXULElement("toolbarbutton");
  btn.id = TOOLBAR_BTN_ID;
  btn.className = "zotero-tb-button";
  btn.setAttribute("tabindex", "-1");
  btn.setAttribute("tooltiptext", tr("toolbarTooltip"));
  btn.setAttribute("label", tr("toolbarLabel"));
  btn.style.listStyleImage = `url("${pluginRootURI}content/icons/notemap-tag.svg")`;
  btn.addEventListener("command", () => {
    if (typeof Zotero.__noteMapOpenTagManager === "function") {
      Zotero.__noteMapOpenTagManager();
    }
  });

  // Insert right before the quick search textbox if present, otherwise append
  let searchBox = win.document.getElementById("zotero-tb-search");
  if (searchBox && searchBox.parentNode === toolbar) {
    toolbar.insertBefore(btn, searchBox);
  } else {
    toolbar.appendChild(btn);
  }
}

function removeToolbarButton(win) {
  if (!win || !win.document) return;
  let btn = win.document.getElementById(TOOLBAR_BTN_ID);
  if (btn) btn.remove();
}

function registerMenus(pluginID) {
  if (!Zotero.MenuManager || typeof Zotero.MenuManager.registerMenu !== "function") {
    return;
  }
  let targets = [
    { id: "notemap-tools-tag-manager", target: "main/menubar/tools" },
    { id: "notemap-collection-tag-manager", target: "main/library/collection" }
  ];
  for (let t of targets) {
    let regID = Zotero.MenuManager.registerMenu({
      menuID: t.id,
      pluginID,
      target: t.target,
      menus: [
        {
          menuType: "menuitem",
          l10nID: "notemap-menu-open-tag-manager",
          icon: `${pluginRootURI}content/icons/notemap-tag.svg`,
          onCommand: () => {
            openTagManagerTab();
          }
        }
      ]
    });
    if (regID) {
      registeredMenuIDs.push(regID);
    }
  }
}

function registerReaderToolbarButton(pluginID) {
  if (!Zotero.Reader || typeof Zotero.Reader.registerEventListener !== "function") {
    return;
  }
  readerToolbarHandler = (event) => {
    let { doc, append } = event;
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
    path.setAttribute("d", "M2.25 3.75A1.5 1.5 0 0 1 3.75 2.25h4.19a1.5 1.5 0 0 1 1.06.44l4.56 4.56a1.5 1.5 0 0 1 0 2.12l-4.19 4.19a1.5 1.5 0 0 1-2.12 0L2.69 9a1.5 1.5 0 0 1-.44-1.06V3.75Z");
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
          if (unsubscribeLocaleBootstrap) {
      unsubscribeLocaleBootstrap();
      unsubscribeLocaleBootstrap = null;
    }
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

  // Also patch any already-open reader/note windows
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

  // Load core modules into bootstrap scope without stale startup/JAR cache
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/i18n.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/store.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/tagsBoxPatcher.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/tag-manager.js", { ignoreCache: true });

  noteMapStore = new NoteMapStore();
  Zotero.__noteMapOpenTagManager = openTagManagerTab;
  noteMapPatcher = new NoteMapTagsBoxPatcher(noteMapStore, () => {
    if (typeof Zotero.__noteMapOpenTagManager === "function") {
      Zotero.__noteMapOpenTagManager();
    }
  });
  noteMapStore.initSync().catch((e) => Zotero.logError(e));

  unsubscribeLocaleBootstrap = NoteMapI18n.subscribe(() => {
    for (let win of Zotero.getMainWindows()) {
      let btn = win.document && win.document.getElementById(TOOLBAR_BTN_ID);
      if (btn) {
        btn.setAttribute("tooltiptext", tr("toolbarTooltip"));
        btn.setAttribute("label", tr("toolbarLabel"));
      }
      if (openTabID && win.Zotero_Tabs) {
        try {
          win.Zotero_Tabs.rename(openTabID, tr("pluginTitle"));
        } catch (_e) {}
      }
    }
  });

  registerMenus(id);
  registerReaderToolbarButton(id);
  watchAuxiliaryWindows();

  // Attach to any already-loaded main windows (e.g. when installed/enabled without restart)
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
    addToolbarButton(window);
    if (unsubscribeLocaleBootstrap) {
      unsubscribeLocaleBootstrap();
      unsubscribeLocaleBootstrap = null;
    }
    if (noteMapPatcher) {
      noteMapPatcher.patchWindow(window);
    }
  } catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowUnload({ window }) {
  try {
    removeToolbarButton(window);
    if (unsubscribeLocaleBootstrap) {
      unsubscribeLocaleBootstrap();
      unsubscribeLocaleBootstrap = null;
    }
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
    if (openTabID) {
      let win = getMainWindow();
      if (win && win.Zotero_Tabs) {
        try {
          win.Zotero_Tabs.close(openTabID);
        } catch (_e) {}
      }
      openTabID = null;
    }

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
    removeReaderToolbarButtons();

    if (Zotero.__noteMapOpenTagManager === openTagManagerTab) {
      delete Zotero.__noteMapOpenTagManager;
    }

    if (windowListener) {
      Services.wm.removeListener(windowListener);
      windowListener = null;
    }

    for (let win of Zotero.getMainWindows()) {
      removeToolbarButton(win);
    }

    if (unsubscribeLocaleBootstrap) {
      unsubscribeLocaleBootstrap();
      unsubscribeLocaleBootstrap = null;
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
