# Zotero Card View

A standalone **Zotero 7 – 10** plugin that transforms Zotero's main library items pane into a clean **PDF cover card grid**, with 1-click toggling back to classic list view.

## Preview / 界面预览

![Zotero Card View](../docs/images/cardview-library.png)

## Features / 功能特性

- **1-Click List / Card Toggle / 一键切换**：Toolbar button & `View` (`视图`) menu shortcut to switch between classic list view and card grid anytime (remembers your preference).
- **Real PDF Page-1 Covers / 真实 PDF 首页封面**：Renders page 1 of local PDF attachments via Zotero's built-in PDF.js in a background worker, with `IntersectionObserver` lazy loading and persistent local disk caching (`zotero-cardview-covers`).
- **Customizable Density & Aspect Ratio / 卡片尺寸与封面比例**：Instant switches for `S / M / L` card sizes and `16:10` (landscape slides) / `3:4` (portrait papers) cover ratios.
- **100% Native Zotero Integration / 完整原生交互**：
  - Syncs live with Zotero Collections, Quick Search, bottom-left tag selector, and sorting.
  - Single-click selects item (syncs right-hand Item Pane), `Ctrl/Cmd` & `Shift` multi-select supported.
  - Double-click or click `PDF ↗` opens the PDF directly in Zotero Reader.
  - Right-click opens Zotero's full native item context menu.
  - Drag cards directly onto Collections in the left sidebar, or drop external PDF files onto the card grid.

## Build / 构建打包

```bash
python build.py
```

Generates `dist/zotero-cardview-<version>.xpi` and updates `update.json`.

## Install / 安装方法

1. Open Zotero 7–10 → `Tools` (`工具`) → `Plugins` (`插件`).
2. Click the gear icon → `Install Plugin From File...`.
3. Select the built `.xpi` file.
