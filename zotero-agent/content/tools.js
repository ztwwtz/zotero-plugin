/* global Zotero, ZoteroAgentContext, ZoteroAgentMdCache */
"use strict";

var ZoteroAgentTools = (function () {
  const TOOL_DEFINITIONS = [
    {
      name: "get_pdf_outline",
      description:
        "Get the Table of Contents (section headings and 1-based page numbers) of the active PDF or another open PDF tab (backed by persistent local .md cache).",
      parameters: {
        type: "object",
        properties: {
          doc_index: {
            type: "integer",
            description: "Optional 1-based index from [Open Zotero Reader Tabs]. Omit for the active PDF."
          }
        }
      }
    },
    {
      name: "search_pdf",
      description:
        "Search across ALL pages of the active PDF (or specified open PDF tab) for keywords or phrases using the persistent local Markdown index. Returns matching 1-based page numbers and surrounding snippets.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Keywords or phrase to search inside the PDF."
          },
          doc_index: {
            type: "integer",
            description: "Optional 1-based index from [Open Zotero Reader Tabs]. Omit for the active PDF."
          },
          max_hits: {
            type: "integer",
            description: "Maximum matching pages to return (default 8, max 15)."
          }
        },
        required: ["query"]
      }
    },
    {
      name: "read_pdf_pages",
      description:
        "Read the full text of any 1-based page or page range (up to 6 pages per call) from the active PDF or another open PDF tab, backed by the persistent local .md cache.",
      parameters: {
        type: "object",
        properties: {
          start_page: {
            type: "integer",
            description: "1-based starting page number to read."
          },
          end_page: {
            type: "integer",
            description: "Optional 1-based ending page number (inclusive, max 6 pages per call)."
          },
          doc_index: {
            type: "integer",
            description: "Optional 1-based index from [Open Zotero Reader Tabs]. Omit for the active PDF."
          }
        },
        required: ["start_page"]
      }
    },
    {
      name: "get_annotations",
      description:
        "Read or search the user's highlights, comments, and tags on the active PDF (or another open PDF tab).",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Optional keyword filter across quote text, comment, or tag."
          },
          page: {
            type: "integer",
            description: "Optional 1-based page number filter."
          },
          doc_index: {
            type: "integer",
            description: "Optional 1-based index from [Open Zotero Reader Tabs]. Omit for the active PDF."
          }
        }
      }
    },
    {
      name: "search_library",
      description:
        "Search across the user's entire Zotero library (all papers, abstracts, tags, PDF annotations, and notes). Returns attachmentKey and whether a local .md full-text cache already exists.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search keywords (matches paper titles, abstracts, tags, annotation quotes, and comments)."
          },
          limit: {
            type: "integer",
            description: "Maximum results per category (default 8, max 15)."
          }
        },
        required: ["query"]
      }
    },
    {
      name: "read_cached_paper",
      description:
        "Read a previously cached paper's local .md knowledge file (even if that PDF tab is NOT currently open). Use attachment_key returned by search_library.",
      parameters: {
        type: "object",
        properties: {
          attachment_key: {
            type: "string",
            description: "Zotero attachment key (e.g. from search_library where hasMdCache is true)."
          },
          mode: {
            type: "string",
            enum: ["overview", "search", "pages"],
            description: "overview = outline + user annotations memory + agent memory; search = search full text; pages = read specific page range."
          },
          query: {
            type: "string",
            description: "Keyword query when mode is 'search'."
          },
          start_page: {
            type: "integer",
            description: "1-based start page when mode is 'pages'."
          },
          end_page: {
            type: "integer",
            description: "Optional 1-based end page (max 6 pages) when mode is 'pages'."
          }
        },
        required: ["attachment_key"]
      }
    },
    {
      name: "save_memory",
      description:
        "Persist an important reading takeaway, synthesis, or user preference into local Markdown memory so future sessions remember it automatically.",
      parameters: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description: "Concise, self-contained fact, takeaway, or preference to remember."
          },
          scope: {
            type: "string",
            enum: ["paper", "global"],
            description: "'paper' saves into the current paper's <attachmentKey>.md Agent Memory section; 'global' saves into global MEMORY.md for all conversations."
          },
          doc_index: {
            type: "integer",
            description: "Optional 1-based index from [Open Zotero Reader Tabs] when scope is 'paper'."
          }
        },
        required: ["content"]
      }
    }
  ];

  function resolveTargetReader(win, docIndex) {
    let readers = (Zotero.Reader && Array.isArray(Zotero.Reader._readers)) ? Zotero.Reader._readers.filter((r) => r && r.itemID) : [];
    if (readers.length === 0) return null;

    if (Number.isInteger(docIndex) && docIndex >= 1 && docIndex <= readers.length) {
      return readers[docIndex - 1];
    }
    let active = ZoteroAgentContext.getActiveReader(win);
    return active || readers[0];
  }

  function searchPagesArray(pages, query, maxHits) {
    let qLower = query.toLowerCase();
    let terms = qLower.split(/\s+/).filter((t) => t.length >= 2);
    if (terms.length === 0) terms = [qLower];

    let scored = [];
    for (let i = 0; i < pages.length; i++) {
      let text = pages[i];
      if (!text) continue;
      let lower = text.toLowerCase();

      let exactIdx = lower.indexOf(qLower);
      let matchedTerms = 0;
      let occurrences = 0;
      let firstIdx = exactIdx;

      for (let term of terms) {
        let pos = lower.indexOf(term);
        if (pos !== -1) {
          matchedTerms++;
          if (firstIdx === -1 || pos < firstIdx) firstIdx = pos;
          let count = 0;
          let cursor = pos;
          while (cursor !== -1 && count < 10) {
            count++;
            cursor = lower.indexOf(term, cursor + term.length);
          }
          occurrences += count;
        }
      }

      if (matchedTerms === 0) continue;
      let score = (exactIdx !== -1 ? 50 : 0) + matchedTerms * 15 + occurrences;
      let start = Math.max(0, firstIdx - 140);
      let end = Math.min(text.length, firstIdx + 320);
      let snippet = (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");

      scored.push({ page: i + 1, score, snippet });
    }

    scored.sort((a, b) => b.score - a.score || a.page - b.page);
    return {
      totalPages: pages.length,
      totalMatches: scored.length,
      hits: scored.slice(0, maxHits).map(({ page, snippet }) => ({ page, snippet }))
    };
  }

  function readPagesSlice(pages, startPageArg, endPageArg) {
    let pagesCount = pages.length;
    let startPage = Math.max(1, Math.min(pagesCount || 1, Number(startPageArg) || 1));
    let rawEnd = Number(endPageArg) || startPage;
    let endPage = Math.max(startPage, Math.min(pagesCount || startPage, Math.min(startPage + 5, rawEnd)));

    let pagesOut = [];
    let totalChars = 0;
    const MAX_OUT_CHARS = 16000;

    for (let p = startPage; p <= endPage; p++) {
      let text = pages[p - 1] || "";
      let trimmed = text.slice(0, Math.max(500, MAX_OUT_CHARS - totalChars));
      totalChars += trimmed.length;
      pagesOut.push({
        page: p,
        text: trimmed || "(No selectable text on this page)"
      });
      if (totalChars >= MAX_OUT_CHARS) break;
    }

    return { totalPages: pagesCount, startPage, endPage, pages: pagesOut };
  }

  async function toolGetPdfOutline(win, args) {
    let reader = resolveTargetReader(win, args && args.doc_index);
    if (!reader) return { error: "No open PDF reader tab found." };

    let entry = await ZoteroAgentMdCache.ensurePaperCacheForReader(reader);
    if (!entry) return { error: "PDF viewer document is not loaded yet." };

    let pdfView = ZoteroAgentContext.getPDFViewFromReader(reader);
    let currentPage = pdfView && pdfView.app ? Number(pdfView.app.page) || 1 : null;

    return {
      title: entry.meta.title,
      attachmentKey: entry.attachmentKey,
      pagesCount: entry.pagesCount,
      currentPage,
      outline: entry.outline || [],
      note:
        !entry.outline || entry.outline.length === 0
          ? "This PDF has no embedded outline. Use search_pdf or read_pdf_pages(1, 2)."
          : undefined
    };
  }

  async function toolSearchPdf(win, args) {
    let query = String((args && args.query) || "").trim();
    if (!query) return { error: "Missing search query." };

    let reader = resolveTargetReader(win, args && args.doc_index);
    if (!reader) return { error: "No open PDF reader tab found." };

    let entry = await ZoteroAgentMdCache.ensurePaperCacheForReader(reader);
    if (!entry || !entry.pages || entry.pages.length === 0) {
      return { error: "Failed to build or load PDF Markdown index." };
    }

    let maxHits = Math.max(1, Math.min(15, Number(args && args.max_hits) || 8));
    let res = searchPagesArray(entry.pages, query, maxHits);
    return {
      query,
      title: entry.meta.title,
      attachmentKey: entry.attachmentKey,
      ...res
    };
  }

  async function toolReadPdfPages(win, args) {
    let reader = resolveTargetReader(win, args && args.doc_index);
    if (!reader) return { error: "No open PDF reader tab found." };

    let entry = await ZoteroAgentMdCache.ensurePaperCacheForReader(reader);
    if (!entry || !entry.pages || entry.pages.length === 0) {
      return { error: "Failed to build or load PDF Markdown index." };
    }

    let slice = readPagesSlice(entry.pages, args && args.start_page, args && args.end_page);
    return {
      title: entry.meta.title,
      attachmentKey: entry.attachmentKey,
      ...slice
    };
  }

  async function toolGetAnnotations(win, args) {
    let reader = resolveTargetReader(win, args && args.doc_index);
    if (!reader || !reader.itemID) return { error: "No open PDF reader tab found." };
    let att = await Zotero.Items.getAsync(reader.itemID);
    if (!att) return { error: "Attachment not found." };

    let all = await ZoteroAgentContext.loadAnnotationsForAttachment(att);
    let q = String((args && args.query) || "").trim().toLowerCase();
    let pageFilter = args && args.page ? String(args.page).trim() : "";

    let filtered = all.filter((a) => {
      if (pageFilter && String(a.pageLabel || "").trim() !== pageFilter) return false;
      if (q) {
        let hay = `${a.text || ""} ${a.comment || ""} ${(a.tags || []).join(" ")}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });

    return {
      total: all.length,
      matched: filtered.length,
      annotations: filtered.slice(0, 40)
    };
  }

  async function toolSearchLibrary(_win, args) {
    let query = String((args && args.query) || "").trim();
    if (!query) return { error: "Missing search query." };

    let limit = Math.max(1, Math.min(15, Number(args && args.limit) || 8));
    let libraryID = Zotero.Libraries.userLibraryID;
    let lib = Zotero.Libraries.get(libraryID);
    if (lib && typeof lib.waitForDataLoad === "function") {
      await lib.waitForDataLoad("item");
    }

    let allItems = await Zotero.Items.getAll(libraryID, false, false, false);
    if (allItems.length > 0 && typeof Zotero.Items.loadDataTypes === "function") {
      await Zotero.Items.loadDataTypes(allItems);
    }

    let qLower = query.toLowerCase();
    let terms = qLower.split(/\s+/).filter((t) => t.length >= 2);
    if (terms.length === 0) terms = [qLower];

    const scoreText = (str) => {
      let s = String(str || "").toLowerCase();
      if (!s) return 0;
      let sc = s.includes(qLower) ? 20 : 0;
      let hits = 0;
      for (let t of terms) {
        if (s.includes(t)) hits++;
      }
      return hits > 0 ? sc + hits * 8 : 0;
    };

    let paperHits = [];
    let noteHits = [];

    for (let it of allItems) {
      if (!it || it.deleted) continue;
      if (it.isRegularItem && it.isRegularItem()) {
        let title = it.getField("title") || "";
        let abs = it.getField("abstractNote") || "";
        let tags = (it.getTags ? it.getTags() : []).map((t) => t.tag).filter(Boolean);
        let sc = scoreText(title) * 2 + scoreText(tags.join(" ")) * 1.5 + scoreText(abs);
        if (sc > 0) {
          paperHits.push({
            score: sc,
            item: it,
            title,
            year: it.getField("year") || it.getField("date") || "",
            tags,
            abstract: abs.slice(0, 280)
          });
        }
      } else if (it.isAnnotation && it.isAnnotation()) {
        let text = String(it.annotationText || "").trim();
        let comment = String(it.annotationComment || "").trim();
        let tags = (it.getTags ? it.getTags() : []).map((t) => t.tag).filter(Boolean);
        let sc = scoreText(comment) * 2 + scoreText(text) + scoreText(tags.join(" ")) * 1.5;
        if (sc > 0) {
          let paperTitle = "";
          let attKey = "";
          try {
            let att = it.parentItem;
            if (att) attKey = att.key || "";
            let p = att && att.parentItem ? att.parentItem : att;
            if (p) paperTitle = p.getField("title") || "";
          } catch (_e) {}
          noteHits.push({
            score: sc,
            paperTitle,
            attachmentKey: attKey,
            page: it.annotationPageLabel || "",
            tags,
            quote: text.slice(0, 200),
            comment: comment.slice(0, 280)
          });
        }
      } else if (it.isNote && it.isNote()) {
        let raw = String(it.getNote ? it.getNote() : "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (raw.startsWith("[NoteMap Config]")) continue;
        let tags = (it.getTags ? it.getTags() : []).map((t) => t.tag).filter(Boolean);
        let sc = scoreText(raw) + scoreText(tags.join(" ")) * 1.5;
        if (sc > 0) {
          let paperTitle = "";
          try {
            if (it.parentItem) paperTitle = it.parentItem.getField("title") || "";
          } catch (_e) {}
          noteHits.push({
            score: sc,
            paperTitle,
            page: "note",
            tags,
            comment: raw.slice(0, 320)
          });
        }
      }
    }

    paperHits.sort((a, b) => b.score - a.score);
    noteHits.sort((a, b) => b.score - a.score);

    let topPapers = [];
    for (let h of paperHits.slice(0, limit)) {
      let attachmentKey = "";
      let hasMdCache = false;
      try {
        if (typeof h.item.getBestAttachment === "function") {
          let best = await h.item.getBestAttachment();
          if (best && best.key) {
            attachmentKey = best.key;
            hasMdCache = await ZoteroAgentMdCache.hasDiskCache(attachmentKey);
          }
        }
      } catch (_e) {}
      topPapers.push({
        title: h.title,
        year: h.year,
        tags: h.tags,
        abstract: h.abstract,
        attachmentKey: attachmentKey || undefined,
        hasMdCache
      });
    }

    return {
      query,
      papers: topPapers,
      annotationsAndNotes: noteHits.slice(0, limit).map(({ score: _s, ...rest }) => rest)
    };
  }

  async function toolReadCachedPaper(_win, args) {
    let key = String((args && args.attachment_key) || "").trim();
    if (!key) return { error: "Missing attachment_key." };

    let disk = await ZoteroAgentMdCache.readPaperMdFromDisk(key);
    if (!disk) {
      return {
        error: `No cached Markdown found for attachmentKey=${key}. Open that PDF tab first so Agent can index it.`
      };
    }

    let mode = String((args && args.mode) || "overview").toLowerCase();
    if (mode === "search") {
      let q = String((args && args.query) || "").trim();
      if (!q) return { error: "Missing query for mode='search'." };
      return {
        title: disk.meta.title,
        attachmentKey: key,
        query: q,
        ...searchPagesArray(disk.pages, q, 8)
      };
    }
    if (mode === "pages") {
      return {
        title: disk.meta.title,
        attachmentKey: key,
        ...readPagesSlice(disk.pages, args && args.start_page, args && args.end_page)
      };
    }

    // overview: outline + annotations memory + agent memory
    let annMatch = String(disk.mdText || "").match(/## User Annotations Memory\r?\n([\s\S]*?)(?=\r?\n## Agent Memory|$)/);
    let annotationsMemory = annMatch ? annMatch[1].trim().slice(0, 6000) : "";
    return {
      title: disk.meta.title,
      authors: disk.meta.authors,
      year: disk.meta.year,
      attachmentKey: key,
      pagesCount: disk.pagesCount,
      outline: disk.outline || [],
      annotationsMemory,
      agentMemory: disk.agentMemory || ""
    };
  }

  async function toolSaveMemory(win, args) {
    let content = String((args && args.content) || "").trim();
    if (!content) return { error: "Missing memory content." };
    let scope = String((args && args.scope) || "paper").toLowerCase();

    if (scope === "global") {
      return ZoteroAgentMdCache.appendGlobalMemory(content);
    }

    let reader = resolveTargetReader(win, args && args.doc_index);
    if (!reader) {
      // Fallback to global memory if no PDF tab is open
      return ZoteroAgentMdCache.appendGlobalMemory(content);
    }
    return ZoteroAgentMdCache.appendPaperMemory(reader, content);
  }

  async function executeTool(win, name, rawArgs) {
    let args = {};
    if (typeof rawArgs === "string" && rawArgs.trim()) {
      try {
        args = JSON.parse(rawArgs);
      } catch (_e) {}
    } else if (rawArgs && typeof rawArgs === "object") {
      args = rawArgs;
    }

    switch (name) {
      case "get_pdf_outline":
        return toolGetPdfOutline(win, args);
      case "search_pdf":
        return toolSearchPdf(win, args);
      case "read_pdf_pages":
        return toolReadPdfPages(win, args);
      case "get_annotations":
        return toolGetAnnotations(win, args);
      case "search_library":
        return toolSearchLibrary(win, args);
      case "read_cached_paper":
        return toolReadCachedPaper(win, args);
      case "save_memory":
        return toolSaveMemory(win, args);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  function summarizeToolCall(name, rawArgs, result) {
    let args = {};
    if (typeof rawArgs === "string") {
      try {
        args = JSON.parse(rawArgs);
      } catch (_e) {}
    } else if (rawArgs && typeof rawArgs === "object") {
      args = rawArgs;
    }

    if (name === "get_pdf_outline") {
      let n = result && Array.isArray(result.outline) ? result.outline.length : null;
      return n !== null ? `读取目录 (${n} 节)` : "读取 PDF 目录 (.md)";
    }
    if (name === "search_pdf") {
      let q = args.query || "";
      if (result && Array.isArray(result.hits)) {
        let pages = result.hits.slice(0, 5).map((h) => "P." + h.page).join(", ");
        return `全文检索 "${q}" → ${result.totalMatches} 处${pages ? " (" + pages + ")" : ""}`;
      }
      return `全文检索 "${q}"`;
    }
    if (name === "read_pdf_pages") {
      let s = args.start_page || "?";
      let e = args.end_page && args.end_page !== s ? `-${args.end_page}` : "";
      return `读取第 P.${s}${e} 页`;
    }
    if (name === "get_annotations") {
      let q = args.query ? ` "${args.query}"` : args.page ? ` P.${args.page}` : "";
      let n = result && Number.isFinite(result.matched) ? ` (${result.matched} 条)` : "";
      return `查询批注${q}${n}`;
    }
    if (name === "search_library") {
      let q = args.query || "";
      if (result && Array.isArray(result.papers)) {
        return `检索文库 "${q}" → ${result.papers.length} 文献 / ${(result.annotationsAndNotes || []).length} 批注`;
      }
      return `检索 Zotero 文库 "${q}"`;
    }
    if (name === "read_cached_paper") {
      let t = (result && result.title) || args.attachment_key || "";
      return `读取已缓存论文 MD: ${t.slice(0, 26)}`;
    }
    if (name === "save_memory") {
      let scope = (result && result.scope) || args.scope || "paper";
      return scope === "global" ? "保存全局记忆 (MEMORY.md)" : "保存论文记忆 (.md)";
    }
    return name;
  }

  return {
    TOOL_DEFINITIONS,
    executeTool,
    summarizeToolCall,
    resolveTargetReader
  };
})();
