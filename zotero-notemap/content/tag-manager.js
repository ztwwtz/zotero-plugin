/* global Zotero, Components */
"use strict";

var NoteMapTagManagerView = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (s) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[s]));
  }

  function createEl(doc, tag) {
    return doc.createElementNS(HTML_NS, tag);
  }

  function setHtml(target, html) {
    let doc = target.ownerDocument;
    let parser = new doc.defaultView.DOMParser();
    let parsed = parser.parseFromString(String(html || ""), "text/html");
    let frag = doc.createDocumentFragment();
    for (let node of [...parsed.body.childNodes]) {
      frag.appendChild(doc.importNode(node, true));
    }
    target.replaceChildren(frag);
  }

  function mount(container, host, cssText, htmlText) {
    let doc = container.ownerDocument;
    let win = doc.defaultView;
    let t = (key, vars) => (host.i18n ? host.i18n.t(key, vars) : key);

    let mountHost = createEl(doc, "div");
    mountHost.className = "notemap-tag-manager-host";
    mountHost.setAttribute("flex", "1");
    mountHost.style.width = "100%";
    mountHost.style.height = "100%";
    mountHost.style.flex = "1 1 auto";
    mountHost.style.minHeight = "0";
    mountHost.style.display = "block";
    container.appendChild(mountHost);

    let shadow = mountHost.attachShadow({ mode: "open" });

    let styleEl = createEl(doc, "style");
    styleEl.textContent = cssText;
    shadow.appendChild(styleEl);

    let parser = new win.DOMParser();
    let parsedDoc = parser.parseFromString(htmlText, "text/html");
    for (let node of [...parsedDoc.body.childNodes]) {
      if (node.nodeType === 1 && node.tagName.toLowerCase() === "script") continue;
      shadow.appendChild(doc.importNode(node, true));
    }

    let unsubscribeStore = null;
    let unsubscribeLocale = null;
    let notifierID = null;
    let refreshDebounceTimer = null;
    let toastTimer = null;
    let destroyed = false;

    const ui = {
      nav: "all",
      search: "",
      selectedTagName: null,
      quickColor: "#2563eb",
      selectedUntaggedIDs: new Set(),
      stats: null
    };

    function el(id) {
      return shadow.getElementById(id);
    }

    function applyStaticI18n() {
      for (let node of shadow.querySelectorAll("[data-i18n]")) {
        node.textContent = t(node.dataset.i18n);
      }
      for (let node of shadow.querySelectorAll("[data-i18n-placeholder]")) {
        node.setAttribute("placeholder", t(node.dataset.i18nPlaceholder));
      }
      for (let node of shadow.querySelectorAll("[data-i18n-title]")) {
        node.setAttribute("title", t(node.dataset.i18nTitle));
      }
      let noticeEl = el("noticeRuleText");
      if (noticeEl) {
        setHtml(noticeEl, t("noticeRuleHtml"));
      }
      let langSel = el("langSelect");
      if (langSel && host.i18n) {
        langSel.value = host.i18n.getPreference();
      }
    }

    function showToast(msg) {
      let toast = el("toast");
      if (!toast) return;
      toast.textContent = msg;
      toast.classList.remove("hidden");
      win.clearTimeout(toastTimer);
      toastTimer = win.setTimeout(() => toast.classList.add("hidden"), 2800);
    }

    function openModal({ title, bodyBuilder, footerBuilder }) {
      el("modalTitle").textContent = title;
      let body = el("modalBody");
      let footer = el("modalFooter");
      body.replaceChildren();
      footer.replaceChildren();
      bodyBuilder(body);
      footerBuilder(footer, closeModal);
      el("modalBackdrop").classList.remove("hidden");
    }

    function closeModal() {
      el("modalBackdrop").classList.add("hidden");
    }

    function buildPalette(node, selectedColor, onPick) {
      node.replaceChildren();
      for (let c of host.store.palette) {
        let btn = createEl(doc, "button");
        btn.type = "button";
        btn.className = "swatch" + (c.toLowerCase() === String(selectedColor || "").toLowerCase() ? " selected" : "");
        btn.style.background = c;
        btn.title = c;
        btn.addEventListener("click", () => {
          onPick(c);
          buildPalette(node, c, onPick);
        });
        node.appendChild(btn);
      }
    }

    async function refreshData() {
      if (destroyed || !host || !host.store) return;
      try {
        ui.stats = await host.store.getLibraryStats();
        if (!destroyed) renderAll();
      } catch (e) {
        host.Zotero.logError(e);
        el("summaryPill").textContent = t("loadFailed");
        renderSyncBadge();
        setHtml(
          el("mainContent"),
          `<div class="empty-card"><h3>${escapeHtml(t("loadFailedTitle"))}</h3><p>${escapeHtml(e && e.message ? e.message : String(e))}</p></div>`
        );
        showToast(t("toastLoadError", { err: e.message || e }));
      }
    }

    function renderAll() {
      if (!ui.stats || destroyed) return;
      applyStaticI18n();
      renderHeader();
      renderSidebar();
      renderQuickAdd();
      renderMain();
      renderDrawer();
    }

    function renderHeader() {
      let s = ui.stats;
      el("summaryPill").textContent = t("summaryPill", {
        groups: s.groups.length,
        tags: s.managedTags.length
      });
      el("scopeSelect").value = s.enforcementScope;
      renderSyncBadge();
    }

    function renderSyncBadge() {
      let badge = el("syncPill");
      if (!badge || !host || !host.store || typeof host.store.getSyncInfo !== "function") return;
      let info = host.store.getSyncInfo();
      badge.classList.remove("is-saving", "is-error");
      if (info.status === "synced") {
        badge.textContent = t("syncSynced");
        badge.title = t("syncSyncedTip");
      } else if (info.status === "saving" || info.status === "initializing") {
        badge.textContent = t("syncSaving");
        badge.classList.add("is-saving");
      } else {
        badge.textContent = t("syncError");
        badge.classList.add("is-error");
        badge.title = info.error || t("syncErrorTip");
      }
    }

    function renderSidebar() {
      let s = ui.stats;
      let validGroupIds = new Set(s.groups.map((g) => g.id));
      let ungroupedCount = s.managedTags.filter((tag) => !tag.groupId || !validGroupIds.has(tag.groupId)).length;

      el("countAllTags").textContent = String(s.managedTags.length);
      el("countUngrouped").textContent = String(ungroupedCount);
      el("navUngrouped").classList.toggle("hidden", ungroupedCount === 0);

      el("countUnmanaged").textContent = String(s.unmanagedTags.length);
      el("countUnmanaged").classList.toggle("hidden", s.unmanagedTags.length === 0);
      el("countUntagged").textContent = String(s.untaggedTotalCount);

      for (let staticId of ["navAllTags", "navUngrouped", "navUnmanaged", "navUntagged"]) {
        let node = el(staticId);
        node.classList.toggle("active", node.dataset.nav === ui.nav);
      }

      let list = el("groupNavList");
      list.replaceChildren();
      for (let g of s.groups) {
        let tagCount = s.managedTags.filter((tag) => tag.groupId === g.id).length;
        let row = createEl(doc, "div");
        row.className = "nav-item" + (ui.nav === g.id ? " active" : "");
        setHtml(
          row,
          `
          <span class="nav-left">
            <span class="dot" style="background:${escapeHtml(g.color)}"></span>
            <span class="nav-label">${escapeHtml(g.name)}</span>
          </span>
          <span class="nav-count nav-count-hide-on-hover">${tagCount}</span>
          <span class="nav-group-actions">
            <button type="button" class="mini-icon-btn" data-act="up" title="${escapeHtml(t("moveUp"))}">↑</button>
            <button type="button" class="mini-icon-btn" data-act="down" title="${escapeHtml(t("moveDown"))}">↓</button>
            <button type="button" class="mini-icon-btn" data-act="edit" title="${escapeHtml(t("editGroup"))}">✎</button>
            <button type="button" class="mini-icon-btn" data-act="del" title="${escapeHtml(t("deleteGroup"))}">×</button>
          </span>
          `
        );
        row.addEventListener("click", (ev) => {
          let actBtn = ev.target.closest("[data-act]");
          if (actBtn) {
            ev.stopPropagation();
            let act = actBtn.dataset.act;
            if (act === "up") host.store.moveGroup(g.id, -1);
            else if (act === "down") host.store.moveGroup(g.id, 1);
            else if (act === "edit") openGroupModal(g);
            else if (act === "del") confirmDeleteGroup(g);
            return;
          }
          ui.nav = g.id;
          ui.selectedTagName = null;
          renderAll();
        });
        list.appendChild(row);
      }
    }

    function renderQuickAdd() {
      let show = ui.nav !== "unmanaged" && ui.nav !== "untagged";
      let form = el("quickAddForm");
      form.classList.toggle("hidden", !show);
      if (!show) return;

      let sel = el("quickTagGroup");
      let currentGroup = ui.stats.groups.some((g) => g.id === ui.nav) ? ui.nav : "";
      setHtml(
        sel,
        `<option value="">${escapeHtml(t("ungroupedOption"))}</option>` +
          ui.stats.groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join("")
      );
      sel.value = currentGroup;

      if (currentGroup) {
        let grp = ui.stats.groups.find((g) => g.id === currentGroup);
        if (grp) ui.quickColor = grp.color;
      }
      buildPalette(el("quickColorPicker"), ui.quickColor, (c) => {
        ui.quickColor = c;
      });
    }

    function renderMain() {
      let titleEl = el("viewTitle");
      let subEl = el("viewSubtitle");
      let actionsEl = el("viewActions");
      let contentEl = el("mainContent");
      actionsEl.replaceChildren();

      if (ui.nav === "unmanaged") {
        titleEl.textContent = t("viewUnmanagedTitle");
        subEl.textContent = t("viewUnmanagedSub");
        renderUnmanagedView(contentEl, actionsEl);
        return;
      }

      if (ui.nav === "untagged") {
        titleEl.textContent = t("viewUntaggedTitle");
        subEl.textContent = t("viewUntaggedSub", {
          total: ui.stats.untaggedTotalCount,
          shown: ui.stats.untaggedItems.length
        });
        renderUntaggedView(contentEl);
        return;
      }

      let validGroupIds = new Set(ui.stats.groups.map((g) => g.id));
      let list = ui.stats.managedTags;
      if (ui.nav === "ungrouped") {
        titleEl.textContent = t("viewUngroupedTitle");
        subEl.textContent = t("viewUngroupedSub");
        list = list.filter((tag) => !tag.groupId || !validGroupIds.has(tag.groupId));
      } else if (ui.nav !== "all") {
        let grp = ui.stats.groups.find((g) => g.id === ui.nav);
        if (!grp) {
          ui.nav = "all";
          renderAll();
          return;
        }
        titleEl.textContent = t("viewGroupTitle", { name: grp.name });
        subEl.textContent = t("viewGroupSub");
        list = list.filter((tag) => tag.groupId === grp.id);
      } else {
        titleEl.textContent = t("viewAllTitle");
        subEl.textContent = t("viewAllSub", {
          annotations: ui.stats.totalAnnotations,
          notes: ui.stats.totalNotes
        });
      }

      let q = ui.search.trim().toLowerCase();
      if (q) {
        list = list.filter((tag) =>
          tag.name.toLowerCase().includes(q) || (tag.description || "").toLowerCase().includes(q)
        );
      }

      if (list.length === 0) {
        contentEl.replaceChildren();
        let empty = createEl(doc, "div");
        empty.className = "empty-card";
        if (ui.stats.managedTags.length === 0 && !q) {
          setHtml(
            empty,
            `<h3>${escapeHtml(t("emptyLibraryTitle"))}</h3><p>${escapeHtml(t("emptyLibraryDesc"))}</p>`
          );
          if (ui.stats.unmanagedTags.length > 0) {
            let btn = createEl(doc, "button");
            btn.type = "button";
            btn.className = "btn secondary";
            btn.textContent = t("btnViewExistingOldTags", { count: ui.stats.unmanagedTags.length });
            btn.addEventListener("click", () => {
              ui.nav = "unmanaged";
              renderAll();
            });
            empty.appendChild(btn);
          }
        } else {
          setHtml(empty, `<h3>${escapeHtml(t("emptyViewTitle"))}</h3><p>${escapeHtml(t("emptyViewDesc"))}</p>`);
        }
        contentEl.appendChild(empty);
        return;
      }

      let groupNameMap = new Map(ui.stats.groups.map((g) => [g.id, g.name]));
      let grid = createEl(doc, "div");
      grid.className = "tag-grid";

      for (let tag of list) {
        let row = createEl(doc, "div");
        row.className = "tag-row" + (ui.selectedTagName === tag.name ? " selected" : "");
        let groupLabel = tag.groupId && groupNameMap.has(tag.groupId) ? groupNameMap.get(tag.groupId) : t("ungroupedOption");
        setHtml(
          row,
          `
          <div class="tag-row-main">
            <span class="tag-color-bar" style="background:${escapeHtml(tag.resolvedColor)}"></span>
            <div class="tag-info">
              <div class="tag-name-line">
                <span class="tag-name">${escapeHtml(tag.name)}</span>
                <span class="group-chip">${escapeHtml(groupLabel)}</span>
              </div>
              ${tag.description ? `<div class="tag-desc">${escapeHtml(tag.description)}</div>` : ""}
            </div>
          </div>
          <div class="tag-stats">
            <span>${escapeHtml(t("statAnnotations", { count: tag.annotationCount }))}</span>
            <span>${escapeHtml(t("statNotes", { count: tag.noteCount }))}</span>
            <span>${escapeHtml(t("statPapers", { count: tag.paperCount }))}</span>
          </div>
          <div class="tag-row-actions">
            <button type="button" class="btn secondary small" data-action="merge">${escapeHtml(t("btnMerge"))}</button>
            <button type="button" class="btn danger small" data-action="delete">${escapeHtml(t("btnDelete"))}</button>
          </div>
          `
        );

        row.addEventListener("click", (ev) => {
          let btn = ev.target.closest("[data-action]");
          if (btn) {
            ev.stopPropagation();
            if (btn.dataset.action === "merge") openMergeModal([tag.name]);
            else if (btn.dataset.action === "delete") openDeleteTagModal(tag);
            return;
          }
          ui.selectedTagName = tag.name;
          renderMain();
          renderDrawer();
        });

        grid.appendChild(row);
      }

      contentEl.replaceChildren(grid);
    }

    function renderUnmanagedView(contentEl, actionsEl) {
      let q = ui.search.trim().toLowerCase();
      let list = ui.stats.unmanagedTags.filter((tag) => !q || tag.name.toLowerCase().includes(q));

      if (ui.stats.unmanagedTags.length > 0) {
        let importAllBtn = createEl(doc, "button");
        importAllBtn.type = "button";
        importAllBtn.className = "btn primary small";
        importAllBtn.textContent = t("btnImportAllUnmanaged", { count: ui.stats.unmanagedTags.length });
        importAllBtn.addEventListener("click", () => openBatchImportModal(ui.stats.unmanagedTags.map((x) => x.name)));
        actionsEl.appendChild(importAllBtn);
      }

      contentEl.replaceChildren();
      if (list.length === 0) {
        setHtml(
          contentEl,
          `<div class="empty-card"><h3>${escapeHtml(t("emptyUnmanagedTitle"))}</h3><p>${escapeHtml(t("emptyUnmanagedDesc"))}</p></div>`
        );
        return;
      }

      let grid = createEl(doc, "div");
      grid.className = "tag-grid";
      for (let u of list) {
        let row = createEl(doc, "div");
        row.className = "tag-row";
        setHtml(
          row,
          `
          <div class="tag-row-main">
            <span class="tag-color-bar" style="background: var(--warn)"></span>
            <div class="tag-info">
              <div class="tag-name-line">
                <span class="tag-name">${escapeHtml(u.name)}</span>
                <span class="group-chip">${escapeHtml(t("badgeNotIncluded"))}</span>
              </div>
            </div>
          </div>
          <div class="tag-stats">
            <span>${escapeHtml(t("statAnnotations", { count: u.annotationCount }))}</span>
            <span>${escapeHtml(t("statNotes", { count: u.noteCount }))}</span>
            <span>${escapeHtml(t("statPapers", { count: u.paperCount }))}</span>
          </div>
          <div class="tag-row-actions">
            <button type="button" class="btn primary small" data-uact="import">${escapeHtml(t("btnImportStandard"))}</button>
            <button type="button" class="btn secondary small" data-uact="merge">${escapeHtml(t("btnMergeToStandard"))}</button>
            <button type="button" class="btn danger small" data-uact="purge">${escapeHtml(t("btnPurgeFromLib"))}</button>
          </div>
          `
        );

        row.addEventListener("click", (ev) => {
          let btn = ev.target.closest("[data-uact]");
          if (!btn) return;
          let act = btn.dataset.uact;
          if (act === "import") {
            openBatchImportModal([u.name]);
          } else if (act === "merge") {
            if (ui.stats.managedTags.length === 0) {
              showToast(t("toastNeedTargetTag"));
              return;
            }
            openMergeModal([u.name]);
          } else if (act === "purge") {
            openModal({
              title: t("modalPurgeTitle", { name: u.name }),
              bodyBuilder: (body) => {
                setHtml(
                  body,
                  `<p style="margin:0;line-height:1.6">${t("modalPurgeDesc", {
                    name: escapeHtml(u.name),
                    annotations: u.annotationCount,
                    notes: u.noteCount
                  })}</p>`
                );
              },
              footerBuilder: (footer, close) => {
                let cancel = createEl(doc, "button");
                cancel.type = "button";
                cancel.className = "btn secondary";
                cancel.textContent = t("btnCancel");
                cancel.addEventListener("click", close);
                let ok = createEl(doc, "button");
                ok.type = "button";
                ok.className = "btn danger";
                ok.textContent = t("btnConfirmPurge");
                ok.addEventListener("click", async () => {
                  await host.store.deleteTag(u.name, true);
                  close();
                  showToast(t("toastTagPurged", { name: u.name }));
                  await refreshData();
                });
                footer.append(cancel, ok);
              }
            });
          }
        });
        grid.appendChild(row);
      }
      contentEl.appendChild(grid);
    }

    function renderUntaggedView(contentEl) {
      let q = ui.search.trim().toLowerCase();
      let items = ui.stats.untaggedItems.filter((it) =>
        !q || it.preview.toLowerCase().includes(q) || it.parentTitle.toLowerCase().includes(q)
      );

      contentEl.replaceChildren();
      if (items.length === 0) {
        setHtml(
          contentEl,
          `<div class="empty-card"><h3>${escapeHtml(t("emptyUntaggedTitle"))}</h3><p>${escapeHtml(t("emptyUntaggedDesc"))}</p></div>`
        );
        return;
      }

      let bar = createEl(doc, "div");
      bar.className = "batch-bar";

      let chkAll = createEl(doc, "input");
      chkAll.type = "checkbox";
      chkAll.checked = items.length > 0 && items.every((it) => ui.selectedUntaggedIDs.has(it.id));
      chkAll.addEventListener("change", () => {
        if (chkAll.checked) items.forEach((it) => ui.selectedUntaggedIDs.add(it.id));
        else ui.selectedUntaggedIDs.clear();
        renderMain();
      });

      let chkLabel = createEl(doc, "span");
      chkLabel.textContent = t("selectedCount", { count: ui.selectedUntaggedIDs.size });

      let tagSelect = createEl(doc, "select");
      let grouped = host.store.getGroupedTags().filter((g) => g.tags.length > 0);
      if (grouped.length === 0) {
        setHtml(tagSelect, `<option value="">${escapeHtml(t("batchEmptyOption"))}</option>`);
        tagSelect.disabled = true;
      } else {
        setHtml(
          tagSelect,
          `<option value="">${escapeHtml(t("batchSelectOption"))}</option>` +
            grouped
              .map(
                (g) =>
                  `<optgroup label="${escapeHtml(g.name)}">${g.tags
                    .map((tg) => `<option value="${escapeHtml(tg.name)}">${escapeHtml(tg.name)}</option>`)
                    .join("")}</optgroup>`
              )
              .join("")
        );
      }

      let applyBtn = createEl(doc, "button");
      applyBtn.type = "button";
      applyBtn.className = "btn primary small";
      applyBtn.textContent = t("btnBatchTag");
      applyBtn.addEventListener("click", async () => {
        let tagName = tagSelect.value;
        let ids = [...ui.selectedUntaggedIDs];
        if (!ids.length) return showToast(t("toastSelectItemsFirst"));
        if (!tagName) return showToast(t("toastSelectTagFirst"));
        let count = await host.store.batchAddTagToItems(ids, tagName);
        ui.selectedUntaggedIDs.clear();
        showToast(t("toastBatchTagged", { count, name: tagName }));
        await refreshData();
      });

      bar.append(chkAll, chkLabel, tagSelect, applyBtn);
      contentEl.appendChild(bar);

      for (let it of items) {
        let card = createEl(doc, "div");
        card.className = "item-card";

        let cb = createEl(doc, "input");
        cb.type = "checkbox";
        cb.checked = ui.selectedUntaggedIDs.has(it.id);
        cb.style.marginTop = "3px";
        cb.addEventListener("change", () => {
          if (cb.checked) ui.selectedUntaggedIDs.add(it.id);
          else ui.selectedUntaggedIDs.delete(it.id);
          chkLabel.textContent = t("selectedCount", { count: ui.selectedUntaggedIDs.size });
        });

        let body = createEl(doc, "div");
        body.className = "item-card-body";
        setHtml(
          body,
          `
          <div class="item-card-meta">
            <span class="kind-badge ${it.kind === "note" ? "note" : ""}">${escapeHtml(it.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
            ${it.pageLabel ? `<span>P.${escapeHtml(it.pageLabel)}</span>` : ""}
            <span>${escapeHtml(it.parentTitle)}</span>
          </div>
          <div class="item-preview">${escapeHtml(it.preview)}</div>
          `
        );

        let openBtn = createEl(doc, "button");
        openBtn.type = "button";
        openBtn.className = "btn secondary small";
        openBtn.textContent = t("btnJumpOpen");
        openBtn.addEventListener("click", () => host.openItem(it));

        card.append(cb, body, openBtn);
        contentEl.appendChild(card);
      }
    }

    function renderDrawer() {
      let drawer = el("detailDrawer");
      let body = el("drawerBody");
      if (!ui.selectedTagName || ui.nav === "unmanaged" || ui.nav === "untagged") {
        drawer.classList.add("hidden");
        return;
      }

      let tag = ui.stats.managedTags.find((x) => x.name === ui.selectedTagName);
      if (!tag) {
        drawer.classList.add("hidden");
        return;
      }

      drawer.classList.remove("hidden");
      el("drawerTitle").textContent = t("drawerEditTitle");

      let draftColor = tag.resolvedColor;
      setHtml(
        body,
        `
        <div class="field-group">
          <label class="field-label">${escapeHtml(t("fieldTagNameRename"))}</label>
          <input id="dTagName" class="field-input" type="text" value="${escapeHtml(tag.name)}" />
        </div>
        <div class="field-group">
          <label class="field-label">${escapeHtml(t("fieldTagGroup"))}</label>
          <select id="dTagGroup" class="field-select">
            <option value="">${escapeHtml(t("ungroupedOption"))}</option>
            ${ui.stats.groups.map((g) => `<option value="${escapeHtml(g.id)}" ${g.id === tag.groupId ? "selected" : ""}>${escapeHtml(g.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">${escapeHtml(t("fieldTagColor"))}</label>
          <div id="dPalette" class="mini-palette"></div>
        </div>
        <div class="field-group">
          <label class="field-label">${escapeHtml(t("fieldTagDesc"))}</label>
          <textarea id="dTagDesc" class="field-textarea" rows="2" placeholder="${escapeHtml(t("fieldTagDescPlaceholder"))}">${escapeHtml(tag.description || "")}</textarea>
        </div>
        <div style="display:flex;gap:8px;">
          <button id="btnSaveDetail" type="button" class="btn primary" style="flex:1">${escapeHtml(t("btnSaveChanges"))}</button>
          <button id="btnMergeDetail" type="button" class="btn secondary">${escapeHtml(t("btnMergeTo"))}</button>
        </div>
        ${
          tag.coTags.length
            ? `
          <div class="field-group">
            <label class="field-label">${escapeHtml(t("coTagsLabel"))}</label>
            <div class="co-tag-list">
              ${tag.coTags.map((ct) => `<span class="co-tag-chip">${escapeHtml(ct.name)} <strong>×${ct.count}</strong></span>`).join("")}
            </div>
          </div>
          `
            : ""
        }
        <div class="field-group">
          <label class="field-label">${escapeHtml(t("linkedItemsLabel", { count: tag.annotationCount + tag.noteCount }))}</label>
          <div id="dLinkedItems" style="display:flex;flex-direction:column;gap:8px;"></div>
        </div>
        `
      );

      buildPalette(el("dPalette"), draftColor, (c) => {
        draftColor = c;
      });

      el("btnSaveDetail").addEventListener("click", async () => {
        let newName = el("dTagName").value.trim();
        let newGroup = el("dTagGroup").value || null;
        let newDesc = el("dTagDesc").value.trim();
        if (!newName) return showToast(t("toastTagNameRequired"));
        try {
          if (newName !== tag.name) {
            await host.store.renameTag(tag.name, newName);
            ui.selectedTagName = newName;
          }
          host.store.updateTagMeta(newName, {
            groupId: newGroup,
            color: draftColor,
            description: newDesc
          });
          showToast(t("toastTagSaved", { name: newName }));
          await refreshData();
        } catch (e) {
          showToast(e.message || String(e));
        }
      });

      el("btnMergeDetail").addEventListener("click", () => openMergeModal([tag.name]));

      let linkedWrap = el("dLinkedItems");
      if (tag.items.length === 0) {
        setHtml(linkedWrap, `<span style="font-size:12px;color:var(--text-secondary)">${escapeHtml(t("noLinkedItems"))}</span>`);
      } else {
        for (let it of tag.items) {
          let card = createEl(doc, "div");
          card.className = "linked-item";
          card.title = t("linkedItemTip");
          setHtml(
            card,
            `
            <div class="item-card-meta">
              <span class="kind-badge ${it.kind === "note" ? "note" : ""}">${escapeHtml(it.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
              ${it.pageLabel ? `<span>P.${escapeHtml(it.pageLabel)}</span>` : ""}
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.parentTitle)}</span>
            </div>
            <div class="item-preview">${escapeHtml(it.preview)}</div>
            `
          );
          card.addEventListener("click", () => host.openItem(it));
          linkedWrap.appendChild(card);
        }
      }
    }

    function openGroupModal(existingGroup) {
      let isEdit = !!existingGroup;
      let color = existingGroup ? existingGroup.color : host.store.palette[ui.stats.groups.length % host.store.palette.length];
      openModal({
        title: isEdit ? t("modalGroupEditTitle") : t("modalGroupNewTitle"),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldGroupName"))}</label>
              <input id="mGroupName" class="field-input" type="text" value="${escapeHtml(existingGroup ? existingGroup.name : "")}" placeholder="${escapeHtml(t("fieldGroupNamePlaceholder"))}" />
            </div>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldGroupColor"))}</label>
              <div id="mGroupPalette" class="mini-palette"></div>
            </div>
            `
          );
          buildPalette(el("mGroupPalette"), color, (c) => {
            color = c;
          });
          win.setTimeout(() => {
            let inp = el("mGroupName");
            if (inp) inp.focus();
          }, 20);
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);

          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn primary";
          ok.textContent = isEdit ? t("btnSave") : t("btnCreate");
          ok.addEventListener("click", async () => {
            let name = el("mGroupName").value.trim();
            try {
              if (isEdit) {
                host.store.updateGroup(existingGroup.id, { name, color });
                showToast(t("toastGroupUpdated", { name }));
              } else {
                let created = host.store.createGroup(name, color);
                ui.nav = created.id;
                showToast(t("toastGroupCreated", { name }));
              }
              close();
              await refreshData();
            } catch (e) {
              showToast(e.message || String(e));
            }
          });
          footer.append(cancel, ok);
        }
      });
    }

    function confirmDeleteGroup(group) {
      openModal({
        title: t("modalDeleteGroupTitle", { name: group.name }),
        bodyBuilder: (body) => {
          setHtml(body, `<p style="margin:0;line-height:1.6">${escapeHtml(t("modalDeleteGroupDesc"))}</p>`);
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);
          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn danger";
          ok.textContent = t("btnConfirmDelete");
          ok.addEventListener("click", async () => {
            host.store.deleteGroup(group.id);
            if (ui.nav === group.id) ui.nav = "all";
            close();
            showToast(t("toastGroupDeleted", { name: group.name }));
            await refreshData();
          });
          footer.append(cancel, ok);
        }
      });
    }

    function openNewTagModal() {
      let defaultGroup = ui.stats.groups.some((g) => g.id === ui.nav) ? ui.nav : "";
      let color = ui.quickColor || "#2563eb";
      openModal({
        title: t("modalNewTagTitle"),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldTagName"))}</label>
              <input id="mTagName" class="field-input" type="text" placeholder="${escapeHtml(t("fieldTagNamePlaceholder"))}" />
            </div>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldTagGroup"))}</label>
              <select id="mTagGroup" class="field-select">
                <option value="">${escapeHtml(t("ungroupedOption"))}</option>
                ${ui.stats.groups.map((g) => `<option value="${escapeHtml(g.id)}" ${g.id === defaultGroup ? "selected" : ""}>${escapeHtml(g.name)}</option>`).join("")}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldTagColor"))}</label>
              <div id="mTagPalette" class="mini-palette"></div>
            </div>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldDescOptional"))}</label>
              <input id="mTagDesc" class="field-input" type="text" placeholder="${escapeHtml(t("fieldDescOptionalPlaceholder"))}" />
            </div>
            `
          );
          buildPalette(el("mTagPalette"), color, (c) => {
            color = c;
          });
          win.setTimeout(() => {
            let inp = el("mTagName");
            if (inp) inp.focus();
          }, 20);
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);
          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn primary";
          ok.textContent = t("btnCreateTag");
          ok.addEventListener("click", async () => {
            try {
              let name = el("mTagName").value.trim();
              let groupId = el("mTagGroup").value || null;
              let description = el("mTagDesc").value.trim();
              host.store.createTag({ name, groupId, color, description });
              ui.selectedTagName = name;
              close();
              showToast(t("toastTagAdded", { name }));
              await refreshData();
            } catch (e) {
              showToast(e.message || String(e));
            }
          });
          footer.append(cancel, ok);
        }
      });
    }

    function openMergeModal(sourceNames) {
      let sourceSet = new Set(sourceNames);
      let candidates = ui.stats.managedTags.filter((x) => !sourceSet.has(x.name));
      if (candidates.length === 0) {
        showToast(t("toastNoOtherTargetTag"));
        return;
      }
      openModal({
        title: t("modalMergeTitle", { names: sourceNames.join(", ") }),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <p style="margin:0;line-height:1.6">${escapeHtml(t("modalMergeDesc"))}</p>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldMergeTarget"))}</label>
              <select id="mMergeTarget" class="field-select">
                ${candidates.map((x) => `<option value="${escapeHtml(x.name)}">${escapeHtml(x.name)}</option>`).join("")}
              </select>
            </div>
            `
          );
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);
          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn primary";
          ok.textContent = t("btnConfirmMerge");
          ok.addEventListener("click", async () => {
            let target = el("mMergeTarget").value;
            try {
              let res = await host.store.mergeTags(sourceNames, target);
              if (sourceSet.has(ui.selectedTagName)) ui.selectedTagName = target;
              close();
              showToast(t("toastMerged", { count: res.updatedItems }));
              await refreshData();
            } catch (e) {
              showToast(e.message || String(e));
            }
          });
          footer.append(cancel, ok);
        }
      });
    }

    function openDeleteTagModal(tag) {
      openModal({
        title: t("modalDeleteTagTitle", { name: tag.name }),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <p style="margin:0;line-height:1.6">${t("modalDeleteTagDesc", { annotations: tag.annotationCount, notes: tag.noteCount })}</p>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;">
              <input id="mDeleteFromLib" type="checkbox" />
              <span>${escapeHtml(t("chkDeleteFromLib"))}</span>
            </label>
            `
          );
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);
          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn danger";
          ok.textContent = t("btnConfirmDelete");
          ok.addEventListener("click", async () => {
            let removeFromLib = el("mDeleteFromLib").checked;
            await host.store.deleteTag(tag.name, removeFromLib);
            if (ui.selectedTagName === tag.name) ui.selectedTagName = null;
            close();
            showToast(t("toastTagDeleted", { name: tag.name }));
            await refreshData();
          });
          footer.append(cancel, ok);
        }
      });
    }

    function openBatchImportModal(tagNames) {
      openModal({
        title:
          tagNames.length === 1
            ? t("modalImportSingleTitle", { name: tagNames[0] })
            : t("modalImportBatchTitle", { count: tagNames.length }),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <p style="margin:0;line-height:1.6">${escapeHtml(t("modalImportDesc"))}</p>
            <div class="field-group">
              <label class="field-label">${escapeHtml(t("fieldTargetGroup"))}</label>
              <select id="mImportGroup" class="field-select">
                <option value="">${escapeHtml(t("ungroupedOption"))}</option>
                ${ui.stats.groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join("")}
              </select>
            </div>
            `
          );
        },
        footerBuilder: (footer, close) => {
          let cancel = createEl(doc, "button");
          cancel.type = "button";
          cancel.className = "btn secondary";
          cancel.textContent = t("btnCancel");
          cancel.addEventListener("click", close);
          let ok = createEl(doc, "button");
          ok.type = "button";
          ok.className = "btn primary";
          ok.textContent = t("btnConfirmImport");
          ok.addEventListener("click", async () => {
            let grpId = el("mImportGroup").value || null;
            let added = host.store.importTags(tagNames, grpId);
            close();
            showToast(t("toastImported", { count: added }));
            await refreshData();
          });
          footer.append(cancel, ok);
        }
      });
    }

    function openExportImportModal() {
      openModal({
        title: t("modalBackupTitle"),
        bodyBuilder: (body) => {
          setHtml(
            body,
            `
            <p style="margin:0;line-height:1.5;color:var(--text-secondary)">${escapeHtml(t("modalBackupDesc"))}</p>
            <textarea id="mJsonBox" class="field-textarea" rows="11" style="font-family:monospace;font-size:11.5px;">${escapeHtml(host.store.exportJSON())}</textarea>
            `
          );
        },
        footerBuilder: (footer, close) => {
          let copyBtn = createEl(doc, "button");
          copyBtn.type = "button";
          copyBtn.className = "btn secondary";
          copyBtn.textContent = t("btnCopyJson");
          copyBtn.addEventListener("click", () => {
            let txt = el("mJsonBox").value;
            try {
              Components.classes["@mozilla.org/widget/clipboardhelper;1"]
                .getService(Components.interfaces.nsIClipboardHelper)
                .copyString(txt);
              showToast(t("toastCopied"));
            } catch (_e) {
              showToast(t("toastCopyManual"));
            }
          });

          let restoreBtn = createEl(doc, "button");
          restoreBtn.type = "button";
          restoreBtn.className = "btn primary";
          restoreBtn.textContent = t("btnRestoreJson");
          restoreBtn.addEventListener("click", async () => {
            try {
              host.store.importJSON(el("mJsonBox").value);
              close();
              showToast(t("toastRestored"));
              await refreshData();
            } catch (e) {
              showToast(t("toastRestoreFailed", { err: e.message || e }));
            }
          });

          let closeBtn = createEl(doc, "button");
          closeBtn.type = "button";
          closeBtn.className = "btn secondary";
          closeBtn.textContent = t("btnClose");
          closeBtn.addEventListener("click", close);

          footer.append(copyBtn, restoreBtn, closeBtn);
        }
      });
    }

    // Event bindings (defensively guarded)
    el("searchInput")?.addEventListener("input", (ev) => {
      ui.search = ev.target.value;
      el("btnClearSearch")?.classList.toggle("hidden", !ui.search);
      renderMain();
    });

    el("btnClearSearch")?.addEventListener("click", () => {
      ui.search = "";
      if (el("searchInput")) el("searchInput").value = "";
      el("btnClearSearch")?.classList.add("hidden");
      renderMain();
    });

    el("scopeSelect")?.addEventListener("change", (ev) => {
      host.store.setEnforcementScope(ev.target.value);
      showToast(t("toastScopeUpdated"));
    });

    el("langSelect")?.addEventListener("change", (ev) => {
      if (host.i18n) {
        host.i18n.setPreference(ev.target.value);
      }
    });

    el("btnRefresh")?.addEventListener("click", () => {
      refreshData().then(() => showToast(t("toastRefreshed")));
    });

    el("btnExportImport")?.addEventListener("click", openExportImportModal);
    el("btnOpenCanvas")?.addEventListener("click", () => {
      if (typeof host.openCanvasMap === "function") host.openCanvasMap();
    });
    el("btnNewTag")?.addEventListener("click", openNewTagModal);
    el("btnNewGroup")?.addEventListener("click", () => openGroupModal(null));

    el("btnCloseDrawer")?.addEventListener("click", () => {
      ui.selectedTagName = null;
      renderMain();
      renderDrawer();
    });

    el("btnCloseModal")?.addEventListener("click", closeModal);
    el("modalBackdrop")?.addEventListener("click", (ev) => {
      if (ev.target === el("modalBackdrop")) closeModal();
    });

    for (let navId of ["navAllTags", "navUngrouped", "navUnmanaged", "navUntagged"]) {
      el(navId)?.addEventListener("click", () => {
        ui.nav = el(navId).dataset.nav;
        ui.selectedTagName = null;
        ui.selectedUntaggedIDs.clear();
        renderAll();
      });
    }

    el("quickAddForm")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      let input = el("quickTagName");
      let name = input ? input.value.trim() : "";
      if (!name) return;
      let groupId = (el("quickTagGroup") && el("quickTagGroup").value) || null;
      try {
        host.store.createTag({ name, groupId, color: ui.quickColor });
        input.value = "";
        ui.selectedTagName = name;
        showToast(t("toastTagAdded", { name }));
        await refreshData();
      } catch (e) {
        showToast(e.message || String(e));
      }
    });

    el("quickTagGroup")?.addEventListener("change", (ev) => {
      let grp = ui.stats && ui.stats.groups.find((g) => g.id === ev.target.value);
      if (grp) {
        ui.quickColor = grp.color;
        buildPalette(el("quickColorPicker"), ui.quickColor, (c) => {
          ui.quickColor = c;
        });
      }
    });

    unsubscribeStore = host.store.subscribe(() => {
      refreshData();
    });

    if (host.i18n) {
      unsubscribeLocale = host.i18n.subscribe(() => {
        if (!destroyed) {
          applyStaticI18n();
          if (ui.stats) renderAll();
        }
      });
    }

    if (host.Zotero && host.Zotero.Notifier) {
      notifierID = host.Zotero.Notifier.registerObserver(
        {
          notify: () => {
            win.clearTimeout(refreshDebounceTimer);
            refreshDebounceTimer = win.setTimeout(() => {
              refreshData();
            }, 300);
          }
        },
        ["item-tag", "item"],
        "notemap-tag-manager"
      );
    }

    applyStaticI18n();
    refreshData();

    return {
      destroy() {
        destroyed = true;
        win.clearTimeout(refreshDebounceTimer);
        win.clearTimeout(toastTimer);
        if (unsubscribeStore) {
          unsubscribeStore();
          unsubscribeStore = null;
        }
        if (unsubscribeLocale) {
          unsubscribeLocale();
          unsubscribeLocale = null;
        }
        if (notifierID && host && host.Zotero && host.Zotero.Notifier) {
          host.Zotero.Notifier.unregisterObserver(notifierID);
          notifierID = null;
        }
        mountHost.remove();
      }
    };
  }

  return { mount };
})();
