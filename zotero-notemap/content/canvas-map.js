/* global Zotero, ChromeUtils */
"use strict";

var NoteMapCanvasView = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const MAX_CARD_TAGS = 3;
  const COVER_TARGET_WIDTH = 440;
  const COVER_CONCURRENCY = 2;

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

  function createCoverManager(win, doc, ZoteroRef) {
    const IOUtilsRef = win.IOUtils || (typeof IOUtils !== "undefined" ? IOUtils : null);
    const PathUtilsRef = win.PathUtils || (typeof PathUtils !== "undefined" ? PathUtils : null);

    let pdfjsPromise = null;
    let rawWorker = null;
    let sharedPdfWorker = null;
    let cacheDirReady = null;
    let disposed = false;

    // attachmentID -> { status: 'ready' | 'none', url: string | null }
    const memoryCache = new Map();
    const inFlight = new Map();
    const queue = [];
    let running = 0;

    async function ensureCacheDir() {
      if (!IOUtilsRef || !PathUtilsRef || !PathUtilsRef.profileDir) return null;
      if (!cacheDirReady) {
        let dir = PathUtilsRef.join(PathUtilsRef.profileDir, "notemap-covers");
        cacheDirReady = IOUtilsRef.makeDirectory(dir, { ignoreExisting: true })
          .then(() => dir)
          .catch(() => null);
      }
      return cacheDirReady;
    }

    async function loadPdfJs() {
      if (!pdfjsPromise) {
        pdfjsPromise = (async () => {
          let mod = null;
          try {
            mod = ChromeUtils.importESModule("resource://zotero/reader/pdf/build/pdf.mjs", { global: "current" });
          } catch (_e1) {
            try {
              mod = await win.Function("u", "return import(u)")("resource://zotero/reader/pdf/build/pdf.mjs");
            } catch (_e2) {
              mod = null;
            }
          }
          if (!mod || typeof mod.getDocument !== "function") return null;

          if (!sharedPdfWorker) {
            try {
              rawWorker = new win.Worker("resource://zotero/reader/pdf/build/pdf.worker.mjs", { type: "module" });
              sharedPdfWorker = new mod.PDFWorker({ port: rawWorker, verbosity: 0 });
            } catch (_e3) {
              mod.GlobalWorkerOptions.workerSrc = "resource://zotero/reader/pdf/build/pdf.worker.mjs";
              sharedPdfWorker = null;
            }
          }
          return mod;
        })();
      }
      return pdfjsPromise;
    }

    function runQueue() {
      while (!disposed && running < COVER_CONCURRENCY && queue.length > 0) {
        let task = queue.shift();
        running++;
        task()
          .catch(() => {})
          .finally(() => {
            running--;
            runQueue();
          });
      }
    }

    function enqueue(fn) {
      return new Promise((resolve) => {
        queue.push(async () => {
          try {
            resolve(await fn());
          } catch (_e) {
            resolve(null);
          }
        });
        runQueue();
      });
    }

    async function resolveAttachmentItem(paper) {
      if (!paper || !ZoteroRef || !ZoteroRef.Items) return null;
      if (paper.attachmentID) {
        let att = ZoteroRef.Items.get(paper.attachmentID);
        if (att && !att.deleted) return att;
      }
      if (!paper.isVirtual && paper.rawId) {
        let parent = ZoteroRef.Items.get(paper.rawId);
        if (parent && !parent.deleted && typeof parent.getBestAttachment === "function") {
          try {
            let best = await parent.getBestAttachment();
            if (best && !best.deleted && best.attachmentContentType === "application/pdf") {
              paper.attachmentID = best.id;
              return best;
            }
          } catch (_e) {}
        }
      }
      return null;
    }

    async function renderCoverForPaper(paper) {
      if (disposed || !paper) return null;
      let att = await resolveAttachmentItem(paper);
      if (!att || att.attachmentContentType !== "application/pdf") return null;

      let cacheKey = String(att.id);
      let cached = memoryCache.get(cacheKey);
      if (cached) return cached.url;

      // 1. Check disk cache first (instant!)
      let cacheDir = await ensureCacheDir();
      let cachePath = cacheDir && att.key ? PathUtilsRef.join(cacheDir, `${att.key}.jpg`) : null;
      if (cachePath && IOUtilsRef) {
        try {
          if (await IOUtilsRef.exists(cachePath)) {
            let bytes = await IOUtilsRef.read(cachePath);
            if (bytes && bytes.length > 100) {
              let blob = new win.Blob([bytes], { type: "image/jpeg" });
              let url = win.URL.createObjectURL(blob);
              memoryCache.set(cacheKey, { status: "ready", url });
              return url;
            }
          }
        } catch (_e) {}
      }

      // 2. Locate local PDF file
      let filePath = null;
      try {
        filePath = await att.getFilePathAsync();
      } catch (_e) {}
      if (!filePath || !IOUtilsRef) {
        memoryCache.set(cacheKey, { status: "none", url: null });
        return null;
      }

      let exists = false;
      try {
        exists = await IOUtilsRef.exists(filePath);
      } catch (_e) {}
      if (!exists) {
        memoryCache.set(cacheKey, { status: "none", url: null });
        return null;
      }

      // 3. Render page 1 via Zotero's built-in PDF.js
      let pdfjs = await loadPdfJs();
      if (!pdfjs || disposed) return null;

      let pdfDoc = null;
      let page = null;
      try {
        let pdfBytes = await IOUtilsRef.read(filePath);
        if (disposed || !pdfBytes || pdfBytes.length === 0) return null;

        let loadingTask = pdfjs.getDocument({
          data: pdfBytes,
          worker: sharedPdfWorker || undefined,
          ownerDocument: doc,
          cMapUrl: "resource://zotero/reader/pdf/web/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "resource://zotero/reader/pdf/web/standard_fonts/",
          disableAutoFetch: true,
          disableStream: true,
          verbosity: 0
        });
        pdfDoc = await loadingTask.promise;
        if (disposed) return null;

        page = await pdfDoc.getPage(1);
        let baseVp = page.getViewport({ scale: 1 });
        let scale = Math.min(2.0, COVER_TARGET_WIDTH / Math.max(1, baseVp.width));
        let viewport = page.getViewport({ scale });

        // Cap rendered height to avoid wasting memory on ultra-tall pages
        let canvasW = Math.max(1, Math.round(viewport.width));
        let canvasH = Math.max(1, Math.min(Math.round(viewport.height), Math.round(canvasW * 1.45)));

        let canvas = createEl(doc, "canvas");
        canvas.width = canvasW;
        canvas.height = canvasH;
        let ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvasW, canvasH);

        await page.render({ canvasContext: ctx, viewport }).promise;
        if (disposed) return null;

        let blob = await new Promise((resolve) => {
          canvas.toBlob((b) => resolve(b), "image/jpeg", 0.82);
        });
        canvas.width = 0;
        canvas.height = 0;

        if (!blob) {
          memoryCache.set(cacheKey, { status: "none", url: null });
          return null;
        }

        if (cachePath && IOUtilsRef) {
          try {
            let buf = await blob.arrayBuffer();
            await IOUtilsRef.write(cachePath, new Uint8Array(buf));
          } catch (_e) {}
        }

        let url = win.URL.createObjectURL(blob);
        memoryCache.set(cacheKey, { status: "ready", url });
        return url;
      } catch (e) {
        if (ZoteroRef && ZoteroRef.debug) {
          ZoteroRef.debug(`[NoteMap] Cover render failed for ${att.key}: ${e && e.message ? e.message : e}`);
        }
        memoryCache.set(cacheKey, { status: "none", url: null });
        return null;
      } finally {
        try {
          if (page) page.cleanup();
        } catch (_e) {}
        try {
          if (pdfDoc) await pdfDoc.destroy();
        } catch (_e) {}
      }
    }

    function getCachedUrl(paper) {
      if (!paper || !paper.attachmentID) return undefined;
      let hit = memoryCache.get(String(paper.attachmentID));
      return hit ? hit.url : undefined; // undefined = not tried yet; null = tried & unavailable
    }

    function requestCover(paper) {
      if (disposed || !paper) return Promise.resolve(null);
      let key = paper.attachmentID ? String(paper.attachmentID) : `paper:${paper.id}`;
      if (paper.attachmentID) {
        let hit = memoryCache.get(String(paper.attachmentID));
        if (hit) return Promise.resolve(hit.url);
      }
      if (inFlight.has(key)) return inFlight.get(key);

      let p = enqueue(() => renderCoverForPaper(paper)).finally(() => {
        inFlight.delete(key);
      });
      inFlight.set(key, p);
      return p;
    }

    function destroy() {
      disposed = true;
      queue.length = 0;
      for (let entry of memoryCache.values()) {
        if (entry && entry.url) {
          try {
            win.URL.revokeObjectURL(entry.url);
          } catch (_e) {}
        }
      }
      memoryCache.clear();
      try {
        if (sharedPdfWorker) sharedPdfWorker.destroy();
      } catch (_e) {}
      try {
        if (rawWorker) rawWorker.terminate();
      } catch (_e) {}
      sharedPdfWorker = null;
      rawWorker = null;
    }

    return { getCachedUrl, requestCover, destroy };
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

    const coverMgr = createCoverManager(win, doc, host.Zotero);
    let coverObserver = null;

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
      sortBy: "count", // 'count' | 'title' | 'year'
      selectedTags: new Set(),
      filterLogic: "OR", // 'OR' | 'AND'
      sidebarExpandedGroups: new Set(),
      activePaperId: null, // null = compact PDF card grid; string = opened PDF detail view
      detailTagFilter: null,
      openTagEditorElemId: null,
      editorExpandedGroups: new Set(),
      savedGridScrollTop: 0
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

    function applyCoverToBox(coverBox, url) {
      if (!coverBox || !coverBox.isConnected) return;
      coverBox.classList.remove("is-loading");
      if (!url) return;
      let placeholder = coverBox.querySelector(".pdf-cover-placeholder");
      if (placeholder) placeholder.remove();
      let img = coverBox.querySelector(".pdf-cover-img");
      if (!img) {
        img = createEl(doc, "img");
        img.className = "pdf-cover-img";
        img.alt = "";
        coverBox.insertBefore(img, coverBox.firstChild);
      }
      img.onload = () => img.classList.add("loaded");
      img.src = url;
      if (img.complete) img.classList.add("loaded");
    }

    function resetCoverObserver() {
      if (coverObserver) {
        coverObserver.disconnect();
        coverObserver = null;
      }
      let scrollRoot = el("cardsScroll");
      if (!scrollRoot || typeof win.IntersectionObserver !== "function") return;
      coverObserver = new win.IntersectionObserver(
        (entries) => {
          for (let entry of entries) {
            if (!entry.isIntersecting) continue;
            let box = entry.target;
            coverObserver?.unobserve(box);
            let pid = box.dataset.paperId;
            let paper = state.paperMap.get(pid);
            if (!paper) continue;
            coverMgr.requestCover(paper).then((url) => {
              if (!destroyed) applyCoverToBox(box, url);
            });
          }
        },
        { root: scrollRoot, rootMargin: "260px 0px" }
      );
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
    async function refreshData() {
      if (destroyed || !host || !host.store) return;
      try {
        let data = await host.store.getCanvasData();
        if (destroyed) return;
        state.data = data;
        state.paperMap = new Map(data.papers.map((p) => [p.id, p]));
        state.tagColorMap = new Map(data.managedTags.map((tg) => [tg.name, tg.resolvedColor]));

        if (state.sidebarExpandedGroups.size === 0 && data.groups.length > 0) {
          data.groups.forEach((g) => state.sidebarExpandedGroups.add(g.id));
        }

        renderAll();
      } catch (e) {
        host.Zotero.logError(e);
        showToast(t("toastLoadError", { err: e.message || e }));
      }
    }

    function renderAll() {
      if (!state.data || destroyed) return;
      applyStaticI18n();
      renderToolbar();
      renderSidebar();
      renderActiveFiltersBar();
      renderMain();
    }

    function renderToolbar() {
      let colSel = el("collectionSelect");
      if (colSel) {
        let html =
          `<option value="all">${escapeHtml(t("canvasScopeAll"))}</option>` +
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

      let sortSel = el("sortSelect");
      if (sortSel) {
        sortSel.value = state.sortBy;
        sortSel.classList.toggle("hidden", !!state.activePaperId);
      }
    }

    function renderSidebar() {
      el("btnLogicOr")?.classList.toggle("active", state.filterLogic === "OR");
      el("btnLogicAnd")?.classList.toggle("active", state.filterLogic === "AND");

      for (let pill of shadow.querySelectorAll(".kind-pill")) {
        pill.classList.toggle("active", pill.dataset.kind === state.kind);
      }

      let scoped = getScopedElements();
      let q = state.search.trim().toLowerCase();
      let searchFiltered = scoped.filter((elem) => {
        if (!q) return true;
        let p = state.paperMap.get(elem.paperId);
        return [
          elem.comment,
          elem.quotedText,
          elem.noteText,
          ...elem.tags,
          p ? p.title : "",
          p ? p.authors : "",
          p ? p.year : ""
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });

      let tagCountMap = new Map();
      for (let elem of searchFiltered) {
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

      let allBtn = createEl(doc, "button");
      allBtn.type = "button";
      allBtn.className = "f-all-btn" + (state.selectedTags.size === 0 ? " active" : "");
      setHtml(
        allBtn,
        `<span>${escapeHtml(t("canvasAllTags"))}</span><span class="f-tag-cnt">${searchFiltered.length}</span>`
      );
      allBtn.addEventListener("click", () => {
        state.selectedTags.clear();
        renderAll();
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
              renderAll();
            });
            body.appendChild(btn);
          }
          box.appendChild(body);
        }
        list.appendChild(box);
      }
    }

    function renderActiveFiltersBar() {
      let bar = el("activeFiltersBar");
      if (!bar) return;

      let hasTags = state.selectedTags.size > 0;
      let hasSearch = state.search.trim().length > 0;
      if (!hasTags && !hasSearch) {
        bar.classList.add("hidden");
        bar.replaceChildren();
        return;
      }

      bar.classList.remove("hidden");
      bar.replaceChildren();

      let label = createEl(doc, "span");
      label.className = "af-label";
      label.textContent = t("searchActiveFilters");
      bar.appendChild(label);

      if (state.selectedTags.size >= 2) {
        let logicSpan = createEl(doc, "span");
        logicSpan.className = "af-logic";
        logicSpan.textContent = state.filterLogic === "AND" ? t("canvasLogicAnd") : t("canvasLogicOr");
        bar.appendChild(logicSpan);
      }

      for (let tg of state.selectedTags) {
        let chip = createEl(doc, "span");
        chip.className = "af-chip";
        setHtml(
          chip,
          `<span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span><span>${escapeHtml(tg)}</span><button type="button" class="af-chip-x" title="${escapeHtml(t("clearSearch"))}">×</button>`
        );
        chip.querySelector(".af-chip-x")?.addEventListener("click", () => {
          state.selectedTags.delete(tg);
          renderAll();
        });
        bar.appendChild(chip);
      }

      if (hasSearch) {
        let qChip = createEl(doc, "span");
        qChip.className = "af-chip";
        setHtml(
          qChip,
          `<span>“${escapeHtml(state.search.trim())}”</span><button type="button" class="af-chip-x" title="${escapeHtml(t("clearSearch"))}">×</button>`
        );
        qChip.querySelector(".af-chip-x")?.addEventListener("click", () => {
          state.search = "";
          if (el("searchInput")) el("searchInput").value = "";
          el("btnClearSearch")?.classList.add("hidden");
          renderAll();
        });
        bar.appendChild(qChip);
      }

      let clearBtn = createEl(doc, "button");
      clearBtn.type = "button";
      clearBtn.className = "af-clear";
      clearBtn.textContent = t("canvasReset");
      clearBtn.addEventListener("click", resetFilters);
      bar.appendChild(clearBtn);
    }

    // ---- Main Switcher: Compact Cards Grid vs Opened PDF Detail ----
    function renderMain() {
      let filtered = getFilteredElements();
      let byPaper = new Map();
      for (let elem of filtered) {
        if (!byPaper.has(elem.paperId)) byPaper.set(elem.paperId, []);
        byPaper.get(elem.paperId).push(elem);
      }

      let statsEl = el("statsBadge");
      if (statsEl) {
        statsEl.textContent = t("canvasStats", { papers: byPaper.size, items: filtered.length });
      }

      let cardsScroll = el("cardsScroll");
      let detailView = el("detailView");
      let emptyState = el("emptyState");

      if (state.activePaperId && !byPaper.has(state.activePaperId)) {
        state.activePaperId = null;
        state.detailTagFilter = null;
        state.openTagEditorElemId = null;
        renderToolbar();
      }

      if (filtered.length === 0) {
        el("cardsGrid")?.replaceChildren();
        cardsScroll?.classList.remove("hidden");
        detailView?.classList.add("hidden");
        emptyState?.classList.remove("hidden");
        return;
      }
      emptyState?.classList.add("hidden");

      if (state.activePaperId) {
        cardsScroll?.classList.add("hidden");
        detailView?.classList.remove("hidden");
        renderPaperDetail(state.activePaperId, byPaper.get(state.activePaperId) || []);
      } else {
        detailView?.classList.add("hidden");
        cardsScroll?.classList.remove("hidden");
        renderCompactCardsGrid(byPaper);
      }
    }

    function openPaperCard(paperId) {
      let sc = el("cardsScroll");
      if (sc) state.savedGridScrollTop = sc.scrollTop;
      state.activePaperId = paperId;
      state.detailTagFilter = null;
      state.openTagEditorElemId = null;
      renderToolbar();
      renderMain();
      let dsc = el("detailScroll");
      if (dsc) dsc.scrollTop = 0;
    }

    function closePaperDetail() {
      state.activePaperId = null;
      state.detailTagFilter = null;
      state.openTagEditorElemId = null;
      renderToolbar();
      renderMain();
      let sc = el("cardsScroll");
      if (sc) {
        win.requestAnimationFrame(() => {
          sc.scrollTop = state.savedGridScrollTop || 0;
        });
      }
    }

    // ---- View 1: Compact PDF Cards Grid (with PDF Page-1 Covers) ----
    function renderCompactCardsGrid(byPaper) {
      let grid = el("cardsGrid");
      if (!grid) return;

      resetCoverObserver();

      let groups = [...byPaper.entries()].map(([paperId, items]) => ({
        paper: state.paperMap.get(paperId) || {
          id: paperId,
          rawId: null,
          isVirtual: true,
          title: t("untitledPaper"),
          authors: "",
          year: "",
          attachmentID: null
        },
        items
      }));

      if (state.sortBy === "title") {
        groups.sort((a, b) => a.paper.title.localeCompare(b.paper.title, "zh"));
      } else if (state.sortBy === "year") {
        groups.sort((a, b) => {
          let ya = parseInt(a.paper.year, 10) || 0;
          let yb = parseInt(b.paper.year, 10) || 0;
          return yb - ya || b.items.length - a.items.length || a.paper.title.localeCompare(b.paper.title, "zh");
        });
      } else {
        groups.sort((a, b) => b.items.length - a.items.length || a.paper.title.localeCompare(b.paper.title, "zh"));
      }

      let q = state.search.trim();
      let qLower = q.toLowerCase();
      let frag = doc.createDocumentFragment();
      let boxesToObserve = [];

      for (let { paper, items } of groups) {
        let card = createEl(doc, "article");
        card.className = "pdf-card";
        card.addEventListener("click", () => openPaperCard(paper.id));

        // 1. Cover Thumbnail Box
        let coverBox = createEl(doc, "div");
        coverBox.className = "pdf-cover";
        coverBox.dataset.paperId = paper.id;

        let cachedUrl = coverMgr.getCachedUrl(paper);
        let hasPdfCandidate = !!(paper.attachmentID || (!paper.isVirtual && paper.rawId));

        if (cachedUrl) {
          let img = createEl(doc, "img");
          img.className = "pdf-cover-img loaded";
          img.alt = "";
          img.src = cachedUrl;
          coverBox.appendChild(img);
        } else {
          let ph = createEl(doc, "div");
          ph.className = "pdf-cover-placeholder";
          setHtml(
            ph,
            `
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="8" y1="13" x2="16" y2="13"/>
              <line x1="8" y1="17" x2="13" y2="17"/>
            </svg>
            <span>${escapeHtml(hasPdfCandidate ? "PDF" : t("kindNote"))}</span>
            `
          );
          coverBox.appendChild(ph);

          if (hasPdfCandidate && cachedUrl === undefined) {
            coverBox.classList.add("is-loading");
            boxesToObserve.push(coverBox);
          }
        }

        // Overlay pills on cover: hit count + quick PDF open button
        let overlay = createEl(doc, "div");
        overlay.className = "pdf-cover-overlay";

        let cnt = createEl(doc, "span");
        cnt.className = "pdf-count-pill";
        cnt.textContent = t("canvasItemCount", { count: items.length });
        overlay.appendChild(cnt);

        if (paper.attachmentID) {
          let openPdfBtn = createEl(doc, "button");
          openPdfBtn.type = "button";
          openPdfBtn.className = "card-open-pdf";
          openPdfBtn.title = t("canvasOpenPdf");
          openPdfBtn.textContent = "PDF ↗";
          openPdfBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            host.openPdf(paper.attachmentID);
          });
          overlay.appendChild(openPdfBtn);
        }

        coverBox.appendChild(overlay);
        card.appendChild(coverBox);

        // 2. Compact Content Body
        let content = createEl(doc, "div");
        content.className = "pdf-card-content";

        let body = createEl(doc, "div");
        body.className = "pdf-card-body";

        let metaText = [paper.authors, paper.year].filter(Boolean).join(" · ");
        let hitSnippet = "";
        if (qLower) {
          let matchedElem = items.find((e) =>
            [e.comment, e.quotedText, e.noteText].join(" ").toLowerCase().includes(qLower)
          );
          if (matchedElem) {
            let txt = matchedElem.comment || matchedElem.quotedText || matchedElem.noteText || matchedElem.preview;
            hitSnippet = `<div class="pdf-card-hit-snippet">${highlightHtml(txt.slice(0, 120), q)}</div>`;
          }
        }

        setHtml(
          body,
          `
          <div class="pdf-card-title" title="${escapeHtml(paper.title)}">${highlightHtml(paper.title, q)}</div>
          ${metaText ? `<div class="pdf-card-meta">${highlightHtml(metaText, q)}</div>` : ""}
          ${hitSnippet}
          `
        );
        content.appendChild(body);

        // 3. Compact Tag Pills
        let tagCounts = new Map();
        for (let elem of items) {
          for (let tg of elem.tags) {
            tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
          }
        }
        let sortedTags = [...tagCounts.keys()].sort((a, b) => {
          let sa = state.selectedTags.has(a) ? 0 : 1;
          let sb = state.selectedTags.has(b) ? 0 : 1;
          return sa - sb || tagCounts.get(b) - tagCounts.get(a) || a.localeCompare(b, "zh");
        });

        if (sortedTags.length > 0) {
          let tagList = createEl(doc, "div");
          tagList.className = "pdf-tags-list";

          let showTags = sortedTags.slice(0, MAX_CARD_TAGS);
          for (let tg of showTags) {
            let pill = createEl(doc, "button");
            pill.type = "button";
            pill.className = "card-tag-pill" + (state.selectedTags.has(tg) ? " is-active" : "");
            pill.title = tg;
            setHtml(
              pill,
              `<span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span><span>${escapeHtml(tg)}</span>`
            );
            pill.addEventListener("click", (ev) => {
              ev.stopPropagation();
              if (state.selectedTags.has(tg)) state.selectedTags.delete(tg);
              else state.selectedTags.add(tg);
              renderAll();
            });
            tagList.appendChild(pill);
          }

          if (sortedTags.length > MAX_CARD_TAGS) {
            let more = createEl(doc, "span");
            more.className = "card-tag-more";
            more.textContent = `+${sortedTags.length - MAX_CARD_TAGS}`;
            tagList.appendChild(more);
          }
          content.appendChild(tagList);
        }

        card.appendChild(content);
        frag.appendChild(card);
      }

      grid.replaceChildren(frag);

      for (let box of boxesToObserve) {
        if (coverObserver) {
          coverObserver.observe(box);
        } else {
          let paper = state.paperMap.get(box.dataset.paperId);
          if (paper) {
            coverMgr.requestCover(paper).then((url) => {
              if (!destroyed) applyCoverToBox(box, url);
            });
          }
        }
      }
    }

    // ---- View 2: Opened PDF Detail View ----
    function renderPaperDetail(paperId, paperItems) {
      let paper = state.paperMap.get(paperId) || {
        id: paperId,
        rawId: null,
        isVirtual: true,
        title: t("untitledPaper"),
        authors: "",
        year: "",
        attachmentID: null
      };

      let tagCounts = new Map();
      for (let elem of paperItems) {
        for (let tg of elem.tags) {
          tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
        }
      }
      if (state.detailTagFilter && !tagCounts.has(state.detailTagFilter)) {
        state.detailTagFilter = null;
      }

      let visibleItems = state.detailTagFilter
        ? paperItems.filter((e) => e.tags.includes(state.detailTagFilter))
        : paperItems;

      let coverUrl = coverMgr.getCachedUrl(paper);

      let header = el("detailHeader");
      let metaParts = [paper.authors, paper.year, t("canvasItemCount", { count: paperItems.length })].filter(Boolean);
      setHtml(
        header,
        `
        <div class="detail-header-top">
          <div class="detail-header-left">
            <button id="btnBackToGrid" type="button" class="back-btn">${escapeHtml(t("searchBackToCards"))}</button>
            ${coverUrl ? `<div id="detailCoverThumb" class="detail-cover-thumb" title="${escapeHtml(t("canvasOpenPdf"))}"><img src="${escapeHtml(coverUrl)}" alt="" /></div>` : ""}
            <div class="detail-paper-info">
              <h2 class="detail-paper-title">${escapeHtml(paper.title)}</h2>
              <div class="detail-paper-meta">${escapeHtml(metaParts.join(" · "))}</div>
            </div>
          </div>
          <div class="detail-header-actions">
            ${paper.attachmentID ? `<button id="btnDetailOpenPdf" type="button" class="btn primary">${escapeHtml(t("canvasOpenPdf"))}</button>` : ""}
            ${!paper.isVirtual && paper.rawId ? `<button id="btnDetailLocate" type="button" class="btn secondary">${escapeHtml(t("canvasLocatePaper"))}</button>` : ""}
          </div>
        </div>
        <div id="detailSubTags" class="detail-subtags"></div>
        `
      );

      el("btnBackToGrid")?.addEventListener("click", closePaperDetail);
      el("btnDetailOpenPdf")?.addEventListener("click", () => host.openPdf(paper.attachmentID));
      el("detailCoverThumb")?.addEventListener("click", () => {
        if (paper.attachmentID) host.openPdf(paper.attachmentID);
      });
      el("btnDetailLocate")?.addEventListener("click", () => host.locatePaper(paper.rawId));

      let subTagsWrap = el("detailSubTags");
      let sortedTags = [...tagCounts.keys()].sort((a, b) => tagCounts.get(b) - tagCounts.get(a) || a.localeCompare(b, "zh"));
      if (sortedTags.length > 1 && subTagsWrap) {
        let allPill = createEl(doc, "button");
        allPill.type = "button";
        allPill.className = "detail-subtag-pill" + (!state.detailTagFilter ? " active" : "");
        allPill.textContent = `${t("canvasKindAll")} (${paperItems.length})`;
        allPill.addEventListener("click", () => {
          state.detailTagFilter = null;
          renderPaperDetail(paperId, paperItems);
        });
        subTagsWrap.appendChild(allPill);

        for (let tg of sortedTags) {
          let pill = createEl(doc, "button");
          pill.type = "button";
          pill.className = "detail-subtag-pill" + (state.detailTagFilter === tg ? " active" : "");
          setHtml(
            pill,
            `<span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span><span>${escapeHtml(tg)}</span><span style="opacity:0.7">${tagCounts.get(tg)}</span>`
          );
          pill.addEventListener("click", () => {
            state.detailTagFilter = state.detailTagFilter === tg ? null : tg;
            renderPaperDetail(paperId, paperItems);
          });
          subTagsWrap.appendChild(pill);
        }
      } else {
        subTagsWrap?.classList.add("hidden");
      }

      let list = el("detailList");
      let q = state.search.trim();
      let frag = doc.createDocumentFragment();

      for (let elem of visibleItems) {
        let card = createEl(doc, "div");
        card.className = "ann-card";
        if (elem.annotationColor) {
          card.style.borderLeftColor = elem.annotationColor;
        }

        let isEditingTags = state.openTagEditorElemId === elem.id;

        let pillsHtml = elem.tags
          .map(
            (tg) => `
            <span class="d-pill">
              <span class="dot" style="background:${escapeHtml(getTagColor(tg))}"></span>
              <span>${escapeHtml(tg)}</span>
              <button type="button" class="d-pill-x" data-rm-tag="${escapeHtml(tg)}">×</button>
            </span>`
          )
          .join("");

        setHtml(
          card,
          `
          <div class="ann-card-top">
            <div class="ann-meta">
              ${elem.annotationColor ? `<span class="hl-swatch" style="background:${escapeHtml(elem.annotationColor)}"></span>` : ""}
              <span class="elem-kind ${elem.kind === "note" ? "note" : ""}">${escapeHtml(elem.kind === "annotation" ? t("kindAnnotation") : t("kindNote"))}</span>
              ${elem.pageLabel ? `<span>P.${escapeHtml(elem.pageLabel)}</span>` : ""}
            </div>
            <div class="ann-actions">
              <button type="button" class="ann-btn" data-toggle-tags="1">${escapeHtml(isEditingTags ? t("searchDoneTags") : t("searchEditTags"))}</button>
              <button type="button" class="ann-btn jump" data-jump-item="1">${escapeHtml(elem.kind === "annotation" ? t("canvasJumpPdf") : t("canvasOpenNote"))}</button>
            </div>
          </div>
          ${elem.comment ? `<div class="ann-comment">${highlightHtml(elem.comment, q)}</div>` : ""}
          ${elem.quotedText ? `<div class="ann-quote" style="border-left-color:${escapeHtml(elem.annotationColor || "var(--accent)")}">${highlightHtml(elem.quotedText, q)}</div>` : ""}
          ${elem.noteText ? `<div class="ann-comment">${highlightHtml(elem.noteText, q)}</div>` : ""}
          ${pillsHtml ? `<div class="ann-tags-row">${pillsHtml}</div>` : ""}
          <div class="d-dropdown-menu ${isEditingTags ? "" : "hidden"}" data-tag-menu="1"></div>
          `
        );

        card.querySelector("[data-jump-item]")?.addEventListener("click", () => openElement(elem, paper));

        card.querySelector("[data-toggle-tags]")?.addEventListener("click", () => {
          state.openTagEditorElemId = isEditingTags ? null : elem.id;
          renderPaperDetail(paperId, paperItems);
        });

        for (let rmBtn of card.querySelectorAll("[data-rm-tag]")) {
          rmBtn.addEventListener("click", async () => {
            await host.store.toggleItemTag(elem.id, rmBtn.dataset.rmTag);
            await refreshData();
          });
        }

        if (isEditingTags) {
          let menu = card.querySelector("[data-tag-menu]");
          let grouped = host.store.getGroupedTags().filter((g) => g.tags.length > 0);
          let currentSet = new Set(elem.tags);

          for (let grp of grouped) {
            let isExp = state.editorExpandedGroups.has(grp.id);
            let selCnt = grp.tags.filter((tg) => currentSet.has(tg.name)).length;
            let gh = createEl(doc, "button");
            gh.type = "button";
            gh.className = "d-grp-head";
            setHtml(
              gh,
              `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="f-bar" style="background:${escapeHtml(grp.color)}"></span><span>${escapeHtml(grp.name)}</span></span><span style="font-size:11px;color:var(--text-secondary)">${selCnt ? selCnt + "/" : ""}${grp.tags.length} ${isExp ? "▾" : "▸"}</span>`
            );
            gh.addEventListener("click", () => {
              if (state.editorExpandedGroups.has(grp.id)) state.editorExpandedGroups.delete(grp.id);
              else state.editorExpandedGroups.add(grp.id);
              renderPaperDetail(paperId, paperItems);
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
                  await refreshData();
                });
                menu.appendChild(opt);
              }
            }
          }
        }

        frag.appendChild(card);
      }

      list.replaceChildren(frag);
    }

    function openElement(elem, paper) {
      host.openItem({
        id: elem.id,
        key: elem.key,
        kind: elem.kind,
        attachmentID: elem.attachmentID,
        parentID: paper ? paper.rawId : null
      });
    }

    // ---- Event Wiring ----
    const resetFilters = () => {
      state.collectionId = "all";
      state.kind = "all";
      state.search = "";
      if (el("searchInput")) el("searchInput").value = "";
      el("btnClearSearch")?.classList.add("hidden");
      state.selectedTags.clear();
      state.detailTagFilter = null;
      renderAll();
    };

    const onKeyDown = (ev) => {
      if (ev.key === "Escape" && state.activePaperId) {
        let activeEl = shadow.activeElement;
        if (activeEl && activeEl.tagName && activeEl.tagName.toLowerCase() === "input") return;
        closePaperDetail();
      }
    };
    win.addEventListener("keydown", onKeyDown);

    el("collectionSelect")?.addEventListener("change", (ev) => {
      state.collectionId = ev.target.value;
      renderAll();
    });

    el("sortSelect")?.addEventListener("change", (ev) => {
      state.sortBy = ev.target.value;
      renderMain();
    });

    el("searchInput")?.addEventListener("input", (ev) => {
      state.search = ev.target.value;
      el("btnClearSearch")?.classList.toggle("hidden", !state.search);
      renderSidebar();
      renderActiveFiltersBar();
      renderMain();
    });

    el("btnClearSearch")?.addEventListener("click", () => {
      state.search = "";
      if (el("searchInput")) el("searchInput").value = "";
      el("btnClearSearch")?.classList.add("hidden");
      renderAll();
    });

    el("btnLogicOr")?.addEventListener("click", () => {
      state.filterLogic = "OR";
      renderAll();
    });

    el("btnLogicAnd")?.addEventListener("click", () => {
      state.filterLogic = "AND";
      renderAll();
    });

    for (let pill of shadow.querySelectorAll(".kind-pill")) {
      pill.addEventListener("click", () => {
        state.kind = pill.dataset.kind;
        renderAll();
      });
    }

    el("btnResetFilters")?.addEventListener("click", resetFilters);
    el("btnEmptyReset")?.addEventListener("click", resetFilters);

    el("btnRefresh")?.addEventListener("click", () => {
      refreshData().then(() => showToast(t("toastRefreshed")));
    });

    el("btnOpenTagManager")?.addEventListener("click", () => {
      if (typeof host.openTagManager === "function") host.openTagManager();
    });

    unsubscribeStore = host.store.subscribe(() => {
      refreshData();
    });

    if (host.i18n) {
      unsubscribeLocale = host.i18n.subscribe(() => {
        if (!destroyed) renderAll();
      });
    }

    if (host.Zotero && host.Zotero.Notifier) {
      notifierID = host.Zotero.Notifier.registerObserver(
        {
          notify: () => {
            win.clearTimeout(refreshTimer);
            refreshTimer = win.setTimeout(() => refreshData(), 350);
          }
        },
        ["item-tag", "item"],
        "notemap-canvas-map"
      );
    }

    applyStaticI18n();
    refreshData();

    return {
      setCollectionScope(collectionId) {
        state.collectionId = collectionId ? String(collectionId) : "all";
        state.activePaperId = null;
        renderAll();
      },
      destroy() {
        destroyed = true;
        win.removeEventListener("keydown", onKeyDown);
        win.clearTimeout(refreshTimer);
        win.clearTimeout(toastTimer);
        if (coverObserver) {
          coverObserver.disconnect();
          coverObserver = null;
        }
        coverMgr.destroy();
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
