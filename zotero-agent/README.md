# Zotero AI Agent

An independent full-height right-side AI Agent chat sidebar for **Zotero 7 – 10**.

## Features / 功能特性

- **Independent Resizable Right Drawer / 独立全高右侧抽屉**：Toggle from the top-right tab bar (`✦ AI`), the PDF reader toolbar (`✦`), or `Ctrl+Shift+A`, with smooth drag-to-resize and width persistence.
- **Multi-Protocol Streaming & Fetch Models / 多协议流式对话与一键拉取模型**：
  - Unified **OpenAI** protocol (auto-routes `/v1/chat/completions` and `/v1/responses` for Codex models, plus DeepSeek, custom proxies, and local Ollama), **Google Gemini** native API, and **Anthropic Claude** native API.
  - 1-click **Fetch Available Models** with instant filter & chip selection, collapsible reasoning/thinking blocks, and mid-stream Stop.
- **1-Click PDF Selection Actions / PDF 划词快捷操作**：Select any text in a PDF to pop up **译 (Translate)**, **解 (Explain)**, and **问 (Quote & Ask)** directly into the Agent sidebar.
- **Live Multi-Document Context / 自动感知当前页、批注与所有已打开文档**：Automatically extracts the active PDF's current page text (`.textLayer` + PDF.js fallback), your annotations on the paper, metadata, and all open reader tabs (each independently toggleable per chat).
- **Searchable Local Chat History / 多组本机历史对话**：Auto-archives conversations to a dedicated local JSON file (`zotero-agent-history.json`, zero Zotero cloud quota used) with instant search, resume, and delete via `🕒`.

## Build / 构建打包

```bash
python build.py
```
