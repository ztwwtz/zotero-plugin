"use strict";

var ZoteroAgentMarkdown = (function () {
  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (s) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[s]));
  }

  function renderInline(text) {
    let s = escapeHtml(text);
    // Inline code first using placeholder tokens so markdown inside code is untouched
    let codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_m, code) => {
      let idx = codes.push(`<code>${code}</code>`) - 1;
      return `\u0000CODE${idx}\u0000`;
    });
    // Bold + italic
    s = s.replace(/\*\*\*([^\*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*([^\*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^\*\n]+)\*/g, "<em>$1</em>");
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    // Links [label](https://...)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    // Restore inline codes
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codes[Number(idx)] || "");
    return s;
  }

  function render(markdownText) {
    let src = String(markdownText || "").replace(/\r\n/g, "\n");
    if (!src.trim()) return "";

    // Extract fenced code blocks first
    let fences = [];
    src = src.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
      let safeLang = escapeHtml(lang || "");
      let safeCode = escapeHtml(code.replace(/\n$/, ""));
      let html =
        `<div class="md-code-block">` +
        `<div class="md-code-head"><span>${safeLang || "code"}</span><button type="button" class="md-copy-code">Copy</button></div>` +
        `<pre><code>${safeCode}</code></pre></div>`;
      let idx = fences.push(html) - 1;
      return `\n\u0000FENCE${idx}\u0000\n`;
    });

    let lines = src.split("\n");
    let out = [];
    let i = 0;

    while (i < lines.length) {
      let line = lines[i];
      let trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Fenced block placeholder
      let fenceMatch = trimmed.match(/^\u0000FENCE(\d+)\u0000$/);
      if (fenceMatch) {
        out.push(fences[Number(fenceMatch[1])] || "");
        i++;
        continue;
      }

      // Horizontal rule
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        out.push("<hr/>");
        i++;
        continue;
      }

      // Heading
      let hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        let lvl = Math.min(4, hMatch[1].length);
        out.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith(">")) {
        let qLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        out.push(`<blockquote>${qLines.map((l) => renderInline(l)).join("<br/>")}</blockquote>`);
        continue;
      }

      // Markdown table
      if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const splitRow = (row) =>
          row
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        let headers = splitRow(lines[i]);
        i += 2;
        let rows = [];
        while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("\u0000FENCE")) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        let thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
        let tbody = `<tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody>`;
        out.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        let items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*+]\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        let items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Paragraph (collect consecutive plain lines)
      let pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4}\s+|[-*+]\s+|\d+\.\s+|>|-{3,}$|\u0000FENCE\d+\u0000$)/.test(lines[i].trim())
      ) {
        pLines.push(renderInline(lines[i].trim()));
        i++;
      }
      if (pLines.length > 0) {
        out.push(`<p>${pLines.join("<br/>")}</p>`);
      }
    }

    return out.join("");
  }

  return { render, escapeHtml };
})();
