# Zotero AI Agent

An independent full-height right-side AI Agent chat sidebar for **Zotero 7 – 10**.

## Features / 功能特性

- **Native Antigravity (`agy`) CLI Integration / 原生集成 Antigravity (`agy`)**：Built-in status check, 1-click CLI install, 1-click browser OAuth login, model picker, and direct subprocess streaming with zero external bridge server (also supports adding custom OpenAI / Codex Responses, Google Gemini, Anthropic Claude, DeepSeek, or local Ollama profiles in Settings).
- **Independent Resizable Right Drawer / 独立全高右侧抽屉**：Toggle from the top-right tab bar (`✦ AI`), the PDF reader toolbar (`✦`), or `Ctrl+Shift+A`, with drag-to-resize and width persistence.
- **1-Click Selection Popup & Right-Click Context Menus / 划词浮窗与右键提问**：Select text in any PDF for **译 / 解 / 问** popup buttons, or right-click on text, blank pages, or existing annotations to ask/translate/explain directly.
- **Autonomous Agent Tools + Local Markdown Knowledge & Memory Cache / 自主读整本 PDF 与本地 `.md` 知识库记忆**：
  - On-demand local `<attachmentKey>.md` cache in `zotero-agent-cache/` (zero Zotero cloud quota used) containing PDF outline, **User Annotations Memory**, preserved **Agent Memory**, and full page text, plus cross-paper global `MEMORY.md`.
  - Native tools: `get_pdf_outline`, `search_pdf`, `read_pdf_pages`, `get_annotations`, `search_library`, `read_cached_paper`, and `save_memory`.
- **Context Meter, Token Usage, Compact & Clear Controls / 上下文监控、压缩与清理**：Live context-window bar, per-reply & session token counters, 1-click **压缩 (Compact)**, **清上下文 (Clear Context divider)**, **清记录 (Clear Chat)**, and searchable local chat history (`🕒`).

## Build / 构建打包

```bash
python build.py
```
