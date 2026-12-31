# zotero-plugin

A collection of custom plugins for **Zotero 7 – 10** (Gecko 115 – 140).

## Plugins / 插件列表

| Plugin | Version | Description / 简介 | Latest Release |
|---|---|---|---|
| [zotero-notemap](./zotero-notemap) | `0.3.6` | Compact PDF card search with real page-1 PDF covers, multi-tag OR/AND retrieval, vertical annotation detail view, unified controlled tag manager, dropdown-only tagging, grouped & colored PDF reader sidebar tag filter, Zotero account sync, and multi-language UI (`zh-CN` / `zh-TW` / `en-US`).<br/>带真实首页封面的 PDF 卡片检索、多维标签或/且筛选、纵向注释详情、统一标签管理、受控下拉打标、PDF 阅读器底栏分组标签筛选、Zotero 账号同步与多语言界面。 | [notemap-v0.3.6](https://github.com/ztwwtz/zotero-plugin/releases/tag/notemap-v0.3.6) |
| [zotero-cardview](./zotero-cardview) | `0.1.1` | Standalone main library PDF cover card view with 1-click list/card toggle, uniform-height PDF cover cards + local disk cache, customizable card size (`S/M/L`) and cover ratio (`16:10` / `3:4`), native context menu, and drag-to-collection support.<br/>独立主界面 PDF 封面卡片视图插件，一键切换列表/卡片、等高真实首页封面与本地缓存、卡片尺寸与横竖版比例切换、完整支持原生右键菜单与拖拽归类。 | [cardview-v0.1.1](https://github.com/ztwwtz/zotero-plugin/releases/tag/cardview-v0.1.1) |
| [zotero-storage-meter](./zotero-storage-meter) | `0.1.2` | Always-visible remaining Zotero subscription storage indicator next to the top-right sync button, aligned with Zotero's official MB quota calculation (`300 / 2000 / 6000 MB`), clean data-first popup with collapsible plan settings, breakdown by file type & unemptied Trash, Top 15 largest attachments, and multi-language UI.<br/>右上角同步按钮旁常驻订阅剩余空间显示，精确对齐 Zotero 官网配额口径（`300 / 2000 / 6000 MB`），纯净数据主面板（套餐设置默认收起至右上角 `⚙`）、按文件类型与回收站统计占用、大文件 Top 15 一键定位与多语言界面。 | [storage-meter-v0.1.2](https://github.com/ztwwtz/zotero-plugin/releases/tag/storage-meter-v0.1.2) |
| [zotero-agent](./zotero-agent) | `0.3.6` | Independent full-height right-side AI Agent sidebar with native Antigravity (`agy`) CLI integration (in-panel 1-click install, browser OAuth login & direct streaming, plus custom OpenAI / Codex / Gemini / Claude / Ollama profiles), PDF selection popup & right-click ask menus, autonomous full-PDF/library tools backed by local Markdown knowledge & memory cache (`<key>.md` + `MEMORY.md`), live context-window meter with Compact / Clear Context / Clear Chat controls, and searchable local chat history.<br/>独立全高右侧 AI Agent 侧栏，原生集成 Antigravity (`agy`)（面板内一键安装、一键唤出浏览器登录与零中转直连流式输出，亦支持自定义 OpenAI / Codex / Gemini / Claude / Ollama），支持 PDF 划词浮窗与右键提问、基于本地 `.md` 知识库与批注/持久记忆的自主读整本 PDF 与全库检索工具、实时上下文占用条与「压缩 / 清上下文 / 清记录」控制，以及可搜索的多组本机历史对话。 | [agent-v0.3.6](https://github.com/ztwwtz/zotero-plugin/releases/tag/agent-v0.3.6) |

## Preview / 界面预览

### Zotero AI Agent — 右侧独立 AI 助手（Antigravity / 划词提问 / 本地 MD 记忆）
![Zotero AI Agent](./docs/images/agent-sidebar.png)

### Zotero Storage Meter — 右上角常驻订阅空间监控
![Zotero Storage Meter](./docs/images/storage-meter.png)

### Zotero Card View — 主界面 PDF 封面卡片视图
![Zotero Card View](./docs/images/cardview-library.png)

### Zotero NoteMap — PDF 卡片检索与纵向注释详情
![Zotero NoteMap Search](./docs/images/notemap-search.png)

![Zotero NoteMap Detail](./docs/images/notemap-detail.png)

## Installation / 安装方法

1. Download the `.xpi` file from [Releases](https://github.com/ztwwtz/zotero-plugin/releases).
2. In Zotero 7–10, open `Tools` (`工具`) → `Plugins` (`插件`).
3. Click the gear icon → `Install Plugin From File...` and select the downloaded `.xpi`.

## License

MIT © [ztwwtz](https://github.com/ztwwtz)
