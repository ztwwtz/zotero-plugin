/* global Zotero, Services */
"use strict";

var StorageMeterI18n = (function () {
  const MESSAGES = {
    "zh-CN": {
      pillLoading: "统计中…",
      pillRemaining: "剩 {val}",
      pillOverQuota: "超额 {val}",
      pillUnlimited: "已用 {val}",
      pillTooltip: "Zotero 订阅存储空间（点击查看明细与大文件排行）",
      panelTitle: "Zotero 订阅空间监控",
      btnRefresh: "刷新",
      btnOpenWeb: "官网核对 ↗",
      btnSettingsTip: "调整订阅套餐或云端偏移",
      usedLabel: "已用",
      remainingLabel: "剩余",
      overLabel: "超出",
      quotaLabel: "总配额",
      unlimitedLabel: "无限制套餐",
      planSection: "订阅套餐档位",
      planAutoBadge: "已按用量自动推断",
      planHint: "Zotero 官方 API 不返回订阅档位，首次按本地占用自动推断，手动切换后永久记住。",
      planFree: "300 MB（免费版）",
      plan2GB: "2 GB（2000 MB）",
      plan6GB: "6 GB（6000 MB）",
      planUnlimited: "Unlimited（无限空间）",
      planCustom: "自定义容量（MB）",
      customQuotaPlaceholder: "输入配额 MB（如 2000）",
      offsetLabel: "云端校准偏移（MB）",
      offsetTip: "若开启了“按需下载”导致本机未存全所有旧附件，可对照 zotero.org/settings/storage 填入差值（支持正负 MB）",
      btnApply: "应用",
      breakdownTitle: "空间占用构成（仅计入云端同步附件）",
      catPdf: "PDF 文档",
      catSnapshot: "网页快照 / HTML",
      catImage: "笔记图片与其他",
      catTrash: "回收站（未清空仍占配额）",
      trashWarning: "回收站中有 {size} 附件，清空回收站并同步可立即释放云端空间。",
      cloudOnlyNotice: "另有 {count} 个附件仅在云端未下载到本机，实际云端已用可能略高于本机统计。",
      webdavNotice: "检测到当前使用 WebDAV 同步（非 Zotero 官方云存储），以下为本地已导入附件占用统计。",
      serverQuotaNotice: "已捕获上次同步返回的服务器配额：{used} / {quota}",
      topFilesTitle: "大文件占用排行 Top {count}",
      topFilesEmpty: "当前没有本地已导入附件",
      locateTip: "点击在 Zotero 文库中定位",
      inTrashTag: "回收站",
      footerNote: "本地实时计量（已排除链接文件与 .zotero 索引缓存）",
      scannedAt: "更新于 {time}",
      toastUpdated: "已更新存储空间统计",
      toastSaved: "已保存配额设置"
    },
    "zh-TW": {
      pillLoading: "統計中…",
      pillRemaining: "剩 {val}",
      pillOverQuota: "超額 {val}",
      pillUnlimited: "已用 {val}",
      pillTooltip: "Zotero 訂閱儲存空間（點擊檢視明細與大檔排行）",
      panelTitle: "Zotero 訂閱空間監控",
      btnRefresh: "重新整理",
      btnOpenWeb: "官網核對 ↗",
      btnSettingsTip: "調整訂閱方案或雲端偏移",
      usedLabel: "已用",
      remainingLabel: "剩餘",
      overLabel: "超出",
      quotaLabel: "總配額",
      unlimitedLabel: "無限制方案",
      planSection: "訂閱方案額度",
      planAutoBadge: "已依用量自動推斷",
      planHint: "Zotero 官方 API 不回傳訂閱方案，首次依本機用量自動推斷，手動切換後永久記住。",
      planFree: "300 MB（免費版）",
      plan2GB: "2 GB（2000 MB）",
      plan6GB: "6 GB（6000 MB）",
      planUnlimited: "Unlimited（無限空間）",
      planCustom: "自訂容量（MB）",
      customQuotaPlaceholder: "輸入配額 MB（如 2000）",
      offsetLabel: "雲端校準偏移（MB）",
      offsetTip: "若啟用「按需下載」導致本機未下載全部附件，可對照 zotero.org/settings/storage 填入差值（支援正負 MB）",
      btnApply: "套用",
      breakdownTitle: "空間佔用構成（僅計入雲端同步附件）",
      catPdf: "PDF 文件",
      catSnapshot: "網頁快照 / HTML",
      catImage: "筆記圖片與其他",
      catTrash: "回收筒（未清空仍佔配額）",
      trashWarning: "回收筒中有 {size} 附件，清空回收筒並同步可立即釋放雲端空間。",
      cloudOnlyNotice: "另有 {count} 個附件僅在雲端未下載至本機，實際雲端用量可能略高於本機統計。",
      webdavNotice: "偵測到目前使用 WebDAV 同步（非 Zotero 官方雲儲存），以下為本機匯入附件統計。",
      serverQuotaNotice: "已擷取上次同步回傳的伺服器配額：{used} / {quota}",
      topFilesTitle: "大檔佔用排行 Top {count}",
      topFilesEmpty: "目前沒有本機匯入附件",
      locateTip: "點擊於 Zotero 文庫中定位",
      inTrashTag: "回收筒",
      footerNote: "本機即時計算（已排除連結檔案與 .zotero 索引快取）",
      scannedAt: "更新於 {time}",
      toastUpdated: "已更新儲存空間統計",
      toastSaved: "已儲存配額設定"
    },
    "en-US": {
      pillLoading: "Scanning…",
      pillRemaining: "{val} left",
      pillOverQuota: "Over {val}",
      pillUnlimited: "{val} used",
      pillTooltip: "Zotero Storage Meter (click for breakdown & largest files)",
      panelTitle: "Zotero Storage Meter",
      btnRefresh: "Refresh",
      btnOpenWeb: "zotero.org ↗",
      btnSettingsTip: "Adjust subscription plan or offset",
      usedLabel: "Used",
      remainingLabel: "Remaining",
      overLabel: "Over quota",
      quotaLabel: "Quota",
      unlimitedLabel: "Unlimited Plan",
      planSection: "Subscription Plan",
      planAutoBadge: "Auto-inferred",
      planHint: "Zotero's API does not expose plan tiers; auto-inferred from usage on first run and saved once selected.",
      planFree: "300 MB (Free)",
      plan2GB: "2 GB (2000 MB)",
      plan6GB: "6 GB (6000 MB)",
      planUnlimited: "Unlimited Plan",
      planCustom: "Custom Quota (MB)",
      customQuotaPlaceholder: "Enter MB (e.g. 2000)",
      offsetLabel: "Cloud Offset Calibration (MB)",
      offsetTip: "If using 'Download files as needed', enter the MB difference from zotero.org/settings/storage (positive or negative)",
      btnApply: "Apply",
      breakdownTitle: "Usage Breakdown (synced attachments only)",
      catPdf: "PDF Files",
      catSnapshot: "Web Snapshots / HTML",
      catImage: "Note Images & Other",
      catTrash: "Trash (counts until emptied)",
      trashWarning: "{size} in Trash still counts toward Zotero quota. Empty Trash and sync to free space.",
      cloudOnlyNotice: "{count} synced attachments are not downloaded locally; actual cloud usage may be slightly higher.",
      webdavNotice: "WebDAV file sync detected (not Zotero Storage). Showing local imported attachment usage.",
      serverQuotaNotice: "Last server quota header: {used} / {quota}",
      topFilesTitle: "Largest Attachments (Top {count})",
      topFilesEmpty: "No imported attachments found locally",
      locateTip: "Click to locate in Zotero library",
      inTrashTag: "Trash",
      footerNote: "Measured locally (excludes linked files & .zotero cache)",
      scannedAt: "Updated {time}",
      toastUpdated: "Storage usage refreshed",
      toastSaved: "Quota settings saved"
    }
  };

  function getLocale() {
    let raw = "";
    try {
      if (typeof Zotero !== "undefined" && Zotero.locale) raw = String(Zotero.locale);
      else if (typeof Services !== "undefined" && Services.locale && Services.locale.appLocaleAsBCP47) {
        raw = String(Services.locale.appLocaleAsBCP47);
      }
    } catch (_e) {}
    let l = raw.toLowerCase();
    if (l.startsWith("zh-tw") || l.startsWith("zh-hk") || l.startsWith("zh-hant")) return "zh-TW";
    if (l.startsWith("zh")) return "zh-CN";
    return "en-US";
  }

  function t(key, vars) {
    let loc = getLocale();
    let dict = MESSAGES[loc] || MESSAGES["en-US"];
    let str = dict[key] !== undefined ? dict[key] : (MESSAGES["en-US"][key] || key);
    if (vars) {
      str = str.replace(/\{(\w+)\}/g, (_m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ""));
    }
    return str;
  }

  return { t, getLocale };
})();
