/* global Zotero, IOUtils, PathUtils, Components, ZoteroAgentContext */
"use strict";

var ZoteroAgentMdCache = (function () {
  const CACHE_DIR_NAME = "zotero-agent-cache";
  const GLOBAL_MEMORY_FILE = "MEMORY.md";
  const MEMORY_START = "<!-- agent-memory:start -->";
  const MEMORY_END = "<!-- agent-memory:end -->";
  const PAGE_RE = /<!--\s*page:(\d+)\s*-->\r?\n([\s\S]*?)(?=(?:\r?\n<!--\s*page:\d+\s*-->|$))/g;

  // Fast in-memory mirror: attachmentKey -> parsed cache entry
  const memCache = new Map();

  function waive(obj) {
    if (obj && typeof Components !== "undefined" && Components.utils) {
      try {
        return Components.utils.waiveXrays(obj);
      } catch (_e) {}
    }
    return obj;
  }

  function getCacheDir() {
    if (Zotero.DataDirectory && Zotero.DataDirectory.dir) {
      return PathUtils.join(Zotero.DataDirectory.dir, CACHE_DIR_NAME);
    }
    return "";
  }

  async function ensureCacheDir() {
    let dir = getCacheDir();
    if (!dir) return "";
    try {
      await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
    } catch (_e) {}
    return dir;
  }

  function getPaperMdPath(attachmentKey) {
    let dir = getCacheDir();
    if (!dir || !attachmentKey) return "";
    let safeKey = String(attachmentKey).replace(/[^a-zA-Z0-9_-]/g, "");
    return safeKey ? PathUtils.join(dir, safeKey + ".md") : "";
  }

  function getGlobalMemoryPath() {
    let dir = getCacheDir();
    return dir ? PathUtils.join(dir, GLOBAL_MEMORY_FILE) : "";
  }

  function computeAnnotationsSig(annotations) {
    if (!Array.isArray(annotations) || annotations.length === 0) return "0";
    let len = annotations.length;
    let hash = 0;
    for (let a of annotations) {
      let s = `${a.pageLabel || ""}|${a.text || ""}|${a.comment || ""}|${(a.tags || []).join(",")}`;
      for (let i = 0; i < s.length; i++) {
        hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
      }
    }
    return `${len}:${hash >>> 0}`;
  }

  function parseFrontmatter(mdText) {
    let meta = {};
    let m = String(mdText || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return meta;
    for (let line of m[1].split(/\r?\n/)) {
      let idx = line.indexOf(":");
      if (idx <= 0) continue;
      let k = line.slice(0, idx).trim();
      let v = line.slice(idx + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      meta[k] = v;
    }
    return meta;
  }

  function extractMemoryBlock(mdText) {
    let s = String(mdText || "");
    let a = s.indexOf(MEMORY_START);
    let b = s.indexOf(MEMORY_END);
    if (a === -1 || b === -1 || b < a) return "";
    return s.slice(a + MEMORY_START.length, b).trim();
  }

  function extractOutlineLines(mdText) {
    let m = String(mdText || "").match(/## Outline\r?\n([\s\S]*?)(?=\r?\n## |\r?\n<!--\s*page:|$)/);
    if (!m) return [];
    let out = [];
    for (let line of m[1].split(/\r?\n/)) {
      let lm = line.match(/^(\s*)- (.+?)(?:\s+\(P\.(\d+)\))?$/);
      if (!lm) continue;
      let level = Math.floor((lm[1] || "").length / 2) + 1;
      out.push({
        level,
        title: lm[2].trim(),
        page: lm[3] ? Number(lm[3]) : null
      });
    }
    return out;
  }

  function extractPagesFromMd(mdText, pagesCountHint) {
    let pagesMap = new Map();
    let maxPage = Number(pagesCountHint) || 0;
    let src = String(mdText || "");
    PAGE_RE.lastIndex = 0;
    let m;
    while ((m = PAGE_RE.exec(src)) !== null) {
      let p = Number(m[1]);
      if (p > maxPage) maxPage = p;
      pagesMap.set(p, (m[2] || "").trim());
    }
    if (maxPage <= 0) return [];
    let arr = new Array(maxPage).fill("");
    for (let [p, txt] of pagesMap.entries()) {
      if (p >= 1 && p <= maxPage) arr[p - 1] = txt;
    }
    return arr;
  }

  function formatAnnotationsMemorySection(annotations) {
    if (!Array.isArray(annotations) || annotations.length === 0) {
      return "_No annotations recorded yet._";
    }

    // Tag frequency summary
    let tagCounts = new Map();
    let byPage = new Map();
    for (let a of annotations) {
      for (let tg of a.tags || []) {
        tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);
      }
      let pKey = a.pageLabel ? String(a.pageLabel).trim() : "General";
      if (!byPage.has(pKey)) byPage.set(pKey, []);
      byPage.get(pKey).push(a);
    }

    let lines = [];
    if (tagCounts.size > 0) {
      let topTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `\`${k}\` (${v})`)
        .join(", ");
      lines.push(`**Focus Tags**: ${topTags}`, "");
    }

    let sortedPages = [...byPage.keys()].sort((a, b) => {
      let na = Number(a);
      let nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return String(a).localeCompare(String(b));
    });

    for (let pKey of sortedPages) {
      lines.push(`### Page ${pKey}`);
      for (let a of byPage.get(pKey)) {
        let tagPrefix = a.tags && a.tags.length > 0 ? `[${a.tags.join(", ")}] ` : "";
        if (a.text) {
          lines.push(`- ${tagPrefix}> ${a.text.replace(/\s+/g, " ").trim()}`);
          if (a.comment) {
            lines.push(`  - **Note**: ${a.comment.replace(/\r?\n/g, " / ").trim()}`);
          }
        } else if (a.comment) {
          lines.push(`- ${tagPrefix}**Note**: ${a.comment.replace(/\r?\n/g, " / ").trim()}`);
        }
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  }

  function yamlEscape(str) {
    return JSON.stringify(String(str || "").replace(/\r?\n/g, " ").trim());
  }

  function buildMarkdownDocument({ meta, outline, annotations, agentMemory, pages }) {
    let fm = [
      "---",
      `attachmentKey: ${yamlEscape(meta.attachmentKey)}`,
      `title: ${yamlEscape(meta.title)}`,
      `authors: ${yamlEscape(meta.authors)}`,
      `year: ${yamlEscape(meta.year)}`,
      `pages: ${pages.length}`,
      `annotationsSig: ${yamlEscape(meta.annotationsSig)}`,
      `updatedAt: ${yamlEscape(new Date().toISOString())}`,
      "---"
    ].join("\n");

    let outlineBody =
      Array.isArray(outline) && outline.length > 0
        ? outline
            .map((o) => `${"  ".repeat(Math.max(0, (o.level || 1) - 1))}- ${o.title}${o.page ? ` (P.${o.page})` : ""}`)
            .join("\n")
        : "_No embedded PDF outline._";

    let annBody = formatAnnotationsMemorySection(annotations);
    let memBody = agentMemory ? agentMemory.trim() : "_No agent notes saved yet._";

    let pageBlocks = [];
    for (let i = 0; i < pages.length; i++) {
      pageBlocks.push(`<!-- page:${i + 1} -->\n${pages[i] || ""}`);
    }

    return [
      fm,
      "",
      `# ${meta.title || meta.attachmentKey}`,
      "",
      "## Outline",
      outlineBody,
      "",
      "## User Annotations Memory",
      annBody,
      "",
      "## Agent Memory",
      MEMORY_START,
      memBody,
      MEMORY_END,
      "",
      "## Full Text",
      pageBlocks.join("\n\n"),
      ""
    ].join("\n");
  }

  async function extractSinglePageViaPDFJS(pdfDoc, pageNum) {
    try {
      let rawPage = await pdfDoc.getPage(pageNum);
      let page = waive(rawPage);
      let rawTc = await page.getTextContent();
      let tc = waive(rawTc);
      let items = (tc && tc.items) || [];
      let lines = [];
      let cur = "";
      for (let i = 0; i < items.length; i++) {
        let it = items[i];
        let str = it && it.str !== undefined ? String(it.str) : "";
        if (str) cur += (cur && !cur.endsWith(" ") && !str.startsWith(" ") ? " " : "") + str;
        if (it && it.hasEOL) {
          if (cur.trim()) lines.push(cur.trim());
          cur = "";
        }
      }
      if (cur.trim()) lines.push(cur.trim());
      return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    } catch (_e) {
      return "";
    }
  }

  async function resolveOutlineDestPage(pdfDoc, dest) {
    if (!dest) return null;
    try {
      let resolved = typeof dest === "string" ? waive(await pdfDoc.getDestination(dest)) : waive(dest);
      if (Array.isArray(resolved) && resolved.length > 0) {
        let ref = resolved[0];
        if (typeof ref === "number") return ref + 1;
        if (ref && typeof ref === "object") {
          let idx = await pdfDoc.getPageIndex(ref);
          if (Number.isFinite(Number(idx))) return Number(idx) + 1;
        }
      }
    } catch (_e) {}
    return null;
  }

  async function extractOutlineViaPDFJS(pdfDoc) {
    let rawOutline = null;
    try {
      rawOutline = waive(await pdfDoc.getOutline());
    } catch (_e) {}
    if (!Array.isArray(rawOutline) || rawOutline.length === 0) return [];

    let flat = [];
    const walk = async (nodes, depth) => {
      for (let i = 0; i < nodes.length && flat.length < 160; i++) {
        let n = waive(nodes[i]);
        if (!n) continue;
        let title = String(n.title || "").trim();
        let page = await resolveOutlineDestPage(pdfDoc, n.dest);
        if (title) flat.push({ level: depth, title, page });
        if (Array.isArray(n.items) && n.items.length > 0 && depth < 3) {
          await walk(n.items, depth + 1);
        }
      }
    };
    await walk(rawOutline, 1);
    return flat;
  }

  async function readPaperMdFromDisk(attachmentKey) {
    if (!attachmentKey) return null;
    let filePath = getPaperMdPath(attachmentKey);
    if (!filePath) return null;
    try {
      let exists = await IOUtils.exists(filePath);
      if (!exists) return null;
      let mdText = await IOUtils.readUTF8(filePath);
      let meta = parseFrontmatter(mdText);
      let pages = extractPagesFromMd(mdText, Number(meta.pages) || 0);
      let outline = extractOutlineLines(mdText);
      let agentMemory = extractMemoryBlock(mdText);
      if (agentMemory === "_No agent notes saved yet._") agentMemory = "";
      return {
        attachmentKey,
        filePath,
        meta,
        outline,
        agentMemory,
        pages,
        pagesCount: pages.length,
        mdText
      };
    } catch (e) {
      Zotero.logError(e);
      return null;
    }
  }

  async function loadPaperMetaAndAnnotations(attachment) {
    let title = "";
    let authors = "";
    let year = "";
    let parent = null;
    try {
      if (typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes([attachment]);
      }
      parent = attachment.parentItem || null;
      if (parent && typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes([parent]);
      }
      let primary = parent || attachment;
      title = primary.getField("title") || attachment.attachmentFilename || attachment.key;
      year = primary.getField("year") || primary.getField("date") || "";
      if (typeof primary.getCreators === "function") {
        authors = primary
          .getCreators()
          .slice(0, 6)
          .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ") || c.name || "")
          .filter(Boolean)
          .join(", ");
      }
    } catch (_e) {}

    let annotations = await ZoteroAgentContext.loadAnnotationsForAttachment(attachment);
    let annotationsSig = computeAnnotationsSig(annotations);
    return {
      attachmentKey: attachment.key,
      title,
      authors,
      year,
      annotations,
      annotationsSig
    };
  }

  async function ensurePaperCacheForReader(reader) {
    if (!reader || !reader.itemID) return null;
    let attachment = await Zotero.Items.getAsync(reader.itemID);
    if (!attachment || !attachment.key) return null;
    let key = attachment.key;

    let info = await loadPaperMetaAndAnnotations(attachment);

    // 1. Check in-memory mirror first
    let mem = memCache.get(key);
    if (mem && mem.pages && mem.pages.length > 0 && mem.meta.annotationsSig === info.annotationsSig) {
      return mem;
    }

    // 2. Check disk .md file
    let disk = await readPaperMdFromDisk(key);
    if (disk && disk.pages && disk.pages.length > 0) {
      if (disk.meta.annotationsSig === info.annotationsSig) {
        memCache.set(key, disk);
        return disk;
      }
      // Only annotations changed! Fast-refresh the .md file preserving pages, outline, and agentMemory (no PDF re-scan!)
      await ensureCacheDir();
      let refreshedMd = buildMarkdownDocument({
        meta: info,
        outline: disk.outline,
        annotations: info.annotations,
        agentMemory: disk.agentMemory,
        pages: disk.pages
      });
      await IOUtils.writeUTF8(disk.filePath, refreshedMd);
      let updated = {
        ...disk,
        meta: { ...disk.meta, title: info.title, authors: info.authors, year: info.year, annotationsSig: info.annotationsSig },
        mdText: refreshedMd
      };
      memCache.set(key, updated);
      return updated;
    }

    // 3. First time: extract pages + outline from PDF.js and persist to <key>.md
    let pdfView = ZoteroAgentContext.getPDFViewFromReader(reader);
    if (!pdfView || !pdfView.app || !pdfView.app.pdfDocument) return null;

    let pdfDoc = pdfView.app.pdfDocument;
    let pagesCount = Number(pdfView.app.pagesCount) || Number(pdfDoc.numPages) || 0;
    if (pagesCount <= 0) return null;

    let [outline] = await Promise.all([extractOutlineViaPDFJS(pdfDoc)]);
    let pages = new Array(pagesCount).fill("");
    const BATCH = 8;
    for (let start = 1; start <= pagesCount; start += BATCH) {
      let batchNums = [];
      for (let p = start; p < start + BATCH && p <= pagesCount; p++) {
        batchNums.push(p);
      }
      let results = await Promise.all(batchNums.map((p) => extractSinglePageViaPDFJS(pdfDoc, p)));
      for (let i = 0; i < batchNums.length; i++) {
        pages[batchNums[i] - 1] = results[i] || "";
      }
    }

    await ensureCacheDir();
    let filePath = getPaperMdPath(key);
    let existingMem = disk ? disk.agentMemory : "";
    let mdText = buildMarkdownDocument({
      meta: info,
      outline,
      annotations: info.annotations,
      agentMemory: existingMem,
      pages
    });
    if (filePath) {
      try {
        await IOUtils.writeUTF8(filePath, mdText);
      } catch (e) {
        Zotero.logError(e);
      }
    }

    let entry = {
      attachmentKey: key,
      filePath,
      meta: {
        attachmentKey: key,
        title: info.title,
        authors: info.authors,
        year: info.year,
        pages: String(pagesCount),
        annotationsSig: info.annotationsSig
      },
      outline,
      agentMemory: existingMem,
      pages,
      pagesCount,
      mdText
    };
    memCache.set(key, entry);
    return entry;
  }

  async function readGlobalMemory() {
    let p = getGlobalMemoryPath();
    if (!p) return "";
    try {
      let exists = await IOUtils.exists(p);
      if (!exists) return "";
      let txt = await IOUtils.readUTF8(p);
      return String(txt || "").trim();
    } catch (_e) {
      return "";
    }
  }

  async function appendGlobalMemory(noteText) {
    let clean = String(noteText || "").trim();
    if (!clean) return { error: "Empty memory content." };
    await ensureCacheDir();
    let p = getGlobalMemoryPath();
    if (!p) return { error: "Zotero data directory unavailable." };

    let existing = await readGlobalMemory();
    let stamp = new Date().toISOString().slice(0, 10);
    let line = `- [${stamp}] ${clean}`;
    let next = existing
      ? existing + "\n" + line + "\n"
      : `# Zotero AI Agent Global Memory\n\n${line}\n`;
    await IOUtils.writeUTF8(p, next);
    return { saved: true, scope: "global", path: p, entry: line };
  }

  async function appendPaperMemory(reader, noteText) {
    let clean = String(noteText || "").trim();
    if (!clean) return { error: "Empty memory content." };
    let entry = await ensurePaperCacheForReader(reader);
    if (!entry || !entry.filePath) {
      return { error: "Unable to build paper cache for memory." };
    }

    let stamp = new Date().toISOString().slice(0, 10);
    let line = `- [${stamp}] ${clean}`;
    let nextMem = entry.agentMemory ? `${entry.agentMemory}\n${line}` : line;

    let attachment = await Zotero.Items.getAsync(reader.itemID);
    let info = await loadPaperMetaAndAnnotations(attachment);

    let mdText = buildMarkdownDocument({
      meta: info,
      outline: entry.outline,
      annotations: info.annotations,
      agentMemory: nextMem,
      pages: entry.pages
    });
    await IOUtils.writeUTF8(entry.filePath, mdText);
    entry.agentMemory = nextMem;
    entry.mdText = mdText;
    entry.meta.annotationsSig = info.annotationsSig;
    memCache.set(entry.attachmentKey, entry);

    return { saved: true, scope: "paper", attachmentKey: entry.attachmentKey, title: info.title, entry: line };
  }

  async function getPaperAgentMemoryFast(attachmentKey) {
    if (!attachmentKey) return "";
    let mem = memCache.get(attachmentKey);
    if (mem) return mem.agentMemory || "";
    let disk = await readPaperMdFromDisk(attachmentKey);
    if (disk) {
      memCache.set(attachmentKey, disk);
      return disk.agentMemory || "";
    }
    return "";
  }

  async function hasDiskCache(attachmentKey) {
    if (!attachmentKey) return false;
    if (memCache.has(attachmentKey)) return true;
    let p = getPaperMdPath(attachmentKey);
    if (!p) return false;
    try {
      return await IOUtils.exists(p);
    } catch (_e) {
      return false;
    }
  }

  return {
    getCacheDir,
    ensurePaperCacheForReader,
    readPaperMdFromDisk,
    readGlobalMemory,
    appendGlobalMemory,
    appendPaperMemory,
    getPaperAgentMemoryFast,
    hasDiskCache
  };
})();
