/* global Zotero, ChromeUtils, NoteMapI18n */
"use strict";

var NoteMapReaderTagSelectorPatcher = (function () {
  const STYLE_ID = "zotero-notemap-reader-selector-style";
  const WRAP_CLASS = "nm-rs-wrap";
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

  function getChromeMutationObserver() {
    let mw = Zotero.getMainWindow && Zotero.getMainWindow();
    if (mw && typeof mw.MutationObserver === "function") {
      return mw.MutationObserver;
    }
    return null;
  }

  function tr(key, vars) {
    return typeof NoteMapI18n !== "undefined" ? NoteMapI18n.t(key, vars) : key;
  }

  const CSS_TEXT = `
    #annotationsView #selector[data-nm-enhanced="true"] {
      max-height: 250px !important;
      padding: 6px 8px 8px 8px !important;
      overflow-y: auto !important;
    }
    #annotationsView #selector[data-nm-enhanced="true"] > .tags {
      display: none !important;
    }
    .${WRAP_CLASS} {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 4px;
      font-size: 11.5px;
      color: var(--fill-primary, #1f2937);
      user-select: none;
    }
    .${WRAP_CLASS}:first-child {
      margin-top: 0;
    }
    .nm-rs-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-height: 22px;
    }
    .nm-rs-head-toggle {
      appearance: none;
      border: none;
      background: transparent;
      color: var(--fill-primary, #1f2937);
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 4px;
      margin-left: -4px;
      border-radius: 5px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      min-width: 0;
    }
    .nm-rs-head-toggle:hover {
      background: var(--fill-quinary, rgba(128, 128, 128, 0.12));
    }
    .nm-rs-caret {
      font-size: 10px;
      color: var(--fill-secondary, #6b7280);
      width: 10px;
      text-align: center;
      flex-shrink: 0;
    }
    .nm-rs-count {
      font-size: 10.5px;
      font-weight: 500;
      padding: 0 5px;
      border-radius: 999px;
      background: var(--fill-quinary, rgba(128, 128, 128, 0.14));
      color: var(--fill-secondary, #6b7280);
      line-height: 1.5;
    }
    .nm-rs-count.has-active {
      background: rgba(37, 99, 235, 0.14);
      color: var(--accent-blue, #2563eb);
      font-weight: 600;
    }
    .nm-rs-head-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .nm-rs-action-btn {
      appearance: none;
      border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.25));
      background: transparent;
      color: var(--fill-secondary, #6b7280);
      font-size: 10.5px;
      font-weight: 500;
      padding: 1px 6px;
      border-radius: 5px;
      cursor: pointer;
      line-height: 1.45;
    }
    .nm-rs-action-btn:hover {
      border-color: var(--accent-blue, #2563eb);
      color: var(--accent-blue, #2563eb);
      background: rgba(37, 99, 235, 0.08);
    }
    .nm-rs-action-btn.is-clear {
      border-color: rgba(220, 38, 38, 0.35);
      color: #dc2626;
    }
    .nm-rs-action-btn.is-clear:hover {
      background: rgba(220, 38, 38, 0.1);
      border-color: #dc2626;
      color: #b91c1c;
    }
    .nm-rs-groups {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .nm-rs-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .nm-rs-group-head {
      appearance: none;
      border: none;
      background: transparent;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 2px 4px;
      margin-left: -4px;
      border-radius: 5px;
      cursor: pointer;
      text-align: left;
      color: var(--fill-secondary, #6b7280);
      font-size: 11px;
      font-weight: 600;
    }
    .nm-rs-group-head:hover {
      background: var(--fill-quinary, rgba(128, 128, 128, 0.1));
      color: var(--fill-primary, #1f2937);
    }
    .nm-rs-group-left {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      flex: 1;
    }
    .nm-rs-group-bar {
      width: 3px;
      height: 10px;
      border-radius: 2px;
      flex-shrink: 0;
    }
    .nm-rs-group-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nm-rs-group-right {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      font-size: 10px;
      font-weight: 500;
    }
    .nm-rs-group-active {
      padding: 0 4px;
      border-radius: 999px;
      background: rgba(37, 99, 235, 0.14);
      color: var(--accent-blue, #2563eb);
      font-weight: 600;
    }
    .nm-rs-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      padding-left: 2px;
    }
    .nm-rs-pill {
      appearance: none;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 100%;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.28));
      background: var(--material-control, rgba(128, 128, 128, 0.06));
      color: var(--fill-primary, #1f2937);
      font-size: 11px;
      line-height: 1.4;
      cursor: pointer;
      transition: background 110ms ease, border-color 110ms ease, opacity 110ms ease;
    }
    .nm-rs-pill:hover {
      border-color: var(--accent-blue, #2563eb);
      background: rgba(37, 99, 235, 0.08);
    }
    .nm-rs-pill.is-unmanaged {
      border-style: dashed;
    }
    .nm-rs-pill.is-inactive {
      opacity: 0.42;
    }
    .nm-rs-pill.is-inactive:hover {
      opacity: 0.78;
    }
    .nm-rs-pill.is-selected {
      opacity: 1 !important;
      background: var(--accent-blue, #2563eb);
      border-color: var(--accent-blue, #2563eb);
      color: #ffffff;
      font-weight: 500;
    }
    .nm-rs-pill.is-selected:hover {
      opacity: 0.9 !important;
    }
    .nm-rs-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .nm-rs-pill.is-selected .nm-rs-dot {
      box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.85);
    }
    .nm-rs-pill-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 195px;
    }
    .nm-rs-pill-check {
      font-size: 10px;
      font-weight: 700;
      margin-left: 1px;
      flex-shrink: 0;
    }
    @media (prefers-color-scheme: dark) {
      .nm-rs-pill {
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(255, 255, 255, 0.14);
      }
      .nm-rs-action-btn.is-clear {
        color: #f87171;
        border-color: rgba(248, 113, 113, 0.4);
      }
    }
  `;

  function createEl(doc, tag, className, text) {
    let el = doc.createElementNS(HTML_NS, tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function extractNativeTagName(btn) {
    let parts = [];
    for (let node of btn.childNodes) {
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || "");
      }
    }
    let joined = parts.join("").trim();
    return joined || String(btn.textContent || "").trim();
  }

  class ReaderTagSelectorPatcher {
    constructor(store, openManagerCallback) {
      this._store = store;
      this._openManager = openManagerCallback;
      this._docs = new Map(); // doc -> state
      this._storeRev = 0;

      this._unsubStore = this._store.subscribe(() => {
        this._storeRev++;
        this.refreshAll(true);
      });
      this._unsubLocale =
        typeof NoteMapI18n !== "undefined"
          ? NoteMapI18n.subscribe(() => {
              this._storeRev++;
              this.refreshAll(true);
            })
          : null;
    }

    attachExistingReaders() {
      try {
        let readers = (Zotero.Reader && Zotero.Reader._readers) || [];
        for (let r of readers) {
          let doc = r && r._iframeWindow && r._iframeWindow.document;
          if (doc) this.attachDocument(doc);
        }
      } catch (e) {
        Zotero.logError(e);
      }
    }

    attachDocument(doc) {
      if (!doc || !doc.defaultView) return;
      if (this._docs.has(doc)) {
        this._syncDoc(this._docs.get(doc), false);
        return;
      }

      try {
        this._injectStyles(doc);
      } catch (e) {
        Zotero.logError(e);
      }

      let state = {
        doc,
        observer: null,
        syncTimer: null,
        panelCollapsed: false,
        collapsedGroups: new Set(),
        lastSig: ""
      };
      this._docs.set(doc, state);

      const scheduleSync = (delayMs = 40) => {
        let timer = getTimer();
        if (state.syncTimer !== null) {
          timer.clearTimeout(state.syncTimer);
        }
        state.syncTimer = timer.setTimeout(() => {
          state.syncTimer = null;
          try {
            let win = doc.defaultView;
            if (!win || win.closed) {
              this.detachDocument(doc);
              return;
            }
            this._syncDoc(state, false);
          } catch (e) {
            Zotero.logError(e);
          }
        }, delayMs);
      };

      try {
        let target = doc.getElementById("reader-ui") || doc.body || doc.documentElement;
        let ChromeMO = getChromeMutationObserver();
        if (target && ChromeMO) {
          state.observer = new ChromeMO((mutations) => {
            for (let m of mutations) {
              let t = m.target;
              if (t && typeof t.closest === "function" && t.closest("." + WRAP_CLASS)) {
                continue;
              }
              scheduleSync(35);
              return;
            }
          });
          state.observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "aria-checked"]
          });
        }
      } catch (e) {
        Zotero.logError(e);
      }

      try {
        doc.defaultView.addEventListener(
          "unload",
          () => {
            this.detachDocument(doc);
          },
          { once: true }
        );
      } catch (_e) {}

      try {
        this._syncDoc(state, true);
      } catch (e) {
        Zotero.logError(e);
      }
      scheduleSync(350);
    }

    detachDocument(doc) {
      let state = this._docs.get(doc);
      if (!state) return;
      this._docs.delete(doc);

      try {
        if (state.observer) {
          state.observer.disconnect();
          state.observer = null;
        }
        if (state.syncTimer !== null) {
          getTimer().clearTimeout(state.syncTimer);
          state.syncTimer = null;
        }
        let styleEl = doc.getElementById(STYLE_ID);
        if (styleEl) styleEl.remove();

        for (let sel of doc.querySelectorAll('#annotationsView #selector[data-nm-enhanced="true"]')) {
          sel.removeAttribute("data-nm-enhanced");
        }
        for (let wrap of doc.querySelectorAll("." + WRAP_CLASS)) {
          wrap.remove();
        }
      } catch (_e) {}
    }

    refreshAll(force = false) {
      for (let [doc, state] of [...this._docs.entries()]) {
        if (!doc.defaultView || doc.defaultView.closed) {
          this.detachDocument(doc);
          continue;
        }
        this._syncDoc(state, force);
      }
    }

    destroy() {
      if (this._unsubStore) {
        this._unsubStore();
        this._unsubStore = null;
      }
      if (this._unsubLocale) {
        this._unsubLocale();
        this._unsubLocale = null;
      }
      for (let doc of [...this._docs.keys()]) {
        this.detachDocument(doc);
      }
    }

    _injectStyles(doc) {
      if (doc.getElementById(STYLE_ID)) return;
      let style = doc.createElementNS(HTML_NS, "style");
      style.id = STYLE_ID;
      style.textContent = CSS_TEXT;
      (doc.head || doc.documentElement).appendChild(style);
    }

    _syncDoc(state, force) {
      let doc = state.doc;
      let selector = doc.querySelector("#annotationsView #selector") || doc.querySelector("#annotationsView .selector");
      if (!selector) {
        state.lastSig = "";
        return;
      }

      let nativeTagsEl = selector.querySelector(":scope > .tags");
      let existingWrap = selector.querySelector(":scope > ." + WRAP_CLASS);

      if (!nativeTagsEl) {
        selector.removeAttribute("data-nm-enhanced");
        if (existingWrap) existingWrap.remove();
        state.lastSig = "";
        return;
      }

      let nativeBtns = [...nativeTagsEl.querySelectorAll("button.tag")];
      if (nativeBtns.length === 0) {
        selector.removeAttribute("data-nm-enhanced");
        if (existingWrap) existingWrap.remove();
        state.lastSig = "";
        return;
      }

      // Build map of tags currently present in this PDF reader
      let nativeMap = new Map();
      let sigParts = [
        String(this._storeRev),
        state.panelCollapsed ? "1" : "0",
        [...state.collapsedGroups].sort().join(",")
      ];

      for (let btn of nativeBtns) {
        let name = extractNativeTagName(btn);
        if (!name) continue;
        let selected = btn.classList.contains("selected") || btn.getAttribute("aria-checked") === "true";
        let inactive = btn.classList.contains("inactive");
        nativeMap.set(name, { name, btn, selected, inactive });
        sigParts.push(`${name}:${selected ? 1 : 0}${inactive ? 1 : 0}`);
      }

      let sig = sigParts.join("|");
      if (!force && existingWrap && sig === state.lastSig) {
        return;
      }
      state.lastSig = sig;

      selector.setAttribute("data-nm-enhanced", "true");

      let wrap = existingWrap;
      if (!wrap) {
        wrap = createEl(doc, "div", WRAP_CLASS);
        selector.appendChild(wrap);
      }

      this._renderWrap(doc, wrap, nativeMap, state);
    }

    _renderWrap(doc, wrap, nativeMap, state) {
      let store = this._store;
      let totalCount = nativeMap.size;
      let selectedItems = [...nativeMap.values()].filter((x) => x.selected);
      let selectedCount = selectedItems.length;

      let frag = doc.createDocumentFragment();

      // 1. Header bar
      let head = createEl(doc, "div", "nm-rs-head");
      let toggleBtn = createEl(doc, "button", "nm-rs-head-toggle");
      toggleBtn.type = "button";
      toggleBtn.title = state.panelCollapsed ? tr("readerFilterExpandTip") : tr("readerFilterCollapseTip");

      toggleBtn.appendChild(createEl(doc, "span", "nm-rs-caret", state.panelCollapsed ? "▸" : "▾"));
      toggleBtn.appendChild(createEl(doc, "span", "", tr("readerFilterTitle")));

      let countText =
        selectedCount > 0
          ? tr("readerFilterSelectedCount", { selected: selectedCount, total: totalCount })
          : String(totalCount);
      let countBadge = createEl(doc, "span", "nm-rs-count" + (selectedCount > 0 ? " has-active" : ""), countText);
      toggleBtn.appendChild(countBadge);

      toggleBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        state.panelCollapsed = !state.panelCollapsed;
        this._syncDoc(state, true);
      });
      head.appendChild(toggleBtn);

      let actions = createEl(doc, "div", "nm-rs-head-actions");
      if (selectedCount > 0) {
        let clearBtn = createEl(doc, "button", "nm-rs-action-btn is-clear", tr("readerFilterClear"));
        clearBtn.type = "button";
        clearBtn.title = tr("readerFilterClearTip");
        clearBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          let timer = getTimer();
          let stepClear = (remaining) => {
            if (remaining <= 0 || !doc.defaultView || doc.defaultView.closed) return;
            let sel = doc.querySelector("#annotationsView #selector > .tags button.tag.selected");
            if (!sel) return;
            try {
              sel.click();
            } catch (_e) {
              return;
            }
            timer.setTimeout(() => stepClear(remaining - 1), 30);
          };
          stepClear(selectedItems.length + 2);
        });
        actions.appendChild(clearBtn);
      }

      let manageBtn = createEl(doc, "button", "nm-rs-action-btn", "⚙");
      manageBtn.type = "button";
      manageBtn.title = tr("toolbarTooltip");
      manageBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (typeof this._openManager === "function") {
          this._openManager();
        }
      });
      actions.appendChild(manageBtn);

      head.appendChild(actions);
      frag.appendChild(head);

      const createPill = (item, managed) => {
        let color = store.getTagColor(item.name);
        let rec = store.getTagRecord(item.name);
        let cls = "nm-rs-pill";
        if (!managed) cls += " is-unmanaged";
        if (item.selected) cls += " is-selected";
        else if (item.inactive) cls += " is-inactive";

        let pill = createEl(doc, "button", cls);
        pill.type = "button";
        pill.setAttribute("role", "checkbox");
        pill.setAttribute("aria-checked", item.selected ? "true" : "false");
        pill.title = rec && rec.description ? `${item.name} — ${rec.description}` : item.name;

        let dot = createEl(doc, "span", "nm-rs-dot");
        dot.style.background = color;
        pill.appendChild(dot);

        pill.appendChild(createEl(doc, "span", "nm-rs-pill-text", item.name));
        if (item.selected) {
          pill.appendChild(createEl(doc, "span", "nm-rs-pill-check", "✓"));
        }

        pill.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          try {
            item.btn.click();
          } catch (e) {
            Zotero.logError(e);
          }
        });
        return pill;
      };

      // 2. When collapsed, still display currently active filter pills so user can clear them inline
      if (state.panelCollapsed) {
        if (selectedItems.length > 0) {
          let activeRow = createEl(doc, "div", "nm-rs-pills");
          for (let item of selectedItems) {
            activeRow.appendChild(createPill(item, store.isTagManaged(item.name)));
          }
          frag.appendChild(activeRow);
        }
        wrap.replaceChildren(frag);
        return;
      }

      // 3. Expanded view: group tags by NoteMap taxonomy, preserving group order & color
      let grouped = store.getGroupedTags();
      let placed = new Set();
      let displayGroups = [];

      for (let grp of grouped) {
        let itemsInGroup = [];
        for (let tagRec of grp.tags) {
          let hit = nativeMap.get(tagRec.name);
          if (hit) {
            itemsInGroup.push({ item: hit, managed: true });
            placed.add(tagRec.name);
          }
        }
        if (itemsInGroup.length > 0) {
          displayGroups.push({
            id: grp.id,
            name: grp.name,
            color: grp.color || "#6b7280",
            entries: itemsInGroup
          });
        }
      }

      // Collect any tags in this PDF that are not in the managed taxonomy
      let unmanagedEntries = [];
      for (let [name, item] of nativeMap.entries()) {
        if (!placed.has(name)) {
          unmanagedEntries.push({ item, managed: false });
        }
      }
      if (unmanagedEntries.length > 0) {
        unmanagedEntries.sort((a, b) => a.item.name.localeCompare(b.item.name));
        displayGroups.push({
          id: "__unmanaged__",
          name: tr("readerFilterOtherGroup"),
          color: "#d97706",
          entries: unmanagedEntries
        });
      }

      let groupsEl = createEl(doc, "div", "nm-rs-groups");
      for (let grp of displayGroups) {
        let grpEl = createEl(doc, "div", "nm-rs-group");
        let isCollapsed = state.collapsedGroups.has(grp.id);
        let activeInGrp = grp.entries.filter((e) => e.item.selected).length;

        let grpHead = createEl(doc, "button", "nm-rs-group-head");
        grpHead.type = "button";
        grpHead.setAttribute("aria-expanded", isCollapsed ? "false" : "true");

        let gLeft = createEl(doc, "span", "nm-rs-group-left");
        let bar = createEl(doc, "span", "nm-rs-group-bar");
        bar.style.background = grp.color;
        gLeft.appendChild(bar);
        gLeft.appendChild(createEl(doc, "span", "nm-rs-group-name", grp.name));

        let gRight = createEl(doc, "span", "nm-rs-group-right");
        if (activeInGrp > 0) {
          gRight.appendChild(createEl(doc, "span", "nm-rs-group-active", `${activeInGrp}`));
        }
        gRight.appendChild(createEl(doc, "span", "", `${grp.entries.length}`));
        gRight.appendChild(createEl(doc, "span", "nm-rs-caret", isCollapsed ? "▸" : "▾"));

        grpHead.appendChild(gLeft);
        grpHead.appendChild(gRight);

        grpHead.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          if (state.collapsedGroups.has(grp.id)) {
            state.collapsedGroups.delete(grp.id);
          } else {
            state.collapsedGroups.add(grp.id);
          }
          this._syncDoc(state, true);
        });
        grpEl.appendChild(grpHead);

        if (!isCollapsed) {
          let pillsRow = createEl(doc, "div", "nm-rs-pills");
          for (let entry of grp.entries) {
            pillsRow.appendChild(createPill(entry.item, entry.managed));
          }
          grpEl.appendChild(pillsRow);
        }
        groupsEl.appendChild(grpEl);
      }

      frag.appendChild(groupsEl);
      wrap.replaceChildren(frag);
    }
  }

  return ReaderTagSelectorPatcher;
})();
