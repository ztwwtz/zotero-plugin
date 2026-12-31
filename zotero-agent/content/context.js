/* global Zotero */
"use strict";

var ZoteroAgentContext = (function () {
  const MAX_PAGE_CHARS = 7500;
  const MAX_ANNOTATIONS_CHARS = 5000;
  const MAX_OTHER_TAB_PAGE_CHARS = 2200;
  const MAX_OTHER_TABS_WITH_EXCERPT = 4;

  function getActiveReader(win) {
    try {
      let selectedID = win && win.Zotero_Tabs && win.Zotero_Tabs.selectedID;
      if (selectedID && Zotero.Reader && typeof Zotero.Reader.getByTabID === "function") {
        let r = Zotero.Reader.getByTabID(selectedID);
        if (r) return r;
      }
      if (selectedID && Zotero.Reader && Array.isArray(Zotero.Reader._readers)) {
        let r = Zotero.Reader._readers.find((x) => x && x.tabID === selectedID);
        if (r) return r;
      }
    } catch (_e) {}
    return null;
  }

  function getPDFViewFromReader(reader) {
    if (!reader || !reader._iframeWindow) return null;
    try {
      let doc = reader._iframeWindow.document;
      let iframes = doc ? [...doc.querySelectorAll("iframe")] : [];
      for (let frame of iframes) {
        try {
          let cw = frame.contentWindow;
          let app = (cw && cw.wrappedJSObject && cw.wrappedJSObject.PDFViewerApplication) || (cw && cw.PDFViewerApplication);
          if (app && app.pdfDocument) {
            return { app, doc: frame.contentDocument || (cw && cw.document) || null };
          }
        } catch (_e) {}
      }
      let pv = reader._internalReader && reader._internalReader._primaryView;
      if (pv && pv._iframeWindow) {
        let cw = pv._iframeWindow;
        let app = (cw.wrappedJSObject && cw.wrappedJSObject.PDFViewerApplication) || cw.PDFViewerApplication;
        if (app && app.pdfDocument) {
          return { app, doc: cw.document || null };
        }
      }
    } catch (_e) {}
    return null;
  }

  function extractPageTextFromDOM(pdfDoc, pageNumber) {
    if (!pdfDoc || !pageNumber) return "";
    try {
      let textLayer = pdfDoc.querySelector(`.page[data-page-number="${pageNumber}"] .textLayer`);
      if (!textLayer) return "";
      let parts = [];
      let curLine = "";
      for (let node of textLayer.childNodes) {
        let tag = node.nodeName ? String(node.nodeName).toUpperCase() : "";
        if (tag === "BR") {
          if (curLine.trim()) parts.push(curLine.trim());
          curLine = "";
          continue;
        }
        let txt = String(node.textContent || "");
        if (!txt) continue;
        if (curLine && !curLine.endsWith(" ") && !txt.startsWith(" ")) {
          curLine += " ";
        }
        curLine += txt;
      }
      if (curLine.trim()) parts.push(curLine.trim());
      let joined = parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      if (!joined) {
        joined = String(textLayer.textContent || "").replace(/[ \t]+/g, " ").trim();
      }
      return joined;
    } catch (_e) {
      return "";
    }
  }

  async function extractPageText(pdfView, pageNumber) {
    if (!pdfView || !pageNumber) return "";
    // 1. Fast, Xray-safe DOM textLayer extraction (matches exactly what is on screen)
    let domText = extractPageTextFromDOM(pdfView.doc, pageNumber);
    if (domText && domText.length >= 20) {
      return domText;
    }
    // 2. Fallback: PDF.js getTextContent with Components.utils.waiveXrays
    try {
      let pdfApp = pdfView.app;
      if (!pdfApp || !pdfApp.pdfDocument) return domText;
      let rawPage = await pdfApp.pdfDocument.getPage(pageNumber);
      let page = typeof Components !== "undefined" && Components.utils ? Components.utils.waiveXrays(rawPage) : rawPage;
      let rawTc = await page.getTextContent();
      let tc = typeof Components !== "undefined" && Components.utils ? Components.utils.waiveXrays(rawTc) : rawTc;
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
      let pdfText = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      return pdfText || domText;
    } catch (e) {
      Zotero.logError(e);
      return domText;
    }
  }

  async function loadAnnotationsForAttachment(attachment) {
    if (!attachment || typeof attachment.getAnnotations !== "function") return [];
    try {
      let anns = attachment.getAnnotations() || [];
      if (anns.length > 0 && typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes(anns);
      }
      let out = [];
      for (let ann of anns) {
        if (!ann || ann.deleted) continue;
        let pageLabel = ann.annotationPageLabel || "";
        let text = String(ann.annotationText || "").trim();
        let comment = String(ann.annotationComment || "").trim();
        let tags = (ann.getTags ? ann.getTags() : []).map((t) => t.tag).filter(Boolean);
        if (!text && !comment) continue;
        out.push({ pageLabel, text, comment, tags });
      }
      return out;
    } catch (e) {
      Zotero.logError(e);
      return [];
    }
  }

  async function collectOpenReaderTabs(win, activeReader) {
    let tabs = [];
    try {
      let readers = (Zotero.Reader && Array.isArray(Zotero.Reader._readers)) ? Zotero.Reader._readers : [];
      let selectedID = win && win.Zotero_Tabs && win.Zotero_Tabs.selectedID;
      let otherWithExcerpt = 0;

      for (let r of readers) {
        if (!r || !r.itemID) continue;
        let isActive = (activeReader && r === activeReader) || (selectedID && r.tabID === selectedID);
        let att = null;
        let parent = null;
        let title = "";
        let year = "";
        let abstractNote = "";
        let pageNumber = null;
        let pagesCount = null;
        let pageExcerpt = "";

        try {
          att = await Zotero.Items.getAsync(r.itemID);
          if (att && typeof Zotero.Items.loadDataTypes === "function") {
            await Zotero.Items.loadDataTypes([att]);
          }
          if (att && att.parentItem) {
            parent = att.parentItem;
            if (typeof Zotero.Items.loadDataTypes === "function") {
              await Zotero.Items.loadDataTypes([parent]);
            }
          }
          let primary = parent || att;
          if (primary) {
            title = primary.getField("title") || (att && att.attachmentFilename) || "";
            year = primary.getField("year") || primary.getField("date") || "";
            abstractNote = primary.getField("abstractNote") || "";
          }
        } catch (_e) {}

        let pdfView = getPDFViewFromReader(r);
        if (pdfView && pdfView.app) {
          pageNumber = Number(pdfView.app.page) || 1;
          pagesCount = Number(pdfView.app.pagesCount) || null;
          if (!isActive && otherWithExcerpt < MAX_OTHER_TABS_WITH_EXCERPT) {
            let txt = await extractPageText(pdfView, pageNumber);
            if (txt) {
              pageExcerpt = txt.slice(0, MAX_OTHER_TAB_PAGE_CHARS);
              otherWithExcerpt++;
            }
          }
        }

        if (title) {
          tabs.push({
            tabID: r.tabID || "",
            itemID: (parent || att) ? (parent || att).id : r.itemID,
            title,
            year,
            abstractNote: !isActive && abstractNote ? abstractNote.slice(0, 450) : "",
            pageNumber,
            pagesCount,
            pageExcerpt,
            isActive: !!isActive
          });
        }
      }
    } catch (e) {
      Zotero.logError(e);
    }
    return tabs;
  }

  async function getActiveContext(win) {
    let reader = getActiveReader(win);
    let attachment = null;
    let parentItem = null;
    let pageNumber = null;
    let pagesCount = null;
    let pageText = "";

    if (reader && reader.itemID) {
      try {
        attachment = await Zotero.Items.getAsync(reader.itemID);
        if (attachment && typeof Zotero.Items.loadDataTypes === "function") {
          await Zotero.Items.loadDataTypes([attachment]);
        }
        if (attachment && attachment.parentItem) {
          parentItem = attachment.parentItem;
          if (typeof Zotero.Items.loadDataTypes === "function") {
            await Zotero.Items.loadDataTypes([parentItem]);
          }
        }
      } catch (e) {
        Zotero.logError(e);
      }

      let pdfView = getPDFViewFromReader(reader);
      if (pdfView && pdfView.app) {
        pageNumber = Number(pdfView.app.page) || 1;
        pagesCount = Number(pdfView.app.pagesCount) || null;
        pageText = await extractPageText(pdfView, pageNumber);
      }
    } else if (win && win.ZoteroPane && typeof win.ZoteroPane.getSelectedItems === "function") {
      try {
        let sel = win.ZoteroPane.getSelectedItems() || [];
        if (sel.length > 0) {
          let first = sel[0];
          if (typeof Zotero.Items.loadDataTypes === "function") {
            await Zotero.Items.loadDataTypes([first]);
          }
          if (first.isAttachment && first.isAttachment()) {
            attachment = first;
            parentItem = first.parentItem || null;
            if (parentItem && typeof Zotero.Items.loadDataTypes === "function") {
              await Zotero.Items.loadDataTypes([parentItem]);
            }
          } else if (first.isRegularItem && first.isRegularItem()) {
            parentItem = first;
            if (typeof first.getBestAttachment === "function") {
              attachment = await first.getBestAttachment();
            }
          }
        }
      } catch (e) {
        Zotero.logError(e);
      }
    }

    let primary = parentItem || attachment;
    let docKey = primary ? `item-${primary.id}` : "general";
    let title = "";
    let creators = "";
    let year = "";
    let abstractNote = "";
    let tags = [];

    if (primary) {
      try {
        title = primary.getField("title") || (attachment && attachment.attachmentFilename) || "";
        year = primary.getField("year") || primary.getField("date") || "";
        abstractNote = primary.getField("abstractNote") || "";
        if (typeof primary.getCreators === "function") {
          creators = primary
            .getCreators()
            .slice(0, 6)
            .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ") || c.name || "")
            .filter(Boolean)
            .join(", ");
        }
        tags = (primary.getTags ? primary.getTags() : []).map((t) => t.tag).filter(Boolean);
      } catch (_e) {}
    }

    let annotations = attachment ? await loadAnnotationsForAttachment(attachment) : [];
    let openTabs = await collectOpenReaderTabs(win, reader);
    let globalMemory = "";
    let paperMemory = "";
    try {
      if (typeof ZoteroAgentMdCache !== "undefined") {
        globalMemory = await ZoteroAgentMdCache.readGlobalMemory();
        if (attachment && attachment.key) {
          paperMemory = await ZoteroAgentMdCache.getPaperAgentMemoryFast(attachment.key);
        }
      }
    } catch (_e) {}

    return {
      docKey,
      hasReader: !!reader,
      itemID: primary ? primary.id : null,
      attachmentID: attachment ? attachment.id : null,
      attachmentKey: attachment ? attachment.key : "",
      title,
      creators,
      year,
      abstractNote,
      tags,
      pageNumber,
      pagesCount,
      pageText,
      annotations,
      openTabs,
      globalMemory,
      paperMemory
    };
  }

  function buildSystemPromptWithContext(baseSystemPrompt, ctx, options) {
    let sections = [baseSystemPrompt];
    let hasOpenTabs = !!(ctx && Array.isArray(ctx.openTabs) && ctx.openTabs.length > 0);
    let hasMemory = !!(ctx && (ctx.globalMemory || ctx.paperMemory));
    if (!ctx || (!ctx.title && !ctx.pageText && (!ctx.annotations || ctx.annotations.length === 0) && !hasOpenTabs && !hasMemory)) {
      return sections.join("\n\n");
    }

    let contextBlocks = [];

    if (ctx.globalMemory) {
      contextBlocks.push("[Global Agent Memory (MEMORY.md)]\n" + ctx.globalMemory.slice(0, 3000));
    }

    if (ctx.paperMemory) {
      contextBlocks.push("[Saved Agent Memory for Current Paper]\n" + ctx.paperMemory.slice(0, 3000));
    }

    if (options.includeOpenTabs && hasOpenTabs) {
      let tabLines = [];
      for (let i = 0; i < ctx.openTabs.length; i++) {
        let tb = ctx.openTabs[i];
        let marker = tb.isActive ? "[ACTIVE] " : "";
        let pageInfo = tb.pageNumber ? ` (Page ${tb.pageNumber}${tb.pagesCount ? "/" + tb.pagesCount : ""})` : "";
        let yearInfo = tb.year ? ` [${tb.year}]` : "";
        tabLines.push(`${i + 1}. ${marker}${tb.title}${yearInfo}${pageInfo}`);
        if (!tb.isActive && tb.abstractNote) {
          tabLines.push(`   Abstract: ${tb.abstractNote}`);
        }
        if (!tb.isActive && tb.pageExcerpt) {
          tabLines.push(`   Current Page Excerpt:\n   ${tb.pageExcerpt.replace(/\n/g, "\n   ")}`);
        }
      }
      contextBlocks.push(`[Open Zotero Reader Tabs (${ctx.openTabs.length})]\n` + tabLines.join("\n"));
    }

    if (options.includeMetadata && ctx.title) {
      let meta = [`Title: ${ctx.title}`];
      if (ctx.creators) meta.push(`Authors: ${ctx.creators}`);
      if (ctx.year) meta.push(`Date: ${ctx.year}`);
      if (ctx.tags && ctx.tags.length > 0) meta.push(`Tags: ${ctx.tags.join(", ")}`);
      if (ctx.abstractNote) meta.push(`Abstract: ${ctx.abstractNote.slice(0, 1500)}`);
      contextBlocks.push("[Paper Metadata]\n" + meta.join("\n"));
    }

    if (options.includeFullPdf && ctx.fullPdfText) {
      contextBlocks.push(
        `[Full PDF Text (${ctx.pagesCount || "?"} pages)]\n` + ctx.fullPdfText
      );
    } else if (options.includePageContext && (ctx.pageNumber || ctx.pageText)) {
      let pageHeader = ctx.pageNumber
        ? `[Current PDF Reader Page: Page ${ctx.pageNumber}${ctx.pagesCount ? " of " + ctx.pagesCount : ""}]`
        : "[Current PDF Reader Page]";
      let body = ctx.pageText
        ? ctx.pageText.slice(0, MAX_PAGE_CHARS)
        : "(No selectable text extracted on this page — it may be an image/diagram page.)";
      contextBlocks.push(pageHeader + "\n" + body);
    }

    if (options.includeAnnotations && ctx.annotations && ctx.annotations.length > 0) {
      let lines = [];
      let total = 0;
      for (let a of ctx.annotations) {
        let parts = [];
        if (a.pageLabel) parts.push(`p.${a.pageLabel}`);
        if (a.tags && a.tags.length) parts.push(`[${a.tags.join(", ")}]`);
        if (a.text) parts.push(`Quote: "${a.text.slice(0, 260)}"`);
        if (a.comment) parts.push(`Note: ${a.comment.slice(0, 360)}`);
        let line = "- " + parts.join(" | ");
        if (total + line.length > MAX_ANNOTATIONS_CHARS) break;
        lines.push(line);
        total += line.length;
      }
      if (lines.length > 0) {
        contextBlocks.push(`[User's Existing Annotations (${lines.length}/${ctx.annotations.length})]\n` + lines.join("\n"));
      }
    }

    if (contextBlocks.length > 0) {
      sections.push("=== Active Zotero Document Context ===\n" + contextBlocks.join("\n\n"));
    }

    return sections.join("\n\n");
  }

  return {
    getActiveReader,
    getPDFViewFromReader,
    extractPageText,
    loadAnnotationsForAttachment,
    getActiveContext,
    buildSystemPromptWithContext
  };
})();
