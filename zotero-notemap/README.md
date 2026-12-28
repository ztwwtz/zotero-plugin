# Zotero NoteMap

A Zotero 7–10 plugin providing **PDF Card Search with real page-1 covers**, **multi-tag OR/AND retrieval**, **Unified Controlled Tag Manager**, **dropdown-only annotation tagging**, **cross-device Zotero account config sync**, and **multi-language UI** (`简体中文` / `繁體中文` / `English`).

## Preview / 界面预览

![PDF Card Search](../docs/images/notemap-search.png)

![PDF Annotation Detail View](../docs/images/notemap-detail.png)

## Features / 功能特性

- **PDF Card Search / 检索**：
  - **Compact PDF Cover Cards**: Every PDF is rendered as a compact card with its real page-1 thumbnail (rendered via Zotero's built-in PDF.js in a background worker with lazy loading and local disk cache), hit count, tags, and 1-click `PDF ↗` open.
  - **Multi-Dimensional Filtering**: Filter by Zotero Collection (including subcollections), full-text keyword search, item kind (`All` / `PDF Annotation` / `Note`), and multi-tag `OR / AND` logic.
  - **Click-In Vertical Detail View**: Click any PDF card to inspect all matching annotations and notes in clean vertical page order, with per-PDF sub-tag filtering, 1-click jump back to exact PDF highlights, and inline controlled tag editing (`Esc` or `← Back` to return).
- **Unified Tag Manager / 统一标签管理**：Organize standard tags into groups with custom colors and descriptions; global rename, merge, delete, audit unmanaged legacy tags, and batch-tag untagged annotations/notes.
- **Controlled Dropdown Tagging / 注释受控下拉打标**：Replaces free-text tag inputs on PDF annotations and notes with a collapsible grouped dropdown menu — preventing duplicate or misspelled tags.
- **Account Sync / 账号跨设备自动同步**：Automatically syncs your tag taxonomy across computers via a dedicated hidden Zotero config note (`[NoteMap Config]`, metadata sync, zero attachment storage cost).
- **Multi-Language / 多语言支持**：Automatically follows Zotero's UI locale (`zh-CN`, `zh-TW`, `en-US`) with instant in-app switching.

## Build / 构建打包

Requires Python 3:

```bash
python build.py
```

The packaged `.xpi` will be generated in `dist/zotero-notemap-<version>.xpi` and `update.json` will be updated automatically.

## Install / 安装方法

1. Open Zotero 7–10 → `Tools` (`工具`) → `Plugins` (`插件`).
2. Click the gear icon → `Install Plugin From File...`.
3. Select the built `.xpi` file.
