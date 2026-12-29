# Zotero Storage Meter

An always-visible remaining storage space indicator for **Zotero 7 – 10** placed right next to the top-right sync button.

## Features / 功能特性

- **Always-Visible Pill / 全局常驻剩余空间胶囊**：Displays remaining quota + mini progress bar across all tabs (Library, Card View, PDF Reader), turning amber at ≥ 80% and red at ≥ 95%.
- **Accurate Synced-File Breakdown / 空间构成明细**：Separately tracks PDFs, Web Snapshots, Note Images, and **unemptied Trash** (which still consumes Zotero cloud quota), while excluding Linked Files and `.zotero-*` local index caches.
- **Plan Presets & Calibration / 套餐档位与校准**：Supports `300 MB (Free)`, `2 GB`, `6 GB`, `Unlimited`, custom MB quota, and optional cloud offset calibration (MB).
- **Largest Attachments Top 15 / 大文件排行**：Click any large attachment to locate it immediately in your Zotero library.
- **Multi-Language & Dark Mode / 多语言与深色模式**：Supports `zh-CN`, `zh-TW`, and `en-US` automatically following Zotero's locale.

## Build / 构建打包

```bash
python build.py
```
