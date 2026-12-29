/* global Zotero, IOUtils, PathUtils */
"use strict";

var StorageMeterCalculator = (function () {
  const PREF_PLAN = "extensions.zotero-storage-meter.plan";
  const PREF_CUSTOM_MB = "extensions.zotero-storage-meter.customQuotaMB";
  const PREF_OFFSET_MB = "extensions.zotero-storage-meter.offsetMB";

  const PLAN_MB = {
    free: 300,
    "2gb": 2000,
    "6gb": 6000,
    unlimited: 0
  };

  // Zotero.org reports usage in MiB (bytes / 1048576) while billing plan quotas in decimal MB (300 / 2000 / 6000 MB).
  const MB = 1024 * 1024;

  function formatBytes(bytes) {
    let abs = Math.abs(bytes);
    let sign = bytes < 0 ? "-" : "";
    let mb = abs / MB;
    if (mb >= 1000) {
      return sign + (mb / 1000).toFixed(2) + " GB";
    }
    if (mb >= 100) {
      return sign + mb.toFixed(1) + " MB";
    }
    if (mb >= 1) {
      return sign + mb.toFixed(1) + " MB";
    }
    if (abs >= 1024) {
      return sign + (abs / 1024).toFixed(0) + " KB";
    }
    return sign + Math.round(abs) + " B";
  }

  function formatMB(mb) {
    let abs = Math.abs(mb);
    let sign = mb < 0 ? "-" : "";
    if (abs === Math.round(abs) && abs >= 100) {
      return sign + Math.round(abs) + " MB";
    }
    return sign + abs.toFixed(1) + " MB";
  }

  function formatCompactMB(mb) {
    let abs = Math.abs(mb);
    let sign = mb < 0 ? "-" : "";
    if (abs >= 1000) {
      return sign + (abs / 1000).toFixed(2) + " GB";
    }
    return sign + abs.toFixed(1) + " MB";
  }

  function inferPlanFromMB(usedMB) {
    if (usedMB <= 300) return "free";
    if (usedMB <= 2000) return "2gb";
    if (usedMB <= 6000) return "6gb";
    return "unlimited";
  }

  function getSettings() {
    let plan = "";
    let customQuotaMB = 2000;
    let offsetMB = 0;
    try {
      let p = Zotero.Prefs.get(PREF_PLAN, true);
      if (p && (p in PLAN_MB || p === "custom")) plan = p;
      let cm = Number(Zotero.Prefs.get(PREF_CUSTOM_MB, true));
      if (Number.isFinite(cm) && cm > 0) customQuotaMB = cm;
      let om = Number(Zotero.Prefs.get(PREF_OFFSET_MB, true));
      if (Number.isFinite(om)) offsetMB = om;
    } catch (_e) {}
    return { plan, customQuotaMB, offsetMB, isManual: !!plan };
  }

  function saveSettings({ plan, customQuotaMB, offsetMB }) {
    if (plan) Zotero.Prefs.set(PREF_PLAN, String(plan), true);
    if (Number.isFinite(Number(customQuotaMB)) && Number(customQuotaMB) > 0) {
      Zotero.Prefs.set(PREF_CUSTOM_MB, Math.round(Number(customQuotaMB)), true);
    }
    if (Number.isFinite(Number(offsetMB))) {
      Zotero.Prefs.set(PREF_OFFSET_MB, Number(offsetMB), true);
    }
  }

  function getQuotaMB(settings) {
    if (settings.plan === "unlimited") return 0;
    if (settings.plan === "custom") return Math.max(1, settings.customQuotaMB);
    return PLAN_MB[settings.plan] || 300;
  }

  async function measureDirectoryBytes(dirPath) {
    let total = 0;
    let stack = [dirPath];
    while (stack.length > 0) {
      let current = stack.pop();
      let children;
      try {
        children = await IOUtils.getChildren(current);
      } catch (_e) {
        continue;
      }
      for (let childPath of children) {
        let name = PathUtils.filename(childPath);
        // Skip Zotero's local-only fulltext/cache hidden files (not uploaded to Zotero Storage)
        if (name.startsWith(".zotero-") || name === ".DS_Store" || name === "Thumbs.db") {
          continue;
        }
        try {
          let info = await IOUtils.stat(childPath);
          if (info.type === "directory") {
            stack.push(childPath);
          } else if (Number.isFinite(info.size)) {
            total += info.size;
          }
        } catch (_e) {}
      }
    }
    return total;
  }

  function detectSyncMode() {
    try {
      let mode = Zotero.Prefs.get("sync.storage.protocol");
      if (mode && String(mode).toLowerCase() === "webdav") {
        return "webdav";
      }
    } catch (_e) {}
    return "zfs";
  }

  function getServerRemainingMB(libraryID) {
    try {
      let map = Zotero.Sync && Zotero.Sync.Storage && Zotero.Sync.Storage.Local && Zotero.Sync.Storage.Local.storageRemainingForLibrary;
      if (map && typeof map.get === "function") {
        let val = map.get(libraryID);
        if (Number.isFinite(val)) return val;
      }
    } catch (_e) {}
    return null;
  }

  async function computeUsage() {
    let settings = getSettings();
    let libraryID = Zotero.Libraries.userLibraryID;
    let library = Zotero.Libraries.get(libraryID);
    await library.waitForDataLoad("item");

    // Include deleted (Trash) items because trashed attachments still count toward Zotero quota until emptied!
    let allItems = await Zotero.Items.getAll(libraryID, false, true, false);
    let importedLinkModes = new Set([
      Zotero.Attachments.LINK_MODE_IMPORTED_FILE,
      Zotero.Attachments.LINK_MODE_IMPORTED_URL,
      Zotero.Attachments.LINK_MODE_EMBEDDED_IMAGE
    ]);

    let syncedAttachments = allItems.filter(
      (it) => it && it.isAttachment() && importedLinkModes.has(it.attachmentLinkMode)
    );

    // Preload parent titles & attachment fields
    let parentsToLoad = new Map();
    for (let att of syncedAttachments) {
      try {
        if (att.parentItem) parentsToLoad.set(att.parentItem.id, att.parentItem);
      } catch (_e) {}
    }
    let toLoad = [...syncedAttachments, ...parentsToLoad.values()];
    if (toLoad.length > 0 && typeof Zotero.Items.loadDataTypes === "function") {
      await Zotero.Items.loadDataTypes(toLoad);
    }

    let pdfBytes = 0;
    let snapshotBytes = 0;
    let imageOtherBytes = 0;
    let trashBytes = 0;
    let localCount = 0;
    let cloudOnlyCount = 0;
    let topCandidates = [];

    let storageRoot = PathUtils.join(Zotero.DataDirectory.dir, "storage");

    for (let att of syncedAttachments) {
      let attDir = PathUtils.join(storageRoot, att.key);
      let exists = false;
      try {
        exists = await IOUtils.exists(attDir);
      } catch (_e) {}

      if (!exists) {
        cloudOnlyCount++;
        continue;
      }

      let bytes = await measureDirectoryBytes(attDir);
      localCount++;

      let parent = null;
      try {
        parent = att.parentItem;
      } catch (_e) {}

      // Attachments whose parent item is in Trash also remain in Trash and count toward Zotero quota
      let isDeleted = !!att.deleted || !!(parent && parent.deleted);
      let contentType = "";
      try {
        contentType = String(att.attachmentContentType || "").toLowerCase();
      } catch (_e) {}

      if (isDeleted) {
        trashBytes += bytes;
      } else if (contentType === "application/pdf") {
        pdfBytes += bytes;
      } else if (att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_IMPORTED_URL || contentType.includes("html")) {
        snapshotBytes += bytes;
      } else {
        imageOtherBytes += bytes;
      }

      if (bytes > 0) {
        let title = "";
        let locateId = att.id;
        try {
          if (parent) {
            title = parent.getField("title") || "";
            if (!isDeleted) locateId = parent.id;
          }
          if (!title) title = att.getField("title") || att.attachmentFilename || att.key;
        } catch (_e) {
          title = att.key;
        }
        topCandidates.push({
          id: att.id,
          locateId,
          title,
          bytes,
          deleted: isDeleted,
          contentType
        });
      }
    }

    topCandidates.sort((a, b) => b.bytes - a.bytes);
    let topFiles = topCandidates.slice(0, 15);

    let localTotalBytes = pdfBytes + snapshotBytes + imageOtherBytes + trashBytes;
    let localTotalMB = localTotalBytes / MB;
    let effectiveUsedMB = Math.max(0, localTotalMB + (settings.offsetMB || 0));

    let planAutoDetected = false;
    if (!settings.isManual) {
      settings.plan = inferPlanFromMB(effectiveUsedMB);
      planAutoDetected = true;
    }

    let quotaMB = getQuotaMB(settings);
    let remainingMB = quotaMB > 0 ? quotaMB - effectiveUsedMB : null;
    let ratio = quotaMB > 0 ? effectiveUsedMB / quotaMB : 0;

    return {
      settings,
      planAutoDetected,
      syncMode: detectSyncMode(),
      serverRemainingMB: getServerRemainingMB(libraryID),
      localTotalBytes,
      localTotalMB,
      effectiveUsedMB,
      quotaMB,
      remainingMB,
      ratio,
      breakdown: {
        pdfBytes,
        snapshotBytes,
        imageOtherBytes,
        trashBytes
      },
      localCount,
      cloudOnlyCount,
      topFiles,
      scannedAt: new Date()
    };
  }

  return {
    computeUsage,
    getSettings,
    saveSettings,
    formatBytes,
    formatMB,
    formatCompactMB,
    PLAN_MB
  };
})();
