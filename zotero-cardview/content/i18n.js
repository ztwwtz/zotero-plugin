/* global Zotero, Services */
"use strict";

var ZoteroCardViewI18n = (function () {
  const MESSAGES = {
    "zh-CN": {
      toggleToCard: "切换到卡片视图",
      toggleToList: "切换到列表视图",
      itemCount: "{count} 项",
      selectedCount: "已选 {count} 项",
      sizeSmall: "小",
      sizeMedium: "中",
      sizeLarge: "大",
      sizeTip: "卡片尺寸",
      aspectLandscape: "横版",
      aspectPortrait: "竖版",
      aspectTip: "封面比例",
      openPdf: "打开 PDF",
      untitled: "未命名条目",
      emptyTitle: "当前视图下暂无条目",
      emptyDesc: "可以切换左侧分类、清除搜索词，或直接将 PDF 拖入此处。",
      typePdf: "PDF",
      typeNote: "笔记",
      typeItem: "文献"
    },
    "zh-TW": {
      toggleToCard: "切換至卡片檢視",
      toggleToList: "切換至清單檢視",
      itemCount: "{count} 項",
      selectedCount: "已選 {count} 項",
      sizeSmall: "小",
      sizeMedium: "中",
      sizeLarge: "大",
      sizeTip: "卡片尺寸",
      aspectLandscape: "橫式",
      aspectPortrait: "直式",
      aspectTip: "封面比例",
      openPdf: "開啟 PDF",
      untitled: "未命名條目",
      emptyTitle: "目前檢視下尚無條目",
      emptyDesc: "可切換左側分類、清除搜尋詞，或直接將 PDF 拖入此處。",
      typePdf: "PDF",
      typeNote: "筆記",
      typeItem: "文獻"
    },
    "en-US": {
      toggleToCard: "Switch to Card View",
      toggleToList: "Switch to List View",
      itemCount: "{count} items",
      selectedCount: "{count} selected",
      sizeSmall: "S",
      sizeMedium: "M",
      sizeLarge: "L",
      sizeTip: "Card Size",
      aspectLandscape: "16:10",
      aspectPortrait: "3:4",
      aspectTip: "Cover Aspect Ratio",
      openPdf: "Open PDF",
      untitled: "Untitled",
      emptyTitle: "No Items in This View",
      emptyDesc: "Switch collections, clear search, or drag PDF files here.",
      typePdf: "PDF",
      typeNote: "Note",
      typeItem: "Item"
    }
  };

  function detectLocale() {
    let raw = "";
    try {
      if (typeof Zotero !== "undefined" && Zotero.locale) {
        raw = String(Zotero.locale);
      } else if (typeof Services !== "undefined" && Services.locale && Services.locale.appLocaleAsBCP47) {
        raw = String(Services.locale.appLocaleAsBCP47);
      }
    } catch (_e) {}
    let lower = raw.toLowerCase();
    if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-hant")) {
      return "zh-TW";
    }
    if (lower.startsWith("zh")) {
      return "zh-CN";
    }
    return "en-US";
  }

  function t(key, vars) {
    let loc = detectLocale();
    let table = MESSAGES[loc] || MESSAGES["en-US"];
    let str = table[key] !== undefined ? table[key] : (MESSAGES["en-US"][key] !== undefined ? MESSAGES["en-US"][key] : key);
    if (vars && typeof vars === "object") {
      str = str.replace(/\{(\w+)\}/g, (_m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ""));
    }
    return str;
  }

  return { t };
})();
