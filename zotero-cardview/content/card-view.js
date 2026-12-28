/* global Zotero, ChromeUtils, ZoteroCardViewI18n */
"use strict";

var ZoteroCardViewController = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const PREF_ENABLED = "extensions.zotero-cardview.enabled";
  const PREF_SIZE = "extensions.zotero-cardview.size";
  const PREF_ASPECT = "extensions.zotero-cardview.aspect";
  const COVER_TARGET_WIDTH = 440;
  const COVER_CONCURRENCY = 2;
  const MAX_TAGS = 3;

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

  function getPref(key, fallback) {
    try {
      let val = Zotero.Prefs.get(key, true);
      return val !== undefined ? val : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  function setPref(key, val) {
    try {
      Zotero.Prefs.set(key, val, true);
    } catch (_e) {}
  }

  function createCoverManager(win, doc) {
    const IOUtilsRef = win.IOUtils || (typeof IOUtils !== "undefined" ? IOUtils : null);
    const PathUtilsRef = win.PathUtils || (typeof PathUtils !== "undefined" ? PathUtils : null);

    let pdfjsPromise = null;
    let rawWorker = null;
    let sharedPdfWorker = null;
    let cacheDirReady = null;
    let disposed = false;

    // itemId -> { status: 'ready' | 'none', url: string | null, attId: number | null }
    const memoryCache = new Map();
    const inFlight = new Map();
    const queue = [];
    let running = 0;

    async function ensureCacheDir() {
      if (!IOUtilsRef || !PathUtilsRef || !PathUtilsRef.profileDir) return null;
      if (!cacheDirReady) {
        let dir = PathUtilsRef.join(PathUtilsRef.profileDir, "zotero-cardview-covers");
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
            resolve({ url: null, attId: null });
          }
        });
        runQueue();
      });
    }

    async function resolvePdfAttachment(item) {
      if (!item || item.deleted) return null;
      try {
        if (item.isAttachment && item.isAttachment()) {
          return item.attachmentContentType === "application/pdf" ? item : null;
        }
        if (typeof item.getBestAttachment === "function") {
          let best = await item.getBestAttachment();
          if (best && !best.deleted && best.attachmentContentType === "application/pdf") {
            return best;
          }
        }
        if (typeof item.getAttachments === "function") {
          let attIds = item.getAttachments() || [];
          for (let aid of attIds) {
            let att = Zotero.Items.get(aid);
            if (att && !att.deleted && att.attachmentContentType === "application/pdf") {
              return att;
            }
          }
        }
      } catch (_e) {}
      return null;
    }

    async function renderCoverForItem(item) {
      if (disposed || !item) return { url: null, attId: null };
      let itemKey = String(item.id);
      let cached = memoryCache.get(itemKey);
      if (cached) return { url: cached.url, attId: cached.attId };

      let att = await resolvePdfAttachment(item);
      if (!att) {
        memoryCache.set(itemKey, { status: "none", url: null, attId: null });
        return { url: null, attId: null };
      }

      // 1. Check local disk cache (also reuse notemap-covers if already rendered)
      let cacheDir = await ensureCacheDir();
      let primaryCache = cacheDir && att.key ? PathUtilsRef.join(cacheDir, `${att.key}.jpg`) : null;
      let fallbackCache =
        PathUtilsRef && PathUtilsRef.profileDir && att.key
          ? PathUtilsRef.join(PathUtilsRef.profileDir, "notemap-covers", `${att.key}.jpg`)
          : null;

      if (IOUtilsRef) {
        for (let candidate of [primaryCache, fallbackCache]) {
          if (!candidate) continue;
          try {
            if (await IOUtilsRef.exists(candidate)) {
              let bytes = await IOUtilsRef.read(candidate);
              if (bytes && bytes.length > 100) {
                let blob = new win.Blob([bytes], { type: "image/jpeg" });
                let url = win.URL.createObjectURL(blob);
                memoryCache.set(itemKey, { status: "ready", url, attId: att.id });
                return { url, attId: att.id };
              }
            }
          } catch (_e) {}
        }
      }

      // 2. Locate local PDF file
      let filePath = null;
      try {
        filePath = await att.getFilePathAsync();
      } catch (_e) {}
      if (!filePath || !IOUtilsRef) {
        memoryCache.set(itemKey, { status: "none", url: null, attId: att.id });
        return { url: null, attId: att.id };
      }

      let exists = false;
      try {
        exists = await IOUtilsRef.exists(filePath);
      } catch (_e) {}
      if (!exists) {
        memoryCache.set(itemKey, { status: "none", url: null, attId: att.id });
        return { url: null, attId: att.id };
      }

      // 3. Render page 1 with Zotero's bundled PDF.js
      let pdfjs = await loadPdfJs();
      if (!pdfjs || disposed) return { url: null, attId: att.id };

      let pdfDoc = null;
      let page = null;
      try {
        let pdfBytes = await IOUtilsRef.read(filePath);
        if (disposed || !pdfBytes || pdfBytes.length === 0) return { url: null, attId: att.id };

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
        if (disposed) return { url: null, attId: att.id };

        page = await pdfDoc.getPage(1);
        let baseVp = page.getViewport({ scale: 1 });
        let scale = Math.min(2.0, COVER_TARGET_WIDTH / Math.max(1, baseVp.width));
        let viewport = page.getViewport({ scale });

        let canvasW = Math.max(1, Math.round(viewport.width));
        let canvasH = Math.max(1, Math.min(Math.round(viewport.height), Math.round(canvasW * 1.48)));

        let canvas = createEl(doc, "canvas");
        canvas.width = canvasW;
        canvas.height = canvasH;
        let ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvasW, canvasH);

        await page.render({ canvasContext: ctx, viewport }).promise;
        if (disposed) return { url: null, attId: att.id };

        let blob = await new Promise((resolve) => {
          canvas.toBlob((b) => resolve(b), "image/jpeg", 0.82);
        });
        canvas.width = 0;
        canvas.height = 0;

        if (!blob) {
          memoryCache.set(itemKey, { status: "none", url: null, attId: att.id });
          return { url: null, attId: att.id };
        }

        if (primaryCache && IOUtilsRef) {
          try {
            let buf = await blob.arrayBuffer();
            await IOUtilsRef.write(primaryCache, new Uint8Array(buf));
          } catch (_e) {}
        }

        let url = win.URL.createObjectURL(blob);
        memoryCache.set(itemKey, { status: "ready", url, attId: att.id });
        return { url, attId: att.id };
      } catch (e) {
        Zotero.debug(`[CardView] Cover render failed for ${att.key}: ${e && e.message ? e.message : e}`);
        memoryCache.set(itemKey, { status: "none", url: null, attId: att.id });
        return { url: null, attId: att.id };
      } finally {
        try {
          if (page) page.cleanup();
        } catch (_e) {}
        try {
          if (pdfDoc) await pdfDoc.destroy();
        } catch (_e) {}
      }
    }

    function getCached(itemId) {
      return memoryCache.get(String(itemId));
    }

    function requestCover(item) {
      if (disposed || !item) return Promise.resolve({ url: null, attId: null });
      let key = String(item.id);
      let hit = memoryCache.get(key);
      if (hit) return Promise.resolve({ url: hit.url, attId: hit.attId });
      if (inFlight.has(key)) return inFlight.get(key);

      let p = enqueue(() => renderCoverForItem(item)).finally(() => {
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

    return { getCached, requestCover, destroy };
  }

  function attach(win, cssText, rootURI, onToggleChanged) {
    const doc = win.document;
    const t = (key, vars) => ZoteroCardViewI18n.t(key, vars);

    let itemsPane = doc.getElementById("zotero-items-pane");
    let itemsTree = doc.getElementById("zotero-items-tree");
    if (!itemsPane || !itemsTree) return null;

    let prevPanePosition = itemsPane.style.position;
    if (!prevPanePosition || prevPanePosition === "static") {
      itemsPane.style.position = "relative";
    }

    let hostEl = createEl(doc, "div");
    hostEl.id = "zotero-cardview-host";
    hostEl.style.position = "absolute";
    hostEl.style.inset = "0";
    hostEl.style.zIndex = "15";
    hostEl.style.display = "none";
    hostEl.style.overflow = "hidden";
    itemsPane.appendChild(hostEl);

    let shadow = hostEl.attachShadow({ mode: "open" });
    let styleEl = createEl(doc, "style");
    styleEl.textContent = cssText;
    shadow.appendChild(styleEl);

    let root = createEl(doc, "div");
    root.className = "cv-root";
    setHtml(
      root,
      `
      <div class="cv-bar">
        <div class="cv-bar-left">
          <span id="cvViewName" class="cv-view-name"></span>
          <span id="cvStats" class="cv-stats"></span>
        </div>
        <div class="cv-bar-right">
          <div class="cv-seg" id="cvAspectSeg" title="${escapeHtml(t("aspectTip"))}">
            <button type="button" class="cv-seg-btn" data-aspect="landscape">${escapeHtml(t("aspectLandscape"))}</button>
            <button type="button" class="cv-seg-btn" data-aspect="portrait">${escapeHtml(t("aspectPortrait"))}</button>
          </div>
          <div class="cv-seg" id="cvSizeSeg" title="${escapeHtml(t("sizeTip"))}">
            <button type="button" class="cv-seg-btn" data-size="small">${escapeHtml(t("sizeSmall"))}</button>
            <button type="button" class="cv-seg-btn" data-size="medium">${escapeHtml(t("sizeMedium"))}</button>
            <button type="button" class="cv-seg-btn" data-size="large">${escapeHtml(t("sizeLarge"))}</button>
          </div>
        </div>
      </div>
      <div id="cvScroll" class="cv-scroll" tabindex="0">
        <div id="cvGrid" class="cv-grid"></div>
      </div>
      <div id="cvEmpty" class="cv-empty hidden">
        <div class="cv-empty-card">
          <h3>${escapeHtml(t("emptyTitle"))}</h3>
          <p>${escapeHtml(t("emptyDesc"))}</p>
        </div>
      </div>
      `
    );
    shadow.appendChild(root);

    const coverMgr = createCoverManager(win, doc);
    let coverObserver = null;
    let enabled = Boolean(getPref(PREF_ENABLED, true));
    let cardSize = String(getPref(PREF_SIZE, "medium"));
    if (!["small", "medium", "large"].includes(cardSize)) cardSize = "medium";
    let coverAspect = String(getPref(PREF_ASPECT, "landscape"));
    if (!["landscape", "portrait"].includes(coverAspect)) coverAspect = "landscape";

    let destroyed = false;
    let hookedItemsView = null;
    let origForceUpdate = null;
    let origOnSelectionChange = null;
    let origInvalidateRowCache = null;
    let hookedTree = null;
    let origTreeInvalidate = null;
    let rowProviderListener = null;
    let initPollTimer = null;
    let syncTimer = null;
    let notifierID = null;

    let currentEntries = []; // [{ rowIndex, item }]
    let cardElByRow = new Map(); // rowIndex -> HTMLElement
    let lastSignature = "";
    let lastClickedRow = null;

    function el(id) {
      return shadow.getElementById(id);
    }

    function applyAppearanceClasses() {
      root.classList.remove("size-small", "size-medium", "size-large", "aspect-landscape", "aspect-portrait");
      root.classList.add(`size-${cardSize}`, `aspect-${coverAspect}`);
      for (let btn of shadow.querySelectorAll("[data-size]")) {
        btn.classList.toggle("active", btn.dataset.size === cardSize);
      }
      for (let btn of shadow.querySelectorAll("[data-aspect]")) {
        btn.classList.toggle("active", btn.dataset.aspect === coverAspect);
      }
    }

    function getCurrentCollectionName() {
      try {
        let zp = win.ZoteroPane;
        if (!zp) return "";
        let row = zp.collectionsView && zp.collectionsView.getRow && zp.collectionsView.selection
          ? zp.collectionsView.getRow(zp.collectionsView.selection.focused)
          : null;
        if (row && typeof row.getName === "function") return row.getName();
        let col = zp.getSelectedCollection && zp.getSelectedCollection();
        if (col && col.name) return col.name;
        let libId = zp.getSelectedLibraryID && zp.getSelectedLibraryID();
        let lib = libId ? Zotero.Libraries.get(libId) : null;
        return lib ? lib.name : "";
      } catch (_e) {
        return "";
      }
    }

    function getItemsView() {
      return win.ZoteroPane && win.ZoteroPane.itemsView ? win.ZoteroPane.itemsView : null;
    }

    function applyCoverResult(coverBox, card, res) {
      if (!coverBox || !coverBox.isConnected) return;
      coverBox.classList.remove("is-loading");
      if (res && res.attId && card) {
        card.dataset.pdfAttId = String(res.attId);
        let openBtn = card.querySelector(".cv-open-btn");
        if (openBtn) openBtn.classList.remove("hidden");
      }
      if (!res || !res.url) return;
      let ph = coverBox.querySelector(".cv-cover-placeholder");
      if (ph) ph.remove();
      let img = coverBox.querySelector(".cv-cover-img");
      if (!img) {
        img = createEl(doc, "img");
        img.className = "cv-cover-img";
        img.alt = "";
        img.setAttribute("draggable", "false");
        coverBox.insertBefore(img, coverBox.firstChild);
      }
      img.onload = () => img.classList.add("loaded");
      img.src = res.url;
      if (img.complete) img.classList.add("loaded");
    }

    function resetCoverObserver() {
      if (coverObserver) {
        coverObserver.disconnect();
        coverObserver = null;
      }
      let scrollRoot = el("cvScroll");
      if (!scrollRoot || typeof win.IntersectionObserver !== "function") return;
      coverObserver = new win.IntersectionObserver(
        (entries) => {
          for (let entry of entries) {
            if (!entry.isIntersecting) continue;
            let box = entry.target;
            coverObserver?.unobserve(box);
            let itemId = parseInt(box.dataset.itemId, 10);
            let item = itemId ? Zotero.Items.get(itemId) : null;
            if (!item || item.deleted) {
              box.classList.remove("is-loading");
              continue;
            }
            let card = box.closest(".cv-card");
            coverMgr.requestCover(item).then((res) => {
              if (!destroyed) applyCoverResult(box, card, res);
            });
          }
        },
        { root: scrollRoot, rootMargin: "300px 0px" }
      );
    }

    function syncSelectionOnly() {
      let iv = getItemsView();
      if (!iv || !iv.selection) return;
      let selCount = 0;
      for (let [rowIdx, card] of cardElByRow.entries()) {
        let isSel = Boolean(iv.selection.isSelected(rowIdx));
        card.classList.toggle("is-selected", isSel);
        if (isSel) selCount++;
      }
      let statsEl = el("cvStats");
      if (statsEl) {
        let base = t("itemCount", { count: currentEntries.length });
        statsEl.textContent = selCount > 0 ? `${base} · ${t("selectedCount", { count: selCount })}` : base;
      }
    }

    function getItemBadgeInfo(item) {
      try {
        if (item.isAttachment && item.isAttachment()) {
          if (item.attachmentContentType === "application/pdf") {
            return { label: t("typePdf"), isPdf: true };
          }
          return { label: "FILE", isPdf: false };
        }
        if (item.isNote && item.isNote()) {
          return { label: t("typeNote"), isPdf: false };
        }
        if (typeof item.getAttachments === "function") {
          let attIds = item.getAttachments() || [];
          for (let aid of attIds) {
            let a = Zotero.Items.get(aid);
            if (a && !a.deleted && a.attachmentContentType === "application/pdf") {
              return { label: t("typePdf"), isPdf: true };
            }
          }
        }
      } catch (_e) {}
      return { label: t("typeItem"), isPdf: false };
    }

    function getItemDisplayTitle(item) {
      try {
        if (typeof item.getDisplayTitle === "function") {
          let dt = item.getDisplayTitle();
          if (dt) return dt;
        }
      } catch (_e) {}
      try {
        return item.getField("title") || t("untitled");
      } catch (_e) {
        return t("untitled");
      }
    }

    function getItemMeta(item) {
      let parts = [];
      try {
        let creator = item.getField("firstCreator", !!Zotero.isWin);
        if (creator) parts.push(creator);
      } catch (_e) {}
      try {
        let year = item.getField("year");
        if (year && year !== "0000") parts.push(String(year));
      } catch (_e) {}
      return parts.join(" · ");
    }

    function syncFromItemsView(forceRebuild = false) {
      if (destroyed || !enabled) return;
      let iv = getItemsView();
      if (!iv) return;

      let count = 0;
      try {
        count = iv.getRowCount();
      } catch (_e) {
        return;
      }

      let entries = [];
      for (let i = 0; i < count; i++) {
        let row = null;
        try {
          row = iv.getRow(i);
        } catch (_e) {
          continue;
        }
        if (!row || !row.ref || typeof row.ref.id !== "number") continue;
        if (row.level > 0) continue; // Top-level items only
        entries.push({ rowIndex: i, item: row.ref });
      }

      let viewName = getCurrentCollectionName();
      let sig =
        viewName +
        "|" +
        entries
          .map((e) => {
            let dm = "";
            try {
              dm = e.item.dateModified || "";
            } catch (_e) {}
            return `${e.rowIndex}:${e.item.id}:${dm}`;
          })
          .join(",");

      if (!forceRebuild && sig === lastSignature) {
        syncSelectionOnly();
        return;
      }
      lastSignature = sig;
      currentEntries = entries;
      cardElByRow.clear();

      let nameEl = el("cvViewName");
      if (nameEl) nameEl.textContent = viewName;

      let grid = el("cvGrid");
      let emptyEl = el("cvEmpty");
      if (!grid) return;

      if (entries.length === 0) {
        grid.replaceChildren();
        emptyEl?.classList.remove("hidden");
        syncSelectionOnly();
        return;
      }
      emptyEl?.classList.add("hidden");

      resetCoverObserver();

      let frag = doc.createDocumentFragment();
      let boxesToObserve = [];

      for (let { rowIndex, item } of entries) {
        let card = createEl(doc, "article");
        card.className = "cv-card";
        card.dataset.rowIndex = String(rowIndex);
        card.dataset.itemId = String(item.id);
        card.setAttribute("draggable", "true");

        let badgeInfo = getItemBadgeInfo(item);
        let cached = coverMgr.getCached(item.id);
        let hasPdfCandidate = badgeInfo.isPdf || !(item.isNote && item.isNote());

        // Cover container
        let coverBox = createEl(doc, "div");
        coverBox.className = "cv-cover";
        coverBox.dataset.itemId = String(item.id);

        if (cached && cached.url) {
          let img = createEl(doc, "img");
          img.className = "cv-cover-img loaded";
          img.alt = "";
          img.setAttribute("draggable", "false");
          img.src = cached.url;
          coverBox.appendChild(img);
          if (cached.attId) card.dataset.pdfAttId = String(cached.attId);
        } else {
          let ph = createEl(doc, "div");
          ph.className = "cv-cover-placeholder";
          setHtml(
            ph,
            `
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="8" y1="13" x2="16" y2="13"/>
              <line x1="8" y1="17" x2="13" y2="17"/>
            </svg>
            <span>${escapeHtml(badgeInfo.label)}</span>
            `
          );
          coverBox.appendChild(ph);

          if (hasPdfCandidate && cached === undefined) {
            coverBox.classList.add("is-loading");
            boxesToObserve.push(coverBox);
          }
        }

        // Cover corner overlay
        let overlay = createEl(doc, "div");
        overlay.className = "cv-cover-overlay";

        let typePill = createEl(doc, "span");
        typePill.className = "cv-type-pill" + (badgeInfo.isPdf ? " is-pdf" : "");
        typePill.textContent = badgeInfo.label;
        overlay.appendChild(typePill);

        let openBtn = createEl(doc, "button");
        openBtn.type = "button";
        openBtn.className = "cv-open-btn" + (badgeInfo.isPdf || (cached && cached.attId) ? "" : " hidden");
        openBtn.title = t("openPdf");
        openBtn.textContent = "PDF ↗";
        openBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          let attId = parseInt(card.dataset.pdfAttId, 10);
          if (attId && Zotero.Reader && typeof Zotero.Reader.open === "function") {
            Zotero.Reader.open(attId);
          } else {
            win.ZoteroPane.viewItems([item], ev);
          }
        });
        overlay.appendChild(openBtn);
        coverBox.appendChild(overlay);
        card.appendChild(coverBox);

        // Card body: Title + Meta + Item tags
        let body = createEl(doc, "div");
        body.className = "cv-body";

        let title = getItemDisplayTitle(item);
        let meta = getItemMeta(item);

        let rawTags = [];
        try {
          rawTags = (item.getTags && item.getTags()) || [];
        } catch (_e) {}
        let tagNames = rawTags.map((tg) => tg.tag).filter(Boolean);
        let tagsHtml = "";
        if (tagNames.length > 0) {
          let shown = tagNames.slice(0, MAX_TAGS);
          tagsHtml =
            `<div class="cv-tags">` +
            shown.map((n) => `<span class="cv-tag" title="${escapeHtml(n)}">${escapeHtml(n)}</span>`).join("") +
            (tagNames.length > MAX_TAGS ? `<span class="cv-tag-more">+${tagNames.length - MAX_TAGS}</span>` : "") +
            `</div>`;
        }

        setHtml(
          body,
          `
          <div class="cv-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
          ${meta ? `<div class="cv-meta" title="${escapeHtml(meta)}">${escapeHtml(meta)}</div>` : ""}
          ${tagsHtml}
          `
        );
        card.appendChild(body);

        // Native Zotero interactions
        card.addEventListener("click", (ev) => {
          ev.stopPropagation();
          let currIv = getItemsView();
          if (!currIv || !currIv.selection) return;
          if (ev.ctrlKey || ev.metaKey) {
            currIv.selection.toggleSelect(rowIndex);
            lastClickedRow = rowIndex;
          } else if (ev.shiftKey && lastClickedRow !== null) {
            currIv.selection.rangedSelect(lastClickedRow, rowIndex, false);
          } else {
            currIv.selection.select(rowIndex);
            lastClickedRow = rowIndex;
          }
          syncSelectionOnly();
          el("cvScroll")?.focus({ preventScroll: true });
        });

        card.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          win.ZoteroPane.viewItems([item], ev);
        });

        card.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          let currIv = getItemsView();
          if (currIv && currIv.selection && !currIv.selection.isSelected(rowIndex)) {
            currIv.selection.select(rowIndex);
            lastClickedRow = rowIndex;
            syncSelectionOnly();
          }
          if (win.ZoteroPane && typeof win.ZoteroPane.onItemsContextMenuOpen === "function") {
            win.ZoteroPane.onItemsContextMenuOpen(ev, ev.screenX, ev.screenY);
          }
        });

        card.addEventListener("dragstart", (ev) => {
          let currIv = getItemsView();
          if (!currIv || !currIv.selection) return;
          if (!currIv.selection.isSelected(rowIndex)) {
            currIv.selection.select(rowIndex);
            lastClickedRow = rowIndex;
            syncSelectionOnly();
          }
          let selectedIds = currIv.getSelectedItems(true);
          if (Zotero.Utilities && Zotero.Utilities.Internal && typeof Zotero.Utilities.Internal.onDragItems === "function") {
            Zotero.Utilities.Internal.onDragItems(ev, selectedIds, card);
          }
        });

        cardElByRow.set(rowIndex, card);
        frag.appendChild(card);
      }

      grid.replaceChildren(frag);
      syncSelectionOnly();

      for (let box of boxesToObserve) {
        if (coverObserver) {
          coverObserver.observe(box);
        } else {
          let itemId = parseInt(box.dataset.itemId, 10);
          let item = itemId ? Zotero.Items.get(itemId) : null;
          if (item) {
            coverMgr.requestCover(item).then((res) => {
              if (!destroyed) applyCoverResult(box, box.closest(".cv-card"), res);
            });
          }
        }
      }
    }

    function scheduleSync(delay = 60, forceRebuild = false) {
      if (destroyed || !enabled) return;
      win.clearTimeout(syncTimer);
      syncTimer = win.setTimeout(() => syncFromItemsView(forceRebuild), delay);
    }

    function hookItemsView() {
      let iv = getItemsView();
      if (!iv || hookedItemsView === iv) return Boolean(iv);

      unhookItemsView();
      hookedItemsView = iv;

      if (typeof iv.forceUpdate === "function") {
        origForceUpdate = iv.forceUpdate;
        iv.forceUpdate = function (...args) {
          let rv = origForceUpdate.apply(this, args);
          scheduleSync(50);
          return rv;
        };
      }

      if (typeof iv.invalidateRowCache === "function") {
        origInvalidateRowCache = iv.invalidateRowCache;
        iv.invalidateRowCache = function (...args) {
          let rv = origInvalidateRowCache.apply(this, args);
          scheduleSync(60);
          return rv;
        };
      }

      if (iv.tree && typeof iv.tree.invalidate === "function") {
        hookedTree = iv.tree;
        origTreeInvalidate = iv.tree.invalidate;
        iv.tree.invalidate = function (...args) {
          let rv = origTreeInvalidate.apply(this, args);
          scheduleSync(50);
          return rv;
        };
      }

      if (iv.rowProvider && typeof iv.rowProvider.addListener === "function") {
        rowProviderListener = () => scheduleSync(40);
        try {
          iv.rowProvider.addListener("update", rowProviderListener);
        } catch (_e) {
          rowProviderListener = null;
        }
      }

      if (typeof iv._onSelectionChange === "function") {
        origOnSelectionChange = iv._onSelectionChange;
        iv._onSelectionChange = function (...args) {
          let rv = origOnSelectionChange.apply(this, args);
          if (enabled && !destroyed) syncSelectionOnly();
          return rv;
        };
      }

      return true;
    }

    function unhookItemsView() {
      if (!hookedItemsView) return;
      if (origForceUpdate) {
        hookedItemsView.forceUpdate = origForceUpdate;
        origForceUpdate = null;
      }
      if (origInvalidateRowCache) {
        hookedItemsView.invalidateRowCache = origInvalidateRowCache;
        origInvalidateRowCache = null;
      }
      if (hookedTree && origTreeInvalidate) {
        hookedTree.invalidate = origTreeInvalidate;
        origTreeInvalidate = null;
        hookedTree = null;
      }
      if (rowProviderListener && hookedItemsView.rowProvider && typeof hookedItemsView.rowProvider.removeListener === "function") {
        try {
          hookedItemsView.rowProvider.removeListener("update", rowProviderListener);
        } catch (_e) {}
        rowProviderListener = null;
      }
      if (origOnSelectionChange) {
        hookedItemsView._onSelectionChange = origOnSelectionChange;
        origOnSelectionChange = null;
      }
      hookedItemsView = null;
    }

    function waitForItemsView() {
      if (destroyed) return;
      if (hookItemsView()) {
        if (enabled) syncFromItemsView(true);
        return;
      }
      initPollTimer = win.setTimeout(waitForItemsView, 250);
    }

    function setEnabled(nextEnabled, persist = true) {
      enabled = Boolean(nextEnabled);
      if (persist) setPref(PREF_ENABLED, enabled);

      if (enabled) {
        hostEl.style.display = "block";
        itemsTree.style.visibility = "hidden";
        itemsTree.style.pointerEvents = "none";
        hookItemsView();
        syncFromItemsView(true);
      } else {
        hostEl.style.display = "none";
        itemsTree.style.visibility = "";
        itemsTree.style.pointerEvents = "";
      }

      if (typeof onToggleChanged === "function") {
        onToggleChanged(enabled);
      }
    }

    // Sub-toolbar segmented buttons
    for (let btn of shadow.querySelectorAll("[data-size]")) {
      btn.addEventListener("click", () => {
        cardSize = btn.dataset.size;
        setPref(PREF_SIZE, cardSize);
        applyAppearanceClasses();
      });
    }

    for (let btn of shadow.querySelectorAll("[data-aspect]")) {
      btn.addEventListener("click", () => {
        coverAspect = btn.dataset.aspect;
        setPref(PREF_ASPECT, coverAspect);
        applyAppearanceClasses();
      });
    }

    // Empty background click clears selection; drag/drop external files forwards to itemsView
    let scrollEl = el("cvScroll");
    scrollEl?.addEventListener("click", (ev) => {
      if (ev.target === scrollEl || ev.target === el("cvGrid")) {
        let iv = getItemsView();
        if (iv && iv.selection) {
          iv.selection.clearSelection();
          syncSelectionOnly();
        }
      }
    });

    scrollEl?.addEventListener("dragover", (ev) => {
      let iv = getItemsView();
      if (iv && typeof iv.onDragOver === "function") {
        iv.onDragOver(ev, -1);
      }
    });

    scrollEl?.addEventListener("drop", (ev) => {
      let iv = getItemsView();
      if (iv && typeof iv.onDrop === "function") {
        iv.onDrop(ev, -1);
      }
    });

    scrollEl?.addEventListener("keydown", (ev) => {
      let iv = getItemsView();
      if (!iv) return;
      if (ev.key === "Enter") {
        let sel = iv.getSelectedItems();
        if (sel && sel.length > 0) {
          ev.preventDefault();
          win.ZoteroPane.viewItems(sel, ev);
        }
        return;
      }
      if ((ev.key === "Delete" || ev.key === "Backspace") && typeof iv.handleKeyDown === "function") {
        iv.handleKeyDown(ev);
      }
    });

    if (Zotero.Notifier) {
      notifierID = Zotero.Notifier.registerObserver(
        {
          notify: () => {
            scheduleSync(180, true);
          }
        },
        ["item", "item-tag", "collection-item"],
        "zotero-cardview"
      );
    }

    applyAppearanceClasses();
    setEnabled(enabled, false);
    waitForItemsView();

    return {
      isEnabled() {
        return enabled;
      },
      toggle() {
        setEnabled(!enabled, true);
      },
      setEnabled(val) {
        setEnabled(val, true);
      },
      destroy() {
        destroyed = true;
        win.clearTimeout(initPollTimer);
        win.clearTimeout(syncTimer);
        unhookItemsView();
        if (coverObserver) {
          coverObserver.disconnect();
          coverObserver = null;
        }
        coverMgr.destroy();
        if (notifierID && Zotero.Notifier) {
          Zotero.Notifier.unregisterObserver(notifierID);
          notifierID = null;
        }
        itemsTree.style.visibility = "";
        itemsTree.style.pointerEvents = "";
        itemsPane.style.position = prevPanePosition;
        hostEl.remove();
      }
    };
  }

  return { attach };
})();
