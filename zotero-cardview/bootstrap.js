/* global Zotero, Services, Components, ZoteroCardViewI18n, ZoteroCardViewController */
"use strict";

var chromeHandle = null;
var pluginRootURI = "";
var pluginIDGlobal = "cardview@zotero.local";
var pluginVersionGlobal = "0.1.0";
var cachedCssText = "";
var registeredMenuIDs = [];
var windowControllers = new WeakMap();

const TOOLBAR_BTN_ID = "zotero-cardview-toggle-btn";

function tr(key, vars) {
  return typeof ZoteroCardViewI18n !== "undefined" ? ZoteroCardViewI18n.t(key, vars) : key;
}

function log(msg) {
  Zotero.debug("[CardView] " + msg);
}

function updateToolbarButtonState(win, isCardMode) {
  if (!win || !win.document) return;
  let btn = win.document.getElementById(TOOLBAR_BTN_ID);
  if (!btn) return;
  let iconName = isCardMode ? "view-list.svg" : "view-cards.svg";
  let tip = isCardMode ? tr("toggleToList") : tr("toggleToCard");
  btn.style.listStyleImage = `url("${pluginRootURI}content/icons/${iconName}")`;
  btn.setAttribute("tooltiptext", tip);
  btn.setAttribute("aria-label", tip);
  btn.toggleAttribute("checked", Boolean(isCardMode));
}

function addToolbarButton(win, controller) {
  if (!win || !win.document) return;
  let toolbar = win.document.getElementById("zotero-items-toolbar");
  if (!toolbar) return;

  let existing = win.document.getElementById(TOOLBAR_BTN_ID);
  if (existing) existing.remove();

  let btn = win.document.createXULElement("toolbarbutton");
  btn.id = TOOLBAR_BTN_ID;
  btn.className = "zotero-tb-button";
  btn.setAttribute("tabindex", "-1");
  btn.addEventListener("command", () => {
    let ctrl = windowControllers.get(win);
    if (ctrl) ctrl.toggle();
  });

  let searchBox = win.document.getElementById("zotero-tb-search");
  if (searchBox && searchBox.parentNode === toolbar) {
    toolbar.insertBefore(btn, searchBox);
  } else {
    toolbar.appendChild(btn);
  }

  updateToolbarButtonState(win, controller ? controller.isEnabled() : false);
}

function removeToolbarButton(win) {
  if (!win || !win.document) return;
  let btn = win.document.getElementById(TOOLBAR_BTN_ID);
  if (btn) btn.remove();
}

function registerMenus(pluginID) {
  if (!Zotero.MenuManager || typeof Zotero.MenuManager.registerMenu !== "function") return;
  let viewReg = Zotero.MenuManager.registerMenu({
    menuID: "cardview-view-menu",
    pluginID,
    target: "main/menubar/view",
    menus: [
      {
        menuType: "menuitem",
        l10nID: "cardview-menu-toggle",
        icon: `${pluginRootURI}content/icons/view-cards.svg`,
        onCommand: () => {
          let win = Zotero.getMainWindow();
          let ctrl = win && windowControllers.get(win);
          if (ctrl) ctrl.toggle();
        }
      }
    ]
  });
  if (viewReg) registeredMenuIDs.push(viewReg);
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
    ["content", "zotero-cardview", "content/"]
  ]);

  try {
    Services.obs.notifyObservers(null, "chrome-flush-caches");
  } catch (_e) {}

  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/i18n.js", { ignoreCache: true });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/card-view.js", { ignoreCache: true });

  try {
    cachedCssText = await Zotero.File.getResourceAsync(rootURI + "content/card-view.css");
  } catch (e) {
    Zotero.logError(e);
    cachedCssText = "";
  }

  registerMenus(id);

  for (let win of Zotero.getMainWindows()) {
    if (win.ZoteroPane) {
      onMainWindowLoad({ window: win });
    }
  }
}

function onMainWindowLoad({ window }) {
  try {
    if (window.MozXULElement && typeof window.MozXULElement.insertFTLIfNeeded === "function") {
      window.MozXULElement.insertFTLIfNeeded("zotero-cardview.ftl");
    }
    if (windowControllers.has(window)) return;
    let ctrl = ZoteroCardViewController.attach(window, cachedCssText, pluginRootURI, (isCardMode) => {
      updateToolbarButtonState(window, isCardMode);
    });
    if (ctrl) {
      windowControllers.set(window, ctrl);
      addToolbarButton(window, ctrl);
    }
  } catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowUnload({ window }) {
  try {
    removeToolbarButton(window);
    let ctrl = windowControllers.get(window);
    if (ctrl) {
      ctrl.destroy();
      windowControllers.delete(window);
    }
  } catch (e) {
    Zotero.logError(e);
  }
}

function shutdown() {
  log("Shutting down");
  try {
    for (let menuID of registeredMenuIDs) {
      try {
        Zotero.MenuManager.unregisterMenu(menuID);
      } catch (_e) {}
    }
    registeredMenuIDs = [];

    for (let win of Zotero.getMainWindows()) {
      onMainWindowUnload({ window: win });
    }

    if (chromeHandle) {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  } catch (e) {
    Zotero.logError(e);
  }
}
