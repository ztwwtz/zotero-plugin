/* global Zotero */
"use strict";

var NoteMapCanvasView = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const AUTO_EXPAND_THRESHOLD = 65;

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (s) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[s]));
  }

  function highlightHtml(text, query) {
    let safe = escapeHtml(text || "");
    if (!query) return safe;
    let escQ = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return safe.replace(new RegExp(`(${escQ})`, "gi"), '<mark class="hl-hit">$1</mark>');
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

  function mount(container, host, cssText, htmlText, options = {}) {
    let doc = container.ownerDocument;
    let win = doc.defaultView;
    let t = (key, vars) => (host.i18n ? host.i18n.t(key, vars) : key);

    let mountHost = createEl(doc, "div");
    mountHost.className = "notemap-canvas-host";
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
    let refreshTimer = null;
    let toastTimer = null;
    let destroyed = false;

    const state = {
      data: null,
      paperMap: new Map(),
      tagColorMap: new Map(),
      collectionId: options.collectionId ? String(options.collectionId) : "all",
      kind: "all", // 'all' | 'annotation' | 'note'
      search: "",
      mode: "tagTree", // 'tagTree' | 'paperNet' | 'matrix'
      matrixPreset: "hw_x_tech", // 'hw_x_tech' | 'paper_x_tag'
      selectedTags: new Set(),
      filterLogic: "OR", // 'OR' | 'AND'
      sidebarExpandedGroups: new Set(),
      collapsedTagNodes: new Set(),
      expandedPaperKeys: new Set(), // `${tag}::${paperId}` in tagTree or paperId in paperNet
      forceExpandAllNotes: false,
      selectedEntity: null, // { type: 'element' | 'paper', id: number | string }
      drawerDropdownOpen: false,
      drawerExpandedGroups: new Set(),
      hoverPaperId: null,
      hoverTag: null,
      panX: 36,
      panY: 36,
      scale: 1,
      bounds: { width: 1000, height: 600 }
    };

    function el(id) {
      return shadow.getElementById(id);
    }

    function showToast(msg) {
      let node = el("toast");
      if (!node) return;
      node.textContent = msg;
      node.classList.remove("hidden");
      win.clearTimeout(toastTimer);
      toastTimer = win.setTimeout(() => node.classList.add("hidden"), 2500);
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
    }

    function getTagColor(tagName) {
      return state.tagColorMap.get(tagName) || "#64748b";
    }

    // ---- Data Filtering ----
    function getScopedElements() {
      if (!state.data) return [];
      let allowedColIds = null;
      if (state.collectionId !== "all") {
        let col = state.data.collections.find((c) => String(c.id) === state.collectionId);
        if (col) {
          allowedColIds = new Set(col.descendantIds);
        }
      }
      return state.data.elements.filter((elem) => {
        if (state.kind !== "all" && elem.kind !== state.kind) return false;
        if (allowedColIds) {
          let p = state.paperMap.get(elem.paperId);
          if (!p || !p.collectionIds || !p.collectionIds.some((cid) => allowedColIds.has(cid))) {
            return false;
          }
        }
        return true;
      });
    }

    function getFilteredElements() {
      let scoped = getScopedElements();
      let q = state.search.trim().toLowerCase();
      return scoped.filter((elem) => {
        if (state.selectedTags.size > 0) {
          let sel = [...state.selectedTags];
          if (state.filterLogic === "OR") {
            if (!sel.some((tg) => elem.tags.includes(tg))) return false;
          } else {
            if (!sel.every((tg) => elem.tags.includes(tg))) return false;
          }
        }
        if (q) {
          let p = state.paperMap.get(elem.paperId);
          let hay = [
            elem.comment,
            elem.quotedText,
            elem.noteText,
            ...elem.tags,
            p ? p.title : "",
            p ? p.authors : "",
            p ? p.year : ""
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    // ---- Load & Refresh ----
    async function refreshData(shouldFit = false) {
      if (destroyed || !host || !host.store) return;
      try {
        let data = await host.store.getCanvasData();
        if (destroyed) return;
        state.data = data;
        state.paperMap = new Map(data.papers.map((p) => [p.id, p]));
        state.tagColorMap = new Map(data.managedTags.map((tg) => [tg.name, tg.resolvedColor]));

        // Expand all filter groups by default on first load
        if (state.sidebarExpandedGroups.size === 0 && data.groups.length > 0) {
          data.groups.forEach((g) => state.sidebarExpandedGroups.add(g.id));
        }

        renderAll(shouldFit);
      } catch (e) {
        host.Zotero.logError(e);
        showToast(t("toastLoadError", { err: e.message || e }));
      }
    }

    function renderAll(shouldFit = false) {
      if (!state.data || destroyed) return;
      applyStaticI18n();
      renderToolbar();
      renderSidebar();
      renderMainView();
      renderDrawer();
      if (shouldFit && state.mode !== "matrix") {
        win.requestAnimationFrame(() => fitView());
      }
    }

    function renderToolbar() {
      let colSel = el("collectionSelect");
      if (colSel) {
        let html = `<option value="all">${escapeHtml(t("canvasScopeAll"))}</option>` +
          state.data.collections
            .map((c) => `<option value="${escapeHtml(String(c.id))}">${escapeHtml(c.pathName)}</option>`)
            .join("");
        setHtml(colSel, html);
        colSel.value = state.collectionId;
        if (colSel.value !== state.collectionId) {
          state.collectionId = "all";
          colSel.value = "all";
        }
      }

      for (let btn of shadow.querySelectorAll(".seg-btn")) {
        btn.classList.toggle("active", btn.dataset.mode === state.mode);
      }

      let isCanvasMode = state.mode !== "matrix";
      el("btnFitTop")?.classList.toggle("hidden", !isCanvasMode);
      el("btnToggleExpandAll")?.classList.toggle("hidden", state.mode !== "tagTree");
      if (el("btnToggleExpandAll")) {
        el("btnToggleExpandAll").textContent = state.forceExpandAllNotes
          ? t("canvasCollapseNotes")
          : t("canvasExpandNotes");
      }
    }

    function renderSidebar() {
      el("btnLogicOr")?.classList.toggle("active", state.filterLogic === "OR");
      el("btnLogicAnd")?.classList.toggle("active", state.filterLogic === "AND");

      for (let pill of shadow.querySelectorAll(".kind-pill")) {
        pill.classList.toggle("active", pill.dataset.kind === state.kind);
      }

      // Compute counts within scoped + search (and if AND mode, co-occurrence counts!)
      let scoped = getScopedElements();
      let q = state.search.trim().toLowerCase();
      let searchFiltered = scoped.filter((elem) => {
        if (!q) return true;
        let p = state.paperMap.get(elem.paperId);
        return [elem.comment, elem.quotedText, elem.noteText, ...elem.tags, p ? p.title : "", p ? p.authors : ""]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });

      let tagCountMap = new Map();
      for (let elem of searchFiltered) {
        // In AND mode with existing selections, count co-occurring items so user sees exact drill-down counts
        if (state.filterLogic === "AND" && state.selectedTags.size > 0) {
          let matchesCurrent = [...state.selectedTags].every((st) => elem.tags.includes(st));
          if (!matchesCurrent) continue;
        }
        for (let tg of elem.tags) {
          tagCountMap.set(tg, (tagCountMap.get(tg) || 0) + 1);
        }
      }

      let list = el("tagFilterList");
      list.replaceChildren();

      // "All tags" button
      let allBtn = createEl(doc, "button");
      allBtn.type = "button";
      allBtn.className = "f-all-btn" + (state.selectedTags.size === 0 ? " active" : "");
      setHtml(
        allBtn,
        `<span>${escapeHtml(t("canvasAllTags"))}</span><span class="f-tag-cnt">${searchFiltered.length}</span>`
      );
      allBtn.addEventListener("click", () => {
        state.selectedTags.clear();
        renderAll(true);
      });
      list.appendChild(allBtn);

      let grouped = host.store.getGroupedTags().filter((g) => g.tags.length > 0);
      for (let grp of grouped) {
        let isExpanded = state.sidebarExpandedGroups.has(grp.id);
        let box = createEl(doc, "div");
        box.className = "f-group" + (isExpanded ? " expanded" : "");

        let selectedInGrp = grp.tags.filter((tg) => state.selectedTags.has(tg.name)).length;

        let head = createEl(doc, "button");
        head.type = "button";
        head.className = "f-group-head";
        setHtml(
          head,
          `
          <span class="f-group-left">
            <span class="f-bar" style="background:${escapeHtml(grp.color)}"></span>
            <span>${escapeHtml(grp.name)}</span>
          </span>
          <span style="display:inline-flex;align-items:center;gap:5px;">
            ${selectedInGrp > 0 ? `<span class="cross-badge">${selectedInGrp}</span>` : ""}
            <span class="f-caret">▸</span>
          </span>
          `
        );
        head.addEventListener("click", () => {
          if (state.sidebarExpandedGroups.has(grp.id)) state.sidebarExpandedGroups.delete(grp.id);
          else state.sidebarExpandedGroups.add(grp.id);
          renderSidebar();
        });
        box.appendChild(head);

        if (isExpanded) {
          let body = createEl(doc, "div");
          body.className = "f-group-body";
          for (let tg of grp.tags) {
            let cnt = tagCountMap.get(tg.name) || 0;
            let active = state.selectedTags.has(tg.name);
            let btn = createEl(doc, "button");
            btn.type = "button";
            btn.className = "f-tag-btn" + (active ? " active" : "") + (cnt === 0 && !active ? " is-zero" : "");
            if (tg.description) btn.title = tg.description;
            setHtml(
              btn,
              `
              <span class="f-tag-left">
                <span class="dot" style="background:${escapeHtml(getTagColor(tg.name))}"></span>
                <span class="f-tag-name">${escapeHtml(tg.name)}</span>
              </span>
              <span class="f-tag-cnt">${cnt}</span>
              `
            );
            btn.addEventListener("click", () => {
              if (state.selectedTags.has(tg.name)) state.selectedTags.delete(tg.name);
              else state.selectedTags.add(tg.name);
              renderAll(true);
            });
            btn.addEventListener("mouseenter", () => {
              state.hoverTag = tg.name;
              updateHighlights();
            });
            btn.addEventListener("mouseleave", () => {
              state.hoverTag = null;
              updateHighlights();
            });
            body.appendChild(btn);
          }
          box.appendChild(body);
        }
        list.appendChild(box);
      }
    }

    // ---- Main Views ----
    function renderMainView() {
      let filtered = getFilteredElements();
      let uniquePapers = new Set(filtered.map((e) => e.paperId));
      let statsEl = el("statsBadge");
      if (statsEl) {
        statsEl.textContent = t("canvasStats", { papers: uniquePapers.size, items: filtered.length });
      }

      let emptyState = el("emptyState");
      let canvasVp = el("canvasViewport");
      let matrixVp = el("matrixViewport");

      if (filtered.length === 0) {
        emptyState.classList.remove("hidden");
        el("nodeLayer").replaceChildren();
        el("edgeLayer").replaceChildren();
        el("matrixTableWrap").replaceChildren();
        canvasVp.classList.toggle("hidden", state.mode === "matrix");
        matrixVp.classList.toggle("hidden", state.mode !== "matrix");
        return;
      }
      emptyState.classList.add("hidden");

      if (state.mode === "matrix") {
        canvasVp.classList.add("hidden");
        matrixVp.classList.remove("hidden");
        renderMatrixView(filtered);
        return;
      }

      matrixVp.classList.add("hidden");
      canvasVp.classList.remove("hidden");

      let nodeLayer = el("nodeLayer");
      let edgeLayer = el("edgeLayer");
      nodeLayer.replaceChildren();
      edgeLayer.replaceChildren();

      if (state.mode === "tagTree") {
        renderTagTreeLayout(filtered, nodeLayer, edgeLayer);
      } else {
        renderPaperNetworkLayout(filtered, nodeLayer, edgeLayer);
      }
      updateHighlights();
    }

    // ---- Mode 1: Auto-Layout Tag Mind-Map Tree (Tag -> Paper -> Annotation/Note) ----
    function renderTagTreeLayout(filtered, nodeLayer, edgeLayer) {
      let q = state.search.trim();
      let managedOrder = new Map(state.data.managedTags.map((tg, i) => [tg.name, i]));

      // Decide which tag roots to display
      let groupsMap = new Map(); // tagName -> Map<paperId, Element[]>
      for (let elem of filtered) {
        let tags = elem.tags.filter((tg) => managedOrder.has(tg));
        if (tags.length === 0) continue;
        for (let tg of tags) {
          if (state.selectedTags.size > 0 && state.filterLogic === "OR" && !state.selectedTags.has(tg)) {
            continue;
          }
          if (!groupsMap.has(tg)) groupsMap.set(tg, new Map());
          let pMap = groupsMap.get(tg);
          if (!pMap.has(elem.paperId)) pMap.set(elem.paperId, []);
          pMap.get(elem.paperId).push(elem);
        }
      }

      let groups = [...groupsMap.entries()].sort(
        (a, b) => (managedOrder.get(a[0]) ?? 999) - (managedOrder.get(b[0]) ?? 999)
      );

      // Count how many visible tag roots each paper spans
      let paperOccurrences = new Map();
      for (let [, pMap] of groups) {
        for (let pid of pMap.keys()) {
          paperOccurrences.set(pid, (paperOccurrences.get(pid) || 0) + 1);
        }
      }

      // Smart default: auto-expand annotations when focused (<= 65 items) or user toggled Expand All
      let defaultExpandNotes = state.forceExpandAllNotes || filtered.length <= AUTO_EXPAND_THRESHOLD;

      const COL_TAG_X = 48;
      const TAG_W = 210;
      const TAG_H = 66;

      const COL_PAPER_X = 342;
      const PAPER_W = 270;
      const PAPER_H = 82;

      const COL_ELEM_X = 700;
      const ELEM_W = 320;
      const ELEM_H = 98;

      const ELEM_GAP = 12;
      const PAPER_GAP = 18;
      const GROUP_GAP = 38;

      let cursorY = 48;
      let paperCoordsById = new Map();
      let svgFrag = doc.createDocumentFragment();
      let hasAnyExpandedNote = false;

      function addPath(d, attrs) {
        let p = doc.createElementNS(SVG_NS, "path");
        p.setAttribute("d", d);
        p.setAttribute("fill", "none");
        p.setAttribute("class", "edge-path");
        for (let [k, v] of Object.entries(attrs)) {
          p.setAttribute(k, String(v));
        }
        svgFrag.appendChild(p);
      }

      for (let [tagName, pMap] of groups) {
        let color = getTagColor(tagName);
        let tagCollapsed = state.collapsedTagNodes.has(tagName);
        let papersArr = [...pMap.entries()].sort((a, b) => b[1].length - a[1].length);
        let totalElemsInTag = papersArr.reduce((acc, [, arr]) => acc + arr.length, 0);

        let groupStartY = cursorY;
        let paperCenters = [];

        if (!tagCollapsed) {
          for (let [paperId, elemsArr] of papersArr) {
            let paper = state.paperMap.get(paperId);
            if (!paper) continue;
            let branchKey = `${tagName}::${paperId}`;
            let isExpanded = defaultExpandNotes
              ? !state.expandedPaperKeys.has("collapse:" + branchKey)
              : state.expandedPaperKeys.has(branchKey);

            let blockStartY = cursorY;
            let elemCenters = [];

            if (isExpanded) {
              hasAnyExpandedNote = true;
              for (let elem of elemsArr) {
                let ny = cursorY;
                let nCy = ny + ELEM_H / 2;
                elemCenters.push(nCy);

                let elemEl = createEl(doc, "div");
                let isSel = state.selectedEntity && state.selectedEntity.type === "element" && state.selectedEntity.id === elem.id;
                elemEl.className = "node-card elem-node" + (isSel ? " is-selected" : "");
                elemEl.dataset.entityType = "element";
                elemEl.dataset.elemId = String(elem.id);
                elemEl.dataset.paperId = paperId;
                elemEl.dataset.tags = elem.tags.join("|");
                elemEl.style.left = COL_ELEM_X + "px";
                elemEl.style.top = ny + "px";
                elemEl.style.width = ELEM_W + "px";
                elemEl.style.height = ELEM_H + "px";

                let pills = elem.tags
                  .slice(0, 3)
                  .map(
                    (tg) =>
                      `<span class="mini-tag"><span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span>${escapeHtml(tg)}</span>`
                  )
                  .join("");

                setHtml(
                  elemEl,
                  `
                  <div>
                    <div class="elem-head">
                      ${elem.annotationColor ? `<span class="hl-swatch" style="background:${escapeHtml(elem.annotationColor)}"></span>` : `<span class="dot" style="background:${escapeHtml(color)}"></span>`}
                      <span class="elem-kind ${elem.kind === "note" ? "note" : ""}">${escapeHtml(elem.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
                      ${elem.pageLabel ? `<span>P.${escapeHtml(elem.pageLabel)}</span>` : ""}
                    </div>
                    <div class="elem-preview">${highlightHtml(elem.preview, q)}</div>
                  </div>
                  <div class="elem-tags">${pills}</div>
                  `
                );

                elemEl.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  selectEntity("element", elem.id);
                });
                elemEl.addEventListener("mouseenter", () => {
                  state.hoverPaperId = paperId;
                  updateHighlights();
                });
                elemEl.addEventListener("mouseleave", () => {
                  state.hoverPaperId = null;
                  updateHighlights();
                });
                nodeLayer.appendChild(elemEl);
                cursorY += ELEM_H + ELEM_GAP;
              }
            }

            let blockHeight = isExpanded ? Math.max(PAPER_H, cursorY - ELEM_GAP - blockStartY) : PAPER_H;
            let paperY = blockStartY + (blockHeight - PAPER_H) / 2;
            let paperCy = paperY + PAPER_H / 2;
            paperCenters.push(paperCy);

            if (!paperCoordsById.has(paperId)) paperCoordsById.set(paperId, []);
            paperCoordsById.get(paperId).push({ x: COL_PAPER_X, cy: paperCy });

            let multiCount = paperOccurrences.get(paperId) || 1;
            let isPaperSel = state.selectedEntity && state.selectedEntity.type === "paper" && state.selectedEntity.id === paperId;
            let paperEl = createEl(doc, "div");
            paperEl.className = "node-card paper-node" + (isPaperSel ? " is-selected" : "");
            paperEl.dataset.entityType = "paper";
            paperEl.dataset.paperId = paperId;
            paperEl.dataset.tagGroup = tagName;
            paperEl.style.left = COL_PAPER_X + "px";
            paperEl.style.top = paperY + "px";
            paperEl.style.width = PAPER_W + "px";
            paperEl.style.height = PAPER_H + "px";

            let metaStr = [paper.authors, paper.year].filter(Boolean).join(" · ") || (paper.isVirtual ? t("standaloneNote") : "");
            setHtml(
              paperEl,
              `
              <div class="paper-top">
                <div class="paper-title">${highlightHtml(paper.title, q)}</div>
                ${paper.attachmentID ? `<span class="pdf-chip">PDF</span>` : ""}
              </div>
              <div class="paper-foot">
                <span class="paper-meta">${highlightHtml(metaStr, q)}</span>
                <span class="paper-badges">
                  ${multiCount > 1 ? `<span class="cross-badge">${escapeHtml(t("canvasCrossTag", { count: multiCount }))}</span>` : ""}
                  <button type="button" class="expand-chip" data-toggle-branch="1">${isExpanded ? "▾" : "▸"} ${elemsArr.length}</button>
                </span>
              </div>
              `
            );

            paperEl.addEventListener("click", (ev) => {
              ev.stopPropagation();
              if (ev.target.closest("[data-toggle-branch]")) {
                if (defaultExpandNotes) {
                  let ck = "collapse:" + branchKey;
                  if (state.expandedPaperKeys.has(ck)) state.expandedPaperKeys.delete(ck);
                  else state.expandedPaperKeys.add(ck);
                } else {
                  if (state.expandedPaperKeys.has(branchKey)) state.expandedPaperKeys.delete(branchKey);
                  else state.expandedPaperKeys.add(branchKey);
                }
                renderMainView();
                return;
              }
              selectEntity("paper", paperId);
            });
            paperEl.addEventListener("mouseenter", () => {
              state.hoverPaperId = paperId;
              updateHighlights();
            });
            paperEl.addEventListener("mouseleave", () => {
              state.hoverPaperId = null;
              updateHighlights();
            });
            nodeLayer.appendChild(paperEl);

            // Edges: Paper -> Elements
            for (let nCy of elemCenters) {
              let x1 = COL_PAPER_X + PAPER_W;
              let x2 = COL_ELEM_X;
              let mx = (x1 + x2) / 2;
              addPath(`M ${x1} ${paperCy} C ${mx} ${paperCy}, ${mx} ${nCy}, ${x2} ${nCy}`, {
                "data-edge-type": "tree",
                "data-paper-id": paperId,
                "data-tag": tagName,
                stroke: color,
                "stroke-opacity": "0.36",
                "stroke-width": "1.6"
              });
            }

            cursorY = blockStartY + blockHeight + PAPER_GAP;
          }
          cursorY -= PAPER_GAP;
        } else {
          cursorY += TAG_H;
        }

        let groupHeight = Math.max(TAG_H, cursorY - groupStartY);
        let tagY = groupStartY + (groupHeight - TAG_H) / 2;
        let tagCy = tagY + TAG_H / 2;

        let tagEl = createEl(doc, "div");
        tagEl.className = "node-card tag-node";
        tagEl.dataset.entityType = "tag";
        tagEl.dataset.tag = tagName;
        tagEl.style.left = COL_TAG_X + "px";
        tagEl.style.top = tagY + "px";
        tagEl.style.width = TAG_W + "px";
        tagEl.style.height = TAG_H + "px";
        setHtml(
          tagEl,
          `
          <div class="tag-node-bar" style="background:${escapeHtml(color)}"></div>
          <div class="tag-node-top">
            <span class="tag-node-title"># ${escapeHtml(tagName)}</span>
            <span class="tag-node-toggle">${tagCollapsed ? "+" : "−"}</span>
          </div>
          <div class="tag-node-sub">${escapeHtml(t("canvasTagSub", { papers: papersArr.length, items: totalElemsInTag }))}</div>
          `
        );
        tagEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (state.collapsedTagNodes.has(tagName)) state.collapsedTagNodes.delete(tagName);
          else state.collapsedTagNodes.add(tagName);
          renderMainView();
        });
        tagEl.addEventListener("mouseenter", () => {
          state.hoverTag = tagName;
          updateHighlights();
        });
        tagEl.addEventListener("mouseleave", () => {
          state.hoverTag = null;
          updateHighlights();
        });
        nodeLayer.appendChild(tagEl);

        // Edges: Tag -> Papers
        for (let pCy of paperCenters) {
          let x1 = COL_TAG_X + TAG_W;
          let x2 = COL_PAPER_X;
          let mx = (x1 + x2) / 2;
          addPath(`M ${x1} ${tagCy} C ${mx} ${tagCy}, ${mx} ${pCy}, ${x2} ${pCy}`, {
            "data-edge-type": "tree",
            "data-tag": tagName,
            stroke: color,
            "stroke-opacity": "0.42",
            "stroke-width": "1.9"
          });
        }

        cursorY = groupStartY + groupHeight + GROUP_GAP;
      }

      // Dashed cross-tag links for papers spanning multiple tags
      for (let [paperId, locs] of paperCoordsById.entries()) {
        if (locs.length < 2) continue;
        for (let i = 0; i < locs.length - 1; i++) {
          let a = locs[i];
          let b = locs[i + 1];
          let x = a.x + 12;
          let bowX = a.x - 42;
          addPath(`M ${x} ${a.cy} C ${bowX} ${a.cy}, ${bowX} ${b.cy}, ${x} ${b.cy}`, {
            "data-edge-type": "crossPaper",
            "data-paper-id": paperId,
            stroke: "var(--accent)",
            "stroke-dasharray": "5 4",
            "stroke-opacity": "0.14",
            "stroke-width": "1.6"
          });
        }
      }

      let totalW = (hasAnyExpandedNote ? COL_ELEM_X + ELEM_W : COL_PAPER_X + PAPER_W) + 64;
      let totalH = Math.max(420, cursorY + 32);
      state.bounds = { width: totalW, height: totalH };
      edgeLayer.setAttribute("width", String(totalW));
      edgeLayer.setAttribute("height", String(totalH));
      edgeLayer.appendChild(svgFrag);
    }

    // ---- Mode 2: Paper Network Auto-Grid + Cross-Paper Tag Curves ----
    function renderPaperNetworkLayout(filtered, nodeLayer, edgeLayer) {
      let q = state.search.trim();
      let byPaper = new Map();
      for (let elem of filtered) {
        if (!byPaper.has(elem.paperId)) byPaper.set(elem.paperId, []);
        byPaper.get(elem.paperId).push(elem);
      }

      let entries = [...byPaper.entries()].sort((a, b) => b[1].length - a[1].length);
      const COLS = Math.min(4, Math.max(1, entries.length >= 6 ? 3 : entries.length));
      const CARD_W = 320;
      const COL_GAP = 54;
      const ROW_GAP = 32;
      const START_X = 48;
      const START_Y = 48;
      const DEFAULT_VISIBLE = 6;

      let colHeights = new Array(COLS).fill(START_Y);
      let anchorsByTag = new Map();

      for (let [paperId, elemsArr] of entries) {
        let paper = state.paperMap.get(paperId);
        if (!paper) continue;

        let col = 0;
        for (let c = 1; c < COLS; c++) {
          if (colHeights[c] < colHeights[col]) col = c;
        }
        let x = START_X + col * (CARD_W + COL_GAP);
        let y = colHeights[col];

        let expanded = state.expandedPaperKeys.has("pnet:" + paperId) || elemsArr.length <= DEFAULT_VISIBLE;
        let visibleElems = expanded ? elemsArr : elemsArr.slice(0, DEFAULT_VISIBLE);

        let HEADER_H = 66;
        let ITEM_H = 68;
        let ITEM_GAP = 6;
        let EXTRA_H = !expanded ? 34 : 0;
        let cardH = HEADER_H + 16 + visibleElems.length * ITEM_H + Math.max(0, visibleElems.length - 1) * ITEM_GAP + EXTRA_H;

        let isPaperSel = state.selectedEntity && state.selectedEntity.type === "paper" && state.selectedEntity.id === paperId;
        let cardEl = createEl(doc, "div");
        cardEl.className = "node-card pnet-card" + (isPaperSel ? " is-selected" : "");
        cardEl.dataset.entityType = "paper";
        cardEl.dataset.paperId = paperId;
        cardEl.style.left = x + "px";
        cardEl.style.top = y + "px";
        cardEl.style.width = CARD_W + "px";

        let metaStr = [paper.authors, paper.year].filter(Boolean).join(" · ");
        let headEl = createEl(doc, "div");
        headEl.className = "pnet-head";
        setHtml(
          headEl,
          `
          <div class="paper-top">
            <div class="paper-title">${highlightHtml(paper.title, q)}</div>
            ${paper.attachmentID ? `<span class="pdf-chip">PDF</span>` : ""}
          </div>
          <div class="paper-foot" style="margin-top:4px;">
            <span class="paper-meta">${highlightHtml(metaStr, q)}</span>
            <span>${escapeHtml(t("canvasItemCount", { count: elemsArr.length }))}</span>
          </div>
          `
        );
        headEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          selectEntity("paper", paperId);
        });
        cardEl.appendChild(headEl);

        let bodyEl = createEl(doc, "div");
        bodyEl.className = "pnet-body";

        visibleElems.forEach((elem, idx) => {
          let isSel = state.selectedEntity && state.selectedEntity.type === "element" && state.selectedEntity.id === elem.id;
          let itemEl = createEl(doc, "div");
          itemEl.className = "pnet-item" + (isSel ? " is-selected" : "");
          itemEl.dataset.entityType = "element";
          itemEl.dataset.elemId = String(elem.id);
          itemEl.dataset.paperId = paperId;
          itemEl.dataset.tags = elem.tags.join("|");

          let pills = elem.tags
            .slice(0, 3)
            .map(
              (tg) =>
                `<span class="mini-tag"><span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span>${escapeHtml(tg)}</span>`
            )
            .join("");

          setHtml(
            itemEl,
            `
            <div class="elem-head">
              ${elem.annotationColor ? `<span class="hl-swatch" style="background:${escapeHtml(elem.annotationColor)}"></span>` : ""}
              <span class="elem-kind ${elem.kind === "note" ? "note" : ""}">${escapeHtml(elem.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
              ${elem.pageLabel ? `<span>P.${escapeHtml(elem.pageLabel)}</span>` : ""}
            </div>
            <div class="elem-preview" style="-webkit-line-clamp:1;margin-top:3px;">${highlightHtml(elem.preview, q)}</div>
            <div class="elem-tags" style="margin-top:4px;">${pills}</div>
            `
          );

          itemEl.addEventListener("click", (ev) => {
            ev.stopPropagation();
            selectEntity("element", elem.id);
          });
          itemEl.addEventListener("mouseenter", () => {
            if (elem.tags[0]) {
              state.hoverTag = elem.tags[0];
              updateHighlights();
            }
          });
          itemEl.addEventListener("mouseleave", () => {
            state.hoverTag = null;
            updateHighlights();
          });
          bodyEl.appendChild(itemEl);

          let approxCy = y + HEADER_H + 12 + idx * (ITEM_H + ITEM_GAP) + ITEM_H / 2;
          for (let tg of elem.tags) {
            if (!anchorsByTag.has(tg)) anchorsByTag.set(tg, []);
            anchorsByTag.get(tg).push({ paperId, col, leftX: x, rightX: x + CARD_W, cy: approxCy });
          }
        });

        if (!expanded) {
          let moreBtn = createEl(doc, "button");
          moreBtn.type = "button";
          moreBtn.className = "pnet-more-btn";
          moreBtn.textContent = t("canvasShowMoreItems", { count: elemsArr.length - DEFAULT_VISIBLE });
          moreBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            state.expandedPaperKeys.add("pnet:" + paperId);
            renderMainView();
          });
          bodyEl.appendChild(moreBtn);
        }

        cardEl.appendChild(bodyEl);
        nodeLayer.appendChild(cardEl);
        colHeights[col] = y + cardH + ROW_GAP;
      }

      // Cross-paper Tag relation curves (drawn subtly by default, bright on hover!)
      let svgFrag = doc.createDocumentFragment();
      for (let [tagName, anchors] of anchorsByTag.entries()) {
        // Keep one representative anchor per paper so links stay crisp & readable
        let perPaper = new Map();
        for (let a of anchors) {
          if (!perPaper.has(a.paperId)) perPaper.set(a.paperId, a);
        }
        let uniq = [...perPaper.values()].sort((a, b) => a.col - b.col || a.cy - b.cy);
        if (uniq.length < 2) continue;
        let color = getTagColor(tagName);
        for (let i = 0; i < uniq.length - 1; i++) {
          let a = uniq[i];
          let b = uniq[i + 1];
          let x1 = a.col < b.col ? a.rightX : a.leftX;
          let x2 = a.col < b.col ? b.leftX : b.rightX;
          let mx = (x1 + x2) / 2;
          let offset = a.col === b.col ? -34 : 0;
          let p = doc.createElementNS(SVG_NS, "path");
          p.setAttribute("class", "edge-path");
          p.setAttribute("data-edge-type", "tagNet");
          p.setAttribute("data-tag", tagName);
          p.setAttribute("d", `M ${x1} ${a.cy} C ${mx + offset} ${a.cy}, ${mx + offset} ${b.cy}, ${x2} ${b.cy}`);
          p.setAttribute("fill", "none");
          p.setAttribute("stroke", color);
          p.setAttribute("stroke-opacity", "0.18");
          p.setAttribute("stroke-width", "1.8");
          svgFrag.appendChild(p);
        }
      }

      let totalW = START_X + COLS * CARD_W + (COLS - 1) * COL_GAP + 56;
      let totalH = Math.max(...colHeights, 420) + 32;
      state.bounds = { width: totalW, height: totalH };
      edgeLayer.setAttribute("width", String(totalW));
      edgeLayer.setAttribute("height", String(totalH));
      edgeLayer.appendChild(svgFrag);
    }

    // ---- Mode 3: Orthogonal Comparison Matrix ----
    function renderMatrixView(filtered) {
      for (let b of shadow.querySelectorAll(".m-preset")) {
        b.classList.toggle("active", b.dataset.preset === state.matrixPreset);
      }

      let wrap = el("matrixTableWrap");
      wrap.replaceChildren();
      let q = state.search.trim();

      let groups = host.store.getGroupedTags().filter((g) => g.tags.length > 0);
      let rows = [];
      let cols = [];

      if (state.matrixPreset === "hw_x_tech" && groups.length >= 2) {
        // Use the last group (e.g. GPU Hardware Platforms: Mali/Adreno/NVIDIA/AMD) as rows,
        // and all other groups' tags as columns (filtered to non-empty columns!)
        let rowGroup = groups[groups.length - 1];
        let colTagsAll = groups.slice(0, -1).flatMap((g) => g.tags);

        let rowCandidates = rowGroup.tags.map((tg) => ({
          id: tg.name,
          label: tg.name,
          color: getTagColor(tg.name),
          match: (elem) => elem.tags.includes(tg.name)
        }));
        rows = rowCandidates.filter((r) => filtered.some(r.match));

        let colCandidates = colTagsAll.map((tg) => ({
          id: tg.name,
          label: tg.name,
          color: getTagColor(tg.name),
          match: (elem) => elem.tags.includes(tg.name)
        }));
        cols = colCandidates.filter((c) => rows.some((r) => filtered.some((e) => r.match(e) && c.match(e))));

        el("matrixHint").textContent = t("canvasMatrixHwHint", {
          rowGroup: rowGroup.name,
          rows: rows.length,
          cols: cols.length
        });
      } else {
        // Paper x Tag Matrix
        let paperCount = new Map();
        let activeTagSet = new Set();
        for (let elem of filtered) {
          paperCount.set(elem.paperId, (paperCount.get(elem.paperId) || 0) + 1);
          for (let tg of elem.tags) {
            if (state.tagColorMap.has(tg)) activeTagSet.add(tg);
          }
        }
        rows = [...paperCount.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([pid]) => {
            let p = state.paperMap.get(pid);
            return {
              id: pid,
              label: p ? p.title : pid,
              sub: p ? [p.authors, p.year].filter(Boolean).join(" · ") : "",
              color: null,
              match: (elem) => elem.paperId === pid
            };
          });
        cols = state.data.managedTags
          .filter((tg) => activeTagSet.has(tg.name))
          .filter((tg) => state.selectedTags.size === 0 || state.filterLogic === "AND" || state.selectedTags.has(tg.name))
          .map((tg) => ({
            id: tg.name,
            label: tg.name,
            color: tg.resolvedColor,
            match: (elem) => elem.tags.includes(tg.name)
          }));

        el("matrixHint").textContent = t("canvasMatrixPaperHint", {
          rows: rows.length,
          cols: cols.length
        });
      }

      if (rows.length === 0 || cols.length === 0) {
        setHtml(
          wrap,
          `<div class="empty-card" style="margin:36px auto;"><h3>${escapeHtml(t("canvasMatrixEmptyTitle"))}</h3><p>${escapeHtml(t("canvasMatrixEmptyDesc"))}</p></div>`
        );
        return;
      }

      let table = createEl(doc, "table");
      table.className = "matrix-table";

      let thead = createEl(doc, "thead");
      let headRow = createEl(doc, "tr");
      let corner = createEl(doc, "th");
      corner.className = "corner-cell";
      corner.textContent = state.matrixPreset === "hw_x_tech" ? t("canvasMatrixCornerHw") : t("canvasMatrixCornerPaper");
      headRow.appendChild(corner);

      for (let col of cols) {
        let th = createEl(doc, "th");
        setHtml(
          th,
          `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="dot" style="background:${escapeHtml(col.color)}"></span><span>${escapeHtml(col.label)}</span></span>`
        );
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      let tbody = createEl(doc, "tbody");
      for (let row of rows) {
        let tr = createEl(doc, "tr");
        let rTd = createEl(doc, "td");
        rTd.className = "row-header";
        setHtml(
          rTd,
          row.color
            ? `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="dot" style="background:${escapeHtml(row.color)}"></span><span>${escapeHtml(row.label)}</span></span>`
            : `<div>${escapeHtml(row.label)}</div>${row.sub ? `<div style="font-size:11px;font-weight:400;color:var(--text-secondary);margin-top:2px;">${escapeHtml(row.sub)}</div>` : ""}`
        );
        tr.appendChild(rTd);

        for (let col of cols) {
          let td = createEl(doc, "td");
          let matches = filtered.filter((e) => row.match(e) && col.match(e));
          if (matches.length === 0) {
            setHtml(td, `<span class="m-empty-dot">—</span>`);
          } else {
            let listDiv = createEl(doc, "div");
            listDiv.className = "m-cell-list";
            let showItems = matches.slice(0, 6);
            for (let elem of showItems) {
              let p = state.paperMap.get(elem.paperId);
              let chip = createEl(doc, "div");
              let isSel = state.selectedEntity && state.selectedEntity.type === "element" && state.selectedEntity.id === elem.id;
              chip.className = "m-chip" + (isSel ? " is-selected" : "");
              setHtml(
                chip,
                `
                <div class="m-chip-meta">${elem.pageLabel ? `P.${escapeHtml(elem.pageLabel)} · ` : ""}${escapeHtml(p ? p.title : "")}</div>
                <div class="m-chip-text">${highlightHtml(elem.preview, q)}</div>
                `
              );
              chip.addEventListener("click", () => selectEntity("element", elem.id));
              listDiv.appendChild(chip);
            }
            if (matches.length > showItems.length) {
              let more = createEl(doc, "div");
              more.style.cssText = "font-size:11px;color:var(--text-secondary);padding:2px 4px;";
              more.textContent = `+ ${matches.length - showItems.length}`;
              listDiv.appendChild(more);
            }
            td.appendChild(listDiv);
          }
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
    }

    // ---- Hover & Focus Highlighting ----
    function updateHighlights() {
      if (state.mode === "matrix") return;
      let hp = state.hoverPaperId;
      let ht = state.hoverTag;

      for (let node of shadow.querySelectorAll("#nodeLayer [data-entity-type]")) {
        let type = node.dataset.entityType;
        let dim = false;
        if (hp) {
          if ((type === "paper" || type === "element") && node.dataset.paperId !== hp) dim = true;
        } else if (ht) {
          if (type === "tag" && node.dataset.tag !== ht) dim = true;
          if (type === "element" && !(node.dataset.tags || "").split("|").includes(ht)) dim = true;
          if (type === "paper" && node.dataset.tagGroup && node.dataset.tagGroup !== ht) dim = true;
        }
        node.style.opacity = dim ? "0.28" : "1";
      }

      for (let path of shadow.querySelectorAll("#edgeLayer .edge-path")) {
        let edgeType = path.dataset.edgeType;
        if (edgeType === "crossPaper") {
          let active = hp && path.dataset.paperId === hp;
          path.setAttribute("stroke-opacity", active ? "0.92" : "0.14");
          path.setAttribute("stroke-width", active ? "2.6" : "1.5");
        } else if (edgeType === "tagNet") {
          let active = ht && path.dataset.tag === ht;
          path.setAttribute("stroke-opacity", ht ? (active ? "0.92" : "0.05") : "0.18");
          path.setAttribute("stroke-width", active ? "2.8" : "1.8");
        } else {
          let active = false;
          let muted = false;
          if (hp) {
            active = path.dataset.paperId === hp;
            muted = !active;
          } else if (ht) {
            active = path.dataset.tag === ht;
            muted = !active;
          }
          path.setAttribute("stroke-opacity", active ? "0.86" : (muted ? "0.1" : "0.38"));
          path.setAttribute("stroke-width", active ? "2.4" : "1.7");
        }
      }
    }

    // ---- Detail Drawer (with Controlled Dropdown Tagging!) ----
    function selectEntity(type, id) {
      state.selectedEntity = { type, id };
      state.drawerDropdownOpen = false;
      renderMainView();
      renderDrawer();
    }

    function renderDrawer() {
      let drawer = el("detailDrawer");
      let body = el("drawerBody");
      if (!state.selectedEntity || !state.data) {
        drawer.classList.add("hidden");
        return;
      }

      drawer.classList.remove("hidden");

      if (state.selectedEntity.type === "element") {
        let elem = state.data.elements.find((e) => e.id === state.selectedEntity.id);
        if (!elem) {
          drawer.classList.add("hidden");
          return;
        }
        let paper = state.paperMap.get(elem.paperId);
        el("drawerTitle").textContent = elem.kind === "annotation" ? t("canvasDrawerAnnTitle") : t("canvasDrawerNoteTitle");

        let pillsHtml = elem.tags.length
          ? elem.tags
              .map(
                (tg) => `
                <span class="d-pill">
                  <span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span>
                  <span>${escapeHtml(tg)}</span>
                  <button type="button" class="d-pill-x" data-rm-tag="${escapeHtml(tg)}">×</button>
                </span>`
              )
              .join("")
          : `<span style="font-size:11.5px;color:var(--text-secondary)">${escapeHtml(t("tbEmptyHint"))}</span>`;

        setHtml(
          body,
          `
          <div class="d-section">
            <div class="d-paper-box">
              <div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);">
                ${elem.annotationColor ? `<span class="hl-swatch" style="background:${escapeHtml(elem.annotationColor)}"></span>` : ""}
                <span class="elem-kind ${elem.kind === "note" ? "note" : ""}">${escapeHtml(elem.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
                ${elem.pageLabel ? `<span>P.${escapeHtml(elem.pageLabel)}</span>` : ""}
              </div>
              <div class="d-paper-title">${escapeHtml(paper ? paper.title : "")}</div>
              ${paper && (paper.authors || paper.year) ? `<div class="d-paper-meta">${escapeHtml([paper.authors, paper.year].filter(Boolean).join(" · "))}</div>` : ""}
            </div>
          </div>

          <div class="d-actions">
            <button id="btnDrawerOpenTarget" type="button" class="btn primary">${escapeHtml(elem.kind === "annotation" ? t("canvasJumpPdf") : t("canvasOpenNote"))}</button>
            ${paper && !paper.isVirtual ? `<button id="btnDrawerLocatePaper" type="button" class="btn secondary">${escapeHtml(t("canvasLocatePaper"))}</button>` : ""}
          </div>

          ${
            elem.comment
              ? `<div class="d-section"><span class="d-label">${escapeHtml(t("canvasCommentLabel"))}</span><div class="d-comment">${escapeHtml(elem.comment)}</div></div>`
              : ""
          }
          ${
            elem.quotedText
              ? `<div class="d-section"><span class="d-label">${escapeHtml(t("canvasQuoteLabel"))}</span><div class="d-quote" style="border-left-color:${escapeHtml(elem.annotationColor || "var(--accent)")}">${escapeHtml(elem.quotedText)}</div></div>`
              : ""
          }
          ${
            elem.noteText
              ? `<div class="d-section"><span class="d-label">${escapeHtml(t("canvasNoteBodyLabel"))}</span><div class="d-comment">${escapeHtml(elem.noteText)}</div></div>`
              : ""
          }

          <div class="d-section">
            <span class="d-label">${escapeHtml(t("canvasTagManageLabel"))}</span>
            <div class="d-pills">${pillsHtml}</div>
            <button id="btnDrawerTagDrop" type="button" class="d-dropdown-trigger">
              <span>${escapeHtml(state.drawerDropdownOpen ? t("tbTriggerCollapse", { count: elem.tags.length }) : t("tbTriggerExpand", { total: state.data.managedTags.length }))}</span>
              <span>${state.drawerDropdownOpen ? "▴" : "▾"}</span>
            </button>
            <div id="drawerTagMenu" class="d-dropdown-menu ${state.drawerDropdownOpen ? "" : "hidden"}"></div>
          </div>
          `
        );

        el("btnDrawerOpenTarget")?.addEventListener("click", () => {
          host.openItem({
            id: elem.id,
            key: elem.key,
            kind: elem.kind,
            attachmentID: elem.attachmentID,
            parentID: paper ? paper.rawId : null
          });
        });

        el("btnDrawerLocatePaper")?.addEventListener("click", () => {
          if (paper && paper.rawId) host.locatePaper(paper.rawId);
        });

        for (let rmBtn of body.querySelectorAll("[data-rm-tag]")) {
          rmBtn.addEventListener("click", async () => {
            await host.store.toggleItemTag(elem.id, rmBtn.dataset.rmTag);
            await refreshData(false);
          });
        }

        el("btnDrawerTagDrop")?.addEventListener("click", () => {
          state.drawerDropdownOpen = !state.drawerDropdownOpen;
          renderDrawer();
        });

        if (state.drawerDropdownOpen) {
          let menu = el("drawerTagMenu");
          let grouped = host.store.getGroupedTags().filter((g) => g.tags.length > 0);
          let currentSet = new Set(elem.tags);

          for (let grp of grouped) {
            let isExp = state.drawerExpandedGroups.has(grp.id);
            let selCnt = grp.tags.filter((tg) => currentSet.has(tg.name)).length;
            let gh = createEl(doc, "button");
            gh.type = "button";
            gh.className = "d-grp-head";
            setHtml(
              gh,
              `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="f-bar" style="background:${escapeHtml(grp.color)}"></span><span>${escapeHtml(grp.name)}</span></span><span style="font-size:11px;color:var(--text-secondary)">${selCnt ? selCnt + "/" : ""}${grp.tags.length} ${isExp ? "▾" : "▸"}</span>`
            );
            gh.addEventListener("click", () => {
              if (state.drawerExpandedGroups.has(grp.id)) state.drawerExpandedGroups.delete(grp.id);
              else state.drawerExpandedGroups.add(grp.id);
              renderDrawer();
            });
            menu.appendChild(gh);

            if (isExp) {
              for (let tg of grp.tags) {
                let checked = currentSet.has(tg.name);
                let opt = createEl(doc, "button");
                opt.type = "button";
                opt.className = "d-opt" + (checked ? " selected" : "");
                setHtml(
                  opt,
                  `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="dot" style="background:${escapeHtml(getTagColor(tg.name))}"></span><span>${escapeHtml(tg.name)}</span></span><span>${checked ? "✓" : ""}</span>`
                );
                opt.addEventListener("click", async () => {
                  await host.store.toggleItemTag(elem.id, tg.name);
                  await refreshData(false);
                });
                menu.appendChild(opt);
              }
            }
          }
        }
      } else {
        // Paper Detail
        let paper = state.paperMap.get(state.selectedEntity.id);
        if (!paper) {
          drawer.classList.add("hidden");
          return;
        }
        let paperElems = getFilteredElements().filter((e) => e.paperId === paper.id);
        el("drawerTitle").textContent = t("canvasDrawerPaperTitle");

        setHtml(
          body,
          `
          <div class="d-section">
            <div class="d-paper-box">
              <div class="d-paper-title">${escapeHtml(paper.title)}</div>
              ${paper.authors || paper.year ? `<div class="d-paper-meta">${escapeHtml([paper.authors, paper.year].filter(Boolean).join(" · "))}</div>` : ""}
            </div>
          </div>
          <div class="d-actions">
            ${paper.attachmentID ? `<button id="btnPaperOpenPdf" type="button" class="btn primary">${escapeHtml(t("canvasOpenPdf"))}</button>` : ""}
            ${!paper.isVirtual && paper.rawId ? `<button id="btnPaperLocate" type="button" class="btn secondary">${escapeHtml(t("canvasLocatePaper"))}</button>` : ""}
          </div>
          <div class="d-section">
            <span class="d-label">${escapeHtml(t("linkedItemsLabel", { count: paperElems.length }))}</span>
            <div id="paperElemList" style="display:flex;flex-direction:column;gap:7px;"></div>
          </div>
          `
        );

        el("btnPaperOpenPdf")?.addEventListener("click", () => {
          host.openPdf(paper.attachmentID);
        });
        el("btnPaperLocate")?.addEventListener("click", () => {
          host.locatePaper(paper.rawId);
        });

        let listWrap = el("paperElemList");
        for (let elem of paperElems) {
          let card = createEl(doc, "div");
          card.className = "d-linked-card";
          let pills = elem.tags
            .map(
              (tg) =>
                `<span class="mini-tag"><span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span>${escapeHtml(tg)}</span>`
            )
            .join("");
          setHtml(
            card,
            `
            <div class="elem-head">
              ${elem.annotationColor ? `<span class="hl-swatch" style="background:${escapeHtml(elem.annotationColor)}"></span>` : ""}
              <span class="elem-kind ${elem.kind === "note" ? "note" : ""}">${escapeHtml(elem.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
              ${elem.pageLabel ? `<span>P.${escapeHtml(elem.pageLabel)}</span>` : ""}
            </div>
            <div class="elem-preview" style="margin-top:4px;">${escapeHtml(elem.preview)}</div>
            <div class="elem-tags" style="margin-top:5px;flex-wrap:wrap;">${pills}</div>
            `
          );
          card.addEventListener("click", () => selectEntity("element", elem.id));
          listWrap.appendChild(card);
        }
      }
    }

    // ---- Pan & Zoom (View-Only, Zero Node Dragging) ----
    let viewport = el("canvasViewport");
    let stage = el("canvasStage");

    function applyTransform() {
      stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
      let zr = el("zoomReadout");
      if (zr) zr.textContent = `${Math.round(state.scale * 100)}%`;
    }

    function fitView() {
      let rect = viewport.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      let bw = state.bounds.width;
      let bh = state.bounds.height;
      let pad = 28;
      let sx = (rect.width - pad * 2) / bw;
      let sy = (rect.height - pad * 2) / bh;
      // Keep text comfortably readable when height is very tall (don't zoom down to 0.08!)
      state.scale = Math.max(0.55, Math.min(1.05, Math.min(sx, sy)));
      state.panX = bw * state.scale < rect.width ? (rect.width - bw * state.scale) / 2 : pad;
      state.panY = bh * state.scale < rect.height ? (rect.height - bh * state.scale) / 2 : pad;
      applyTransform();
    }

    let isPanning = false;
    let panStartX = 0;
    let panStartY = 0;

    viewport.addEventListener("pointerdown", (ev) => {
      if (ev.target.closest(".node-card") || ev.target.closest(".zoom-controls")) return;
      isPanning = true;
      panStartX = ev.clientX - state.panX;
      panStartY = ev.clientY - state.panY;
      try {
        viewport.setPointerCapture(ev.pointerId);
      } catch (_e) {}
    });

    viewport.addEventListener("pointermove", (ev) => {
      if (!isPanning) return;
      state.panX = ev.clientX - panStartX;
      state.panY = ev.clientY - panStartY;
      applyTransform();
    });

    viewport.addEventListener("pointerup", () => {
      isPanning = false;
    });

    viewport.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        let rect = viewport.getBoundingClientRect();
        let mx = ev.clientX - rect.left;
        let my = ev.clientY - rect.top;
        let factor = ev.deltaY < 0 ? 1.1 : 0.9;
        let nextScale = Math.max(0.3, Math.min(1.85, state.scale * factor));
        let ratio = nextScale / state.scale;
        state.panX = mx - (mx - state.panX) * ratio;
        state.panY = my - (my - state.panY) * ratio;
        state.scale = nextScale;
        applyTransform();
      },
      { passive: false }
    );

    viewport.addEventListener("click", (ev) => {
      if (!ev.target.closest(".node-card") && !ev.target.closest(".zoom-controls") && state.selectedEntity) {
        state.selectedEntity = null;
        renderMainView();
        renderDrawer();
      }
    });

    // ---- Event Wiring ----
    el("collectionSelect")?.addEventListener("change", (ev) => {
      state.collectionId = ev.target.value;
      renderAll(true);
    });

    el("searchInput")?.addEventListener("input", (ev) => {
      state.search = ev.target.value;
      el("btnClearSearch")?.classList.toggle("hidden", !state.search);
      renderSidebar();
      renderMainView();
    });

    el("btnClearSearch")?.addEventListener("click", () => {
      state.search = "";
      if (el("searchInput")) el("searchInput").value = "";
      el("btnClearSearch")?.classList.add("hidden");
      renderAll(true);
    });

    for (let btn of shadow.querySelectorAll(".seg-btn")) {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        renderToolbar();
        renderMainView();
        if (state.mode !== "matrix") win.requestAnimationFrame(() => fitView());
      });
    }

    for (let btn of shadow.querySelectorAll(".m-preset")) {
      btn.addEventListener("click", () => {
        state.matrixPreset = btn.dataset.preset;
        renderMainView();
      });
    }

    el("btnLogicOr")?.addEventListener("click", () => {
      state.filterLogic = "OR";
      renderAll(true);
    });
    el("btnLogicAnd")?.addEventListener("click", () => {
      state.filterLogic = "AND";
      renderAll(true);
    });

    for (let pill of shadow.querySelectorAll(".kind-pill")) {
      pill.addEventListener("click", () => {
        state.kind = pill.dataset.kind;
        renderAll(true);
      });
    }

    el("btnToggleExpandAll")?.addEventListener("click", () => {
      state.forceExpandAllNotes = !state.forceExpandAllNotes;
      state.expandedPaperKeys.clear();
      renderToolbar();
      renderMainView();
      win.requestAnimationFrame(() => fitView());
    });

    const resetFilters = () => {
      state.collectionId = "all";
      state.kind = "all";
      state.search = "";
      if (el("searchInput")) el("searchInput").value = "";
      el("btnClearSearch")?.classList.add("hidden");
      state.selectedTags.clear();
      state.collapsedTagNodes.clear();
      state.expandedPaperKeys.clear();
      state.forceExpandAllNotes = false;
      renderAll(true);
    };

    el("btnResetFilters")?.addEventListener("click", resetFilters);
    el("btnEmptyReset")?.addEventListener("click", resetFilters);
    el("btnFitTop")?.addEventListener("click", fitView);
    el("btnFitBottom")?.addEventListener("click", fitView);
    el("btnZoomIn")?.addEventListener("click", () => {
      state.scale = Math.min(1.85, state.scale * 1.15);
      applyTransform();
    });
    el("btnZoomOut")?.addEventListener("click", () => {
      state.scale = Math.max(0.3, state.scale / 1.15);
      applyTransform();
    });
    el("btnRefresh")?.addEventListener("click", () => {
      refreshData(false).then(() => showToast(t("toastRefreshed")));
    });
    el("btnOpenTagManager")?.addEventListener("click", () => {
      if (typeof host.openTagManager === "function") host.openTagManager();
    });
    el("btnCloseDrawer")?.addEventListener("click", () => {
      state.selectedEntity = null;
      renderMainView();
      renderDrawer();
    });

    unsubscribeStore = host.store.subscribe(() => {
      refreshData(false);
    });

    if (host.i18n) {
      unsubscribeLocale = host.i18n.subscribe(() => {
        if (!destroyed) renderAll(false);
      });
    }

    if (host.Zotero && host.Zotero.Notifier) {
      notifierID = host.Zotero.Notifier.registerObserver(
        {
          notify: () => {
            win.clearTimeout(refreshTimer);
            refreshTimer = win.setTimeout(() => refreshData(false), 350);
          }
        },
        ["item-tag", "item"],
        "notemap-canvas-map"
      );
    }

    applyStaticI18n();
    refreshData(true);

    return {
      setCollectionScope(collectionId) {
        state.collectionId = collectionId ? String(collectionId) : "all";
        renderAll(true);
      },
      destroy() {
        destroyed = true;
        win.clearTimeout(refreshTimer);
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
