/* global Zotero, Services, NoteMapI18n */
"use strict";

var NoteMapTagsBoxPatcher = (function () {
  const STYLE_ID = "zotero-notemap-tagsbox-style";
  const HTML_NS = "http://www.w3.org/1999/xhtml";

  function tr(key, vars) {
    return typeof NoteMapI18n !== "undefined" ? NoteMapI18n.t(key, vars) : key;
  }

  const CSS_TEXT = `
    tags-box[data-notemap-controlled="true"] .tags-box-list {
      display: block !important;
      padding: 4px 0 2px 0;
    }
    .tags-popup tags-box[data-notemap-controlled="true"] {
      min-width: 268px;
      max-width: 340px;
    }
    .nm-tb-wrap {
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 12px;
      color: var(--fill-primary, #1f2937);
    }
    .nm-tb-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .nm-tb-empty-hint {
      font-size: 11.5px;
      color: var(--fill-secondary, #6b7280);
      padding: 2px 0;
    }
    .nm-tb-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      padding: 2px 7px 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.28));
      background: var(--material-control, rgba(128, 128, 128, 0.08));
      color: var(--fill-primary, inherit);
      line-height: 1.45;
    }
    .nm-tb-pill.is-unmanaged {
      border-style: dashed;
      border-color: #d97706;
      background: rgba(217, 119, 6, 0.08);
    }
    .nm-tb-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .nm-tb-pill-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 185px;
    }
    .nm-tb-unmanaged-badge {
      font-size: 10px;
      padding: 0 4px;
      border-radius: 4px;
      background: rgba(217, 119, 6, 0.16);
      color: #b45309;
      flex-shrink: 0;
    }
    .nm-tb-pill-del {
      appearance: none;
      border: none;
      background: transparent;
      color: var(--fill-secondary, #6b7280);
      cursor: pointer;
      padding: 0 2px;
      margin: 0 -2px 0 0;
      font-size: 13px;
      line-height: 1;
      border-radius: 4px;
    }
    .nm-tb-pill-del:hover {
      color: #dc2626;
      background: rgba(220, 38, 38, 0.1);
    }
    .nm-tb-dropdown-box {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .nm-tb-trigger {
      appearance: none;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 9px;
      border-radius: 6px;
      border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.34));
      background: var(--material-background, transparent);
      color: var(--fill-primary, inherit);
      font-size: 12px;
      cursor: pointer;
      text-align: left;
      transition: border-color 120ms ease, background 120ms ease;
    }
    .nm-tb-trigger:hover,
    .nm-tb-trigger[aria-expanded="true"] {
      border-color: var(--accent-blue, #2563eb);
      background: var(--material-control, rgba(37, 99, 235, 0.05));
    }
    .nm-tb-caret {
      font-size: 10px;
      color: var(--fill-secondary, #6b7280);
      transition: transform 120ms ease;
    }
    .nm-tb-trigger[aria-expanded="true"] .nm-tb-caret {
      transform: rotate(180deg);
    }
    .nm-tb-menu {
      border: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.3));
      border-radius: 8px;
      background: var(--material-background, #ffffff);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.1);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .nm-tb-menu-scroll {
      max-height: 230px;
      overflow-y: auto;
      padding: 4px;
    }
    .nm-tb-group {
      margin-bottom: 3px;
    }
    .nm-tb-group:last-child {
      margin-bottom: 0;
    }
    .nm-tb-group-title {
      appearance: none;
      border: none;
      width: 100%;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--fill-primary, #374151);
      cursor: pointer;
      text-align: left;
      transition: background 120ms ease;
    }
    .nm-tb-group-title:hover {
      background: var(--material-control, rgba(128, 128, 128, 0.1));
    }
    .nm-tb-group-title[aria-expanded="true"] {
      background: var(--material-control, rgba(128, 128, 128, 0.07));
    }
    .nm-tb-group-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .nm-tb-group-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      font-size: 11px;
      font-weight: 500;
      color: var(--fill-secondary, #6b7280);
    }
    .nm-tb-group-sel-badge {
      padding: 0 5px;
      border-radius: 999px;
      background: rgba(37, 99, 235, 0.14);
      color: var(--accent-blue, #2563eb);
      font-weight: 600;
    }
    .nm-tb-group-caret {
      font-size: 10px;
      transition: transform 120ms ease;
      display: inline-block;
    }
    .nm-tb-group-title[aria-expanded="true"] .nm-tb-group-caret {
      transform: rotate(90deg);
    }
    .nm-tb-group-body {
      padding: 2px 0 4px 8px;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .nm-tb-group-bar {
      width: 3px;
      height: 11px;
      border-radius: 2px;
      flex-shrink: 0;
    }
    .nm-tb-opt {
      appearance: none;
      width: 100%;
      border: none;
      background: transparent;
      color: var(--fill-primary, inherit);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      border-radius: 5px;
      font-size: 12px;
      cursor: pointer;
      text-align: left;
    }
    .nm-tb-opt:hover {
      background: var(--material-control, rgba(128, 128, 128, 0.12));
    }
    .nm-tb-opt.is-selected {
      background: rgba(37, 99, 235, 0.11);
      font-weight: 500;
    }
    .nm-tb-opt-left {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .nm-tb-opt-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .nm-tb-check {
      font-size: 12px;
      font-weight: 700;
      color: var(--accent-blue, #2563eb);
      flex-shrink: 0;
      width: 14px;
      text-align: center;
    }
    .nm-tb-empty-box {
      padding: 12px 10px;
      text-align: center;
      color: var(--fill-secondary, #6b7280);
      font-size: 12px;
      line-height: 1.5;
    }
    .nm-tb-menu-footer {
      border-top: 1px solid var(--material-border-quinary, rgba(128, 128, 128, 0.22));
      padding: 4px;
      background: var(--material-control, rgba(128, 128, 128, 0.04));
    }
    .nm-tb-manage-btn {
      appearance: none;
      width: 100%;
      border: none;
      background: transparent;
      color: var(--accent-blue, #2563eb);
      font-size: 11.5px;
      font-weight: 500;
      padding: 5px 8px;
      border-radius: 5px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
    }
    .nm-tb-manage-btn:hover {
      background: rgba(37, 99, 235, 0.1);
    }
    @media (prefers-color-scheme: dark) {
      .nm-tb-menu {
        background: var(--material-background, #1e2024);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
      }
      .nm-tb-unmanaged-badge {
        color: #fbbf24;
      }
    }
  `;

  function createEl(doc, tag, className, text) {
    let el = doc.createElementNS(HTML_NS, tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  class Patcher {
    constructor(store, openManagerCallback) {
      this._store = store;
      this._openManager = openManagerCallback;
      this._patchedWindows = new Set();
      this._unsubscribe = this._store.subscribe(() => {
        this.refreshAllWindows();
      });
      this._unsubscribeLocale =
        typeof NoteMapI18n !== "undefined"
          ? NoteMapI18n.subscribe(() => {
              this.refreshAllWindows();
            })
          : null;
    }

    patchWindow(win) {
      if (!win || this._patchedWindows.has(win)) return;
      let TagsBoxClass = win.customElements && win.customElements.get("tags-box");
      if (!TagsBoxClass || !TagsBoxClass.prototype) return;

      this._injectStyles(win.document);
      this._patchPrototype(win, TagsBoxClass.prototype);
      this._patchedWindows.add(win);

      // Re-render any existing tags-box instances in this window
      this._refreshWindowTagsBoxes(win);
    }

    unpatchWindow(win) {
      if (!win || !this._patchedWindows.has(win)) return;
      try {
        let styleEl = win.document && win.document.getElementById(STYLE_ID);
        if (styleEl) styleEl.remove();

        let TagsBoxClass = win.customElements && win.customElements.get("tags-box");
        let proto = TagsBoxClass && TagsBoxClass.prototype;
        if (proto && proto.__nmOriginals) {
          let orig = proto.__nmOriginals;
          proto.render = orig.render;
          proto._forceRenderAll = orig._forceRenderAll;
          proto.newTag = orig.newTag;
          proto.add = orig.add;
          proto.remove = orig.remove;
          proto.blurOpenField = orig.blurOpenField;
          delete proto.__nmOriginals;
          delete proto._nmRenderControlled;
        }

        // Restore any mounted tags-box elements
        if (win.document) {
          for (let box of win.document.querySelectorAll("tags-box")) {
            box.removeAttribute("data-notemap-controlled");
            delete box._nmDropdownOpen;
            if (box.item && typeof box._forceRenderAll === "function") {
              box._forceRenderAll();
            }
          }
        }
      } catch (e) {
        Zotero.logError(e);
      }
      this._patchedWindows.delete(win);
    }

    destroy() {
      if (this._unsubscribe) {
        this._unsubscribe();
        this._unsubscribe = null;
      }
      if (this._unsubscribeLocale) {
        this._unsubscribeLocale();
        this._unsubscribeLocale = null;
      }
      for (let win of [...this._patchedWindows]) {
        this.unpatchWindow(win);
      }
    }

    refreshAllWindows() {
      for (let win of [...this._patchedWindows]) {
        if (win.closed) {
          this._patchedWindows.delete(win);
          continue;
        }
        this._refreshWindowTagsBoxes(win);
      }
    }

    _refreshWindowTagsBoxes(win) {
      if (!win || !win.document) return;
      for (let box of win.document.querySelectorAll("tags-box")) {
        if (!box.item) continue;
        try {
          box._forceRenderAll();
        } catch (e) {
          Zotero.logError(e);
        }
      }
    }

    _injectStyles(doc) {
      if (!doc || doc.getElementById(STYLE_ID)) return;
      let style = doc.createElementNS(HTML_NS, "style");
      style.id = STYLE_ID;
      style.textContent = CSS_TEXT;
      (doc.head || doc.documentElement).appendChild(style);
    }

    _patchPrototype(win, proto) {
      if (proto.__nmOriginals) return;
      let store = this._store;
      let openManager = this._openManager;

      let orig = {
        render: proto.render,
        _forceRenderAll: proto._forceRenderAll,
        newTag: proto.newTag,
        add: proto.add,
        remove: proto.remove,
        blurOpenField: proto.blurOpenField
      };
      proto.__nmOriginals = orig;

      function isControlledBox(box) {
        return !!(box && box.item && box.editable && store.isItemControlled(box.item));
      }

      proto._nmRenderControlled = function () {
        let box = this;
        let doc = box.ownerDocument;
        let item = box.item;
        let rowsEl = box._id("rows");
        if (!rowsEl || !item) return;

        box.setAttribute("data-notemap-controlled", "true");
        let inReaderPopup = !!box.closest(".tags-popup");
        if (box._nmLastItemId !== item.id || box._nmDropdownOpen === undefined) {
          box._nmLastItemId = item.id;
          box._nmDropdownOpen = inReaderPopup;
          box._nmExpandedGroups = new Set();
        }
        if (!box._nmExpandedGroups) {
          box._nmExpandedGroups = new Set();
        }

        let currentTags = (item.getTags() || []).map((t) => t.tag).filter(Boolean);
        let currentTagSet = new Set(currentTags);

        rowsEl.replaceChildren();
        let wrap = createEl(doc, "div", "nm-tb-wrap");

        // 1. Current assigned tags as read-only pills with delete button
        let pillsWrap = createEl(doc, "div", "nm-tb-pills");
        if (currentTags.length === 0) {
          pillsWrap.appendChild(createEl(doc, "div", "nm-tb-empty-hint", tr("tbEmptyHint")));
        } else {
          for (let tagName of currentTags) {
            let managed = store.isTagManaged(tagName);
            let color = store.getTagColor(tagName);
            let pill = createEl(doc, "span", "nm-tb-pill" + (managed ? "" : " is-unmanaged"));

            let dot = createEl(doc, "span", "nm-tb-dot");
            dot.style.background = color;
            pill.appendChild(dot);

            let label = createEl(doc, "span", "nm-tb-pill-label", tagName);
            label.title = tagName;
            pill.appendChild(label);

            if (!managed) {
              pill.appendChild(createEl(doc, "span", "nm-tb-unmanaged-badge", tr("tbUnmanagedBadge")));
            }

            let delBtn = createEl(doc, "button", "nm-tb-pill-del", "×");
            delBtn.type = "button";
            delBtn.title = tr("tbRemoveTagTitle", { name: tagName });
            delBtn.addEventListener("click", async (ev) => {
              ev.stopPropagation();
              ev.preventDefault();
              try {
                if (item.hasTag(tagName)) {
                  item.removeTag(tagName);
                  await item.saveTx();
                }
                box._nmRenderControlled();
              } catch (e) {
                Zotero.logError(e);
              }
            });
            pill.appendChild(delBtn);
            pillsWrap.appendChild(pill);
          }
        }
        wrap.appendChild(pillsWrap);

        // 2. Dropdown trigger & grouped controlled-tag dropdown menu (NO free-text input!)
        let dropdownBox = createEl(doc, "div", "nm-tb-dropdown-box");
        let trigger = createEl(doc, "button", "nm-tb-trigger");
        trigger.type = "button";
        trigger.setAttribute("aria-expanded", box._nmDropdownOpen ? "true" : "false");

        let totalManaged = store.getTags().length;
        let triggerText = createEl(
          doc,
          "span",
          "",
          box._nmDropdownOpen
            ? tr("tbTriggerCollapse", { count: currentTags.length })
            : tr("tbTriggerExpand", { total: totalManaged })
        );
        let caret = createEl(doc, "span", "nm-tb-caret", "▾");
        trigger.appendChild(triggerText);
        trigger.appendChild(caret);

        trigger.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          box._nmDropdownOpen = !box._nmDropdownOpen;
          box._nmRenderControlled();
        });
        dropdownBox.appendChild(trigger);

        if (box._nmDropdownOpen) {
          let menu = createEl(doc, "div", "nm-tb-menu");
          let scroll = createEl(doc, "div", "nm-tb-menu-scroll");
          let grouped = store.getGroupedTags().filter((g) => g.tags.length > 0);

          if (grouped.length === 0) {
            let emptyBox = createEl(doc, "div", "nm-tb-empty-box", tr("tbEmptyLibrary"));
            scroll.appendChild(emptyBox);
          } else {
            for (let grp of grouped) {
              let grpEl = createEl(doc, "div", "nm-tb-group");
              let isExpanded = box._nmExpandedGroups.has(grp.id);
              let selectedInGroup = grp.tags.filter((t) => currentTagSet.has(t.name)).length;

              let grpHeader = createEl(doc, "button", "nm-tb-group-title");
              grpHeader.type = "button";
              grpHeader.setAttribute("aria-expanded", isExpanded ? "true" : "false");

              let gLeft = createEl(doc, "span", "nm-tb-group-left");
              let bar = createEl(doc, "span", "nm-tb-group-bar");
              bar.style.background = grp.color;
              gLeft.appendChild(bar);
              gLeft.appendChild(createEl(doc, "span", "", grp.name));

              let gRight = createEl(doc, "span", "nm-tb-group-right");
              if (selectedInGroup > 0) {
                gRight.appendChild(createEl(doc, "span", "nm-tb-group-sel-badge", tr("tbGroupSelectedBadge", { count: selectedInGroup })));
              }
              gRight.appendChild(createEl(doc, "span", "", `${grp.tags.length}`));
              gRight.appendChild(createEl(doc, "span", "nm-tb-group-caret", "▸"));

              grpHeader.appendChild(gLeft);
              grpHeader.appendChild(gRight);

              grpHeader.addEventListener("click", (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                if (box._nmExpandedGroups.has(grp.id)) {
                  box._nmExpandedGroups.delete(grp.id);
                } else {
                  box._nmExpandedGroups.add(grp.id);
                }
                box._nmRenderControlled();
              });
              grpEl.appendChild(grpHeader);

              if (isExpanded) {
                let grpBody = createEl(doc, "div", "nm-tb-group-body");
                for (let tagRec of grp.tags) {
                  let isSelected = currentTagSet.has(tagRec.name);
                  let optBtn = createEl(doc, "button", "nm-tb-opt" + (isSelected ? " is-selected" : ""));
                  optBtn.type = "button";
                  if (tagRec.description) {
                    optBtn.title = `${tagRec.name} — ${tagRec.description}`;
                  }

                  let left = createEl(doc, "span", "nm-tb-opt-left");
                  let dot = createEl(doc, "span", "nm-tb-dot");
                  dot.style.background = store.getTagColor(tagRec.name);
                  left.appendChild(dot);
                  left.appendChild(createEl(doc, "span", "nm-tb-opt-name", tagRec.name));
                  optBtn.appendChild(left);

                  optBtn.appendChild(createEl(doc, "span", "nm-tb-check", isSelected ? "✓" : ""));

                  optBtn.addEventListener("click", async (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    try {
                      if (item.hasTag(tagRec.name)) {
                        item.removeTag(tagRec.name);
                      } else {
                        item.addTag(tagRec.name);
                      }
                      await item.saveTx();
                      box._nmRenderControlled();
                    } catch (e) {
                      Zotero.logError(e);
                    }
                  });
                  grpBody.appendChild(optBtn);
                }
                grpEl.appendChild(grpBody);
              }
              scroll.appendChild(grpEl);
            }
          }

          menu.appendChild(scroll);

          // Footer shortcut to Unified Tag Manager
          let footer = createEl(doc, "div", "nm-tb-menu-footer");
          let manageBtn = createEl(doc, "button", "nm-tb-manage-btn", tr("tbOpenManager"));
          manageBtn.type = "button";
          manageBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            let popup = box.closest("panel.tags-popup");
            if (popup && typeof popup.hidePopup === "function") {
              popup.hidePopup();
            }
            openManager();
          });
          footer.appendChild(manageBtn);
          menu.appendChild(footer);
          dropdownBox.appendChild(menu);
        }

        wrap.appendChild(dropdownBox);
        rowsEl.appendChild(wrap);
        box.updateCount(currentTags.length);
      };

      proto.render = function () {
        if (!this.item) return;
        if (isControlledBox(this)) {
          this._reloading = true;
          try {
            this._nmRenderControlled();
          } finally {
            this._reloading = false;
          }
          return;
        }
        this.removeAttribute("data-notemap-controlled");
        delete this._nmDropdownOpen;
        return orig.render.apply(this, arguments);
      };

      proto._forceRenderAll = function () {
        if (!this.item) return;
        if (isControlledBox(this)) {
          this._reloading = true;
          try {
            this._nmRenderControlled();
          } finally {
            this._reloading = false;
          }
          return;
        }
        this.removeAttribute("data-notemap-controlled");
        delete this._nmDropdownOpen;
        return orig._forceRenderAll.apply(this, arguments);
      };

      proto.newTag = function () {
        if (isControlledBox(this)) {
          if (this._section) {
            this._section.empty = false;
            this._section.open = true;
          }
          this._nmDropdownOpen = true;
          this._nmRenderControlled();
          let trigger = this.querySelector(".nm-tb-trigger");
          if (trigger) trigger.focus();
          return null;
        }
        return orig.newTag.apply(this, arguments);
      };

      proto.add = function (tagName, tagType) {
        if (isControlledBox(this)) {
          this._nmRenderControlled();
          return null;
        }
        return orig.add.apply(this, arguments);
      };

      proto.remove = function (tagName) {
        if (isControlledBox(this)) {
          this._nmRenderControlled();
          return;
        }
        return orig.remove.apply(this, arguments);
      };

      proto.blurOpenField = async function () {
        if (isControlledBox(this)) {
          return;
        }
        return orig.blurOpenField.apply(this, arguments);
      };
    }
  }

  return Patcher;
})();
