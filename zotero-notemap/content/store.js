/* global Zotero, Services, ChromeUtils, NoteMapI18n */
"use strict";

var NoteMapStore = (function () {
  const PREF_KEY = "extensions.zotero-notemap.taxonomy";
  const SYNC_MARKER = "NOTEMAP_SYNC_CONFIG_V1";

  function tr(key, vars) {
    return typeof NoteMapI18n !== "undefined" ? NoteMapI18n.t(key, vars) : key;
  }

  let _timerMod = null;
  function getTimer() {
    if (!_timerMod) {
      try {
        _timerMod = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
      } catch (_e) {
        let win = Zotero.getMainWindow && Zotero.getMainWindow();
        _timerMod = win
          ? { setTimeout: win.setTimeout.bind(win), clearTimeout: win.clearTimeout.bind(win) }
          : { setTimeout: (fn) => fn(), clearTimeout: () => {} };
      }
    }
    return _timerMod;
  }

  const DEFAULT_PALETTE = [
    "#2563eb",
    "#0d9488",
    "#d97706",
    "#7c3aed",
    "#e11d48",
    "#059669",
    "#0284c7",
    "#ea580c",
    "#4f46e5",
    "#64748b"
  ];

  function createDefaultTaxonomy() {
    return {
      version: 1,
      updatedAt: 0,
      enforcementScope: "annotations_and_notes",
      groups: [
        { id: "grp_topic", name: tr("defaultGroupTopic"), color: "#2563eb", order: 0 },
        { id: "grp_type", name: tr("defaultGroupType"), color: "#0d9488", order: 1 },
        { id: "grp_status", name: tr("defaultGroupStatus"), color: "#d97706", order: 2 }
      ],
      tags: []
    };
  }

  function escapeHtmlForNote(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function unescapeHtmlEntities(str) {
    return String(str || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");
  }

  function buildSyncNoteHtml(payloadObj) {
    let jsonStr = JSON.stringify(payloadObj, null, 2);
    return (
      `<p><strong>${escapeHtmlForNote(tr("syncNoteTitle"))}</strong></p>` +
      `<p>${escapeHtmlForNote(tr("syncNoteDesc"))}</p>` +
      `<pre>${SYNC_MARKER}\n${escapeHtmlForNote(jsonStr)}</pre>`
    );
  }

  function parseSyncNoteHtml(noteHtml) {
    if (!noteHtml || !noteHtml.includes(SYNC_MARKER)) return null;
    let preMatch = noteHtml.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
    let raw = preMatch ? preMatch[1] : noteHtml;
    let idx = raw.indexOf(SYNC_MARKER);
    if (idx === -1) return null;
    let after = raw.slice(idx + SYNC_MARKER.length);
    let text = unescapeHtmlEntities(after.replace(/<[^>]+>/g, "")).trim();
    try {
      let parsed = JSON.parse(text);
      if (parsed && parsed.taxonomy && Array.isArray(parsed.taxonomy.groups) && Array.isArray(parsed.taxonomy.tags)) {
        return parsed;
      }
    } catch (_e) {
      return null;
    }
    return null;
  }

  function makeId(prefix) {
    return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function stripHtml(html) {
    if (!html) return "";
    return String(html)
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(p|div|li|h[1-6])>/gi, " ")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, "\"")
      .replace(/\s+/g, " ")
      .trim();
  }

  class Store {
    constructor() {
      this._listeners = new Set();
      this._data = this._load();
      this._syncNoteID = null;
      this._syncStatus = "initializing"; // 'initializing' | 'synced' | 'saving' | 'error'
      this._syncError = "";
      this._isWritingSyncNote = false;
      this._syncTimer = null;
      this._syncNotifierID = null;
    }

    get palette() {
      return DEFAULT_PALETTE;
    }

    getSyncInfo() {
      return {
        status: this._syncStatus,
        noteID: this._syncNoteID,
        updatedAt: this._data.updatedAt || 0,
        error: this._syncError
      };
    }

    isInternalConfigNote(item) {
      if (!item || !item.isNote()) return false;
      if (this._syncNoteID && item.id === this._syncNoteID) return true;
      try {
        let html = item.getNote();
        return !!(html && html.includes(SYNC_MARKER));
      } catch (_e) {
        return false;
      }
    }

    async initSync() {
      try {
        let libraryID = Zotero.Libraries.userLibraryID;
        let library = Zotero.Libraries.get(libraryID);
        await library.waitForDataLoad("item");

        await this._reconcileWithSyncedNote(true);

        if (!this._syncNotifierID && Zotero.Notifier) {
          this._syncNotifierID = Zotero.Notifier.registerObserver(
            {
              notify: async (event, type, ids) => {
                if (this._isWritingSyncNote) return;
                if (type !== "item" || (event !== "add" && event !== "modify")) return;
                try {
                  let candidates = [];
                  for (let id of ids) {
                    let item = Zotero.Items.get(id);
                    if (item && !item.deleted && item.libraryID === Zotero.Libraries.userLibraryID && item.isNote()) {
                      candidates.push(item);
                    }
                  }
                  if (!candidates.length) return;
                  if (typeof Zotero.Items.loadDataTypes === "function") {
                    await Zotero.Items.loadDataTypes(candidates);
                  }
                  if (candidates.some((it) => this.isInternalConfigNote(it))) {
                    await this._reconcileWithSyncedNote(false);
                  }
                } catch (e) {
                  Zotero.logError(e);
                }
              }
            },
            ["item"],
            "notemap-config-sync"
          );
        }
      } catch (e) {
        this._syncStatus = "error";
        this._syncError = e && e.message ? e.message : String(e);
        Zotero.logError(e);
      }
    }

    destroy() {
      if (this._syncTimer) {
        getTimer().clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }
      if (this._syncNotifierID && Zotero.Notifier) {
        Zotero.Notifier.unregisterObserver(this._syncNotifierID);
        this._syncNotifierID = null;
      }
    }

    async _findConfigNoteEntries() {
      let libraryID = Zotero.Libraries.userLibraryID;
      let topItems = await Zotero.Items.getAll(libraryID, true, false, false);
      let standaloneNotes = topItems.filter((it) => it && !it.deleted && it.isNote());
      if (standaloneNotes.length > 0 && typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes(standaloneNotes);
      }
      let found = [];
      for (let note of standaloneNotes) {
        try {
          let parsed = parseSyncNoteHtml(note.getNote());
          if (parsed) {
            found.push({ item: note, payload: parsed });
          }
        } catch (_e) {}
      }
      found.sort((a, b) => (b.payload.updatedAt || 0) - (a.payload.updatedAt || 0));
      return found;
    }

    async _reconcileWithSyncedNote(allowCreate) {
      let entries = await this._findConfigNoteEntries();
      let localUpdated = this._data.updatedAt || 0;

      if (entries.length > 0) {
        let best = entries[0];
        this._syncNoteID = best.item.id;
        let remoteUpdated = best.payload.updatedAt || 0;
        let remoteHasTags = best.payload.taxonomy.tags.length > 0;
        let localHasTags = this._data.tags.length > 0;

        let shouldPullRemote =
          remoteUpdated > localUpdated || (!localHasTags && remoteHasTags);

        if (shouldPullRemote) {
          this._data = this._normalizeData(best.payload.taxonomy, remoteUpdated);
          this._saveRaw(this._data);
          this._syncStatus = "synced";
          this._syncError = "";
          this._notifyListeners("sync:pull");
        } else if (localUpdated > remoteUpdated) {
          await this._writeSyncNoteNow();
        } else {
          this._syncStatus = "synced";
          this._syncError = "";
          this._notifyListeners("sync:ready");
        }
      } else if (allowCreate) {
        // Push local taxonomy into a new synced Zotero note
        if (!this._data.updatedAt) {
          this._data.updatedAt = Date.now();
          this._saveRaw(this._data);
        }
        await this._writeSyncNoteNow();
      }
    }

    _scheduleSyncWrite() {
      let timer = getTimer();
      if (this._syncTimer) {
        timer.clearTimeout(this._syncTimer);
      }
      this._syncStatus = "saving";
      this._syncTimer = timer.setTimeout(() => {
        this._syncTimer = null;
        this._writeSyncNoteNow().catch((e) => {
          this._syncStatus = "error";
          this._syncError = e && e.message ? e.message : String(e);
          Zotero.logError(e);
          this._notifyListeners("sync:error");
        });
      }, 400);
    }

    async _writeSyncNoteNow() {
      if (this._isWritingSyncNote) return;
      this._isWritingSyncNote = true;
      try {
        let libraryID = Zotero.Libraries.userLibraryID;
        let noteItem = this._syncNoteID ? Zotero.Items.get(this._syncNoteID) : null;
        if (noteItem && noteItem.deleted) {
          noteItem = null;
        }
        if (!noteItem) {
          let existing = await this._findConfigNoteEntries();
          if (existing.length > 0) {
            noteItem = existing[0].item;
            this._syncNoteID = noteItem.id;
          }
        }
        if (!noteItem) {
          noteItem = new Zotero.Item("note");
          noteItem.libraryID = libraryID;
        } else if (typeof Zotero.Items.loadDataTypes === "function") {
          await Zotero.Items.loadDataTypes([noteItem]);
        }

        let payload = {
          schema: SYNC_MARKER,
          updatedAt: this._data.updatedAt || Date.now(),
          taxonomy: this.getSnapshot()
        };

        noteItem.setNote(buildSyncNoteHtml(payload));
        await noteItem.saveTx();
        this._syncNoteID = noteItem.id;
        this._syncStatus = "synced";
        this._syncError = "";
        this._notifyListeners("sync:push");
      } finally {
        this._isWritingSyncNote = false;
      }
    }

    _normalizeData(parsed, fallbackUpdatedAt = Date.now()) {
      let normalized = {
        version: 1,
        updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : fallbackUpdatedAt,
        enforcementScope: ["annotations", "annotations_and_notes", "all"].includes(parsed.enforcementScope)
          ? parsed.enforcementScope
          : "annotations_and_notes",
        groups: parsed.groups.map((g, i) => ({
          id: String(g.id || makeId("grp")),
          name: String(g.name || `分组 ${i + 1}`).trim(),
          color: String(g.color || DEFAULT_PALETTE[i % DEFAULT_PALETTE.length]),
          order: Number.isFinite(g.order) ? g.order : i
        })),
        tags: []
      };
      let seen = new Set();
      for (let i = 0; i < parsed.tags.length; i++) {
        let t = parsed.tags[i];
        let name = String(t.name || "").trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        normalized.tags.push({
          name,
          groupId: t.groupId || null,
          color: String(t.color || ""),
          description: String(t.description || ""),
          order: Number.isFinite(t.order) ? t.order : i
        });
      }
      return normalized;
    }

    _notifyListeners(reason) {
      for (let fn of this._listeners) {
        try {
          fn(reason, this.getSnapshot());
        } catch (e) {
          Zotero.logError(e);
        }
      }
    }

    _load() {
      try {
        let raw = Zotero.Prefs.get(PREF_KEY, true);
        if (raw && typeof raw === "string") {
          let parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.groups) && Array.isArray(parsed.tags)) {
            if (!["annotations", "annotations_and_notes", "all"].includes(parsed.enforcementScope)) {
              parsed.enforcementScope = "annotations_and_notes";
            }
            return parsed;
          }
        }
      } catch (e) {
        Zotero.logError(e);
      }
      let initial = createDefaultTaxonomy();
      this._saveRaw(initial);
      return initial;
    }

    _saveRaw(data) {
      Zotero.Prefs.set(PREF_KEY, JSON.stringify(data), true);
    }

    _commit(reason = "update") {
      this._data.updatedAt = Date.now();
      this._saveRaw(this._data);
      this._notifyListeners(reason);
      this._scheduleSyncWrite();
    }

    subscribe(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    getSnapshot() {
      return JSON.parse(JSON.stringify(this._data));
    }

    getEnforcementScope() {
      return this._data.enforcementScope || "annotations_and_notes";
    }

    setEnforcementScope(scope) {
      if (!["annotations", "annotations_and_notes", "all"].includes(scope)) {
        throw new Error("Invalid enforcement scope: " + scope);
      }
      this._data.enforcementScope = scope;
      this._commit("scope");
    }

    isItemControlled(item) {
      if (!item) return false;
      let scope = this.getEnforcementScope();
      if (scope === "all") return true;
      let isAnn = typeof item.isAnnotation === "function" && item.isAnnotation();
      let isNote = typeof item.isNote === "function" && item.isNote();
      if (scope === "annotations") return isAnn;
      return isAnn || isNote;
    }

    getGroups() {
      return [...this._data.groups].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }

    getTags() {
      return [...this._data.tags].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, "zh"));
    }

    getTagRecord(tagName) {
      return this._data.tags.find((t) => t.name === tagName) || null;
    }

    isTagManaged(tagName) {
      return !!this.getTagRecord(tagName);
    }

    getTagColor(tagName) {
      let rec = this.getTagRecord(tagName);
      if (!rec) return "#94a3b8";
      if (rec.color) return rec.color;
      if (rec.groupId) {
        let grp = this._data.groups.find((g) => g.id === rec.groupId);
        if (grp && grp.color) return grp.color;
      }
      return "#2563eb";
    }

    getGroupedTags() {
      let groups = this.getGroups();
      let tags = this.getTags();
      let result = groups.map((g) => ({
        id: g.id,
        name: g.name,
        color: g.color || "#2563eb",
        tags: tags.filter((t) => t.groupId === g.id)
      }));

      let validGroupIds = new Set(groups.map((g) => g.id));
      let ungrouped = tags.filter((t) => !t.groupId || !validGroupIds.has(t.groupId));
      if (ungrouped.length > 0) {
        result.push({
          id: "__ungrouped__",
          name: tr("navUngrouped"),
          color: "#64748b",
          tags: ungrouped
        });
      }
      return result;
    }

    // ---- Group CRUD ----
    createGroup(name, color) {
      let clean = String(name || "").trim();
      if (!clean) throw new Error(tr("errGroupNameEmpty"));
      if (this._data.groups.some((g) => g.name === clean)) {
        throw new Error(tr("errGroupExists", { name: clean }));
      }
      let nextOrder = this._data.groups.length;
      let grp = {
        id: makeId("grp"),
        name: clean,
        color: color || DEFAULT_PALETTE[nextOrder % DEFAULT_PALETTE.length],
        order: nextOrder
      };
      this._data.groups.push(grp);
      this._commit("group:create");
      return grp;
    }

    updateGroup(groupId, patch) {
      let grp = this._data.groups.find((g) => g.id === groupId);
      if (!grp) throw new Error(tr("errGroupNotFound"));
      if (typeof patch.name === "string") {
        let clean = patch.name.trim();
        if (!clean) throw new Error(tr("errGroupNameEmpty"));
        if (this._data.groups.some((g) => g.id !== groupId && g.name === clean)) {
          throw new Error(tr("errGroupExists", { name: clean }));
        }
        grp.name = clean;
      }
      if (typeof patch.color === "string" && patch.color.trim()) {
        grp.color = patch.color.trim();
      }
      this._commit("group:update");
      return grp;
    }

    deleteGroup(groupId) {
      let idx = this._data.groups.findIndex((g) => g.id === groupId);
      if (idx === -1) return;
      this._data.groups.splice(idx, 1);
      for (let t of this._data.tags) {
        if (t.groupId === groupId) {
          t.groupId = null;
        }
      }
      this._data.groups.forEach((g, i) => {
        g.order = i;
      });
      this._commit("group:delete");
    }

    moveGroup(groupId, delta) {
      let groups = this.getGroups();
      let idx = groups.findIndex((g) => g.id === groupId);
      let targetIdx = idx + delta;
      if (idx === -1 || targetIdx < 0 || targetIdx >= groups.length) return;
      let [moved] = groups.splice(idx, 1);
      groups.splice(targetIdx, 0, moved);
      groups.forEach((g, i) => {
        let orig = this._data.groups.find((x) => x.id === g.id);
        if (orig) orig.order = i;
      });
      this._commit("group:reorder");
    }

    // ---- Tag CRUD ----
    createTag({ name, groupId = null, color = "", description = "" }) {
      let clean = String(name || "").trim();
      if (!clean) throw new Error(tr("errTagNameEmpty"));
      if (this._data.tags.some((t) => t.name === clean)) {
        throw new Error(tr("errTagExists", { name: clean }));
      }
      let resolvedGroupId = groupId && this._data.groups.some((g) => g.id === groupId) ? groupId : null;
      let grp = resolvedGroupId ? this._data.groups.find((g) => g.id === resolvedGroupId) : null;
      let tag = {
        name: clean,
        groupId: resolvedGroupId,
        color: color || (grp ? grp.color : DEFAULT_PALETTE[this._data.tags.length % DEFAULT_PALETTE.length]),
        description: String(description || "").trim(),
        order: this._data.tags.length
      };
      this._data.tags.push(tag);
      this._commit("tag:create");
      return tag;
    }

    updateTagMeta(tagName, patch) {
      let rec = this.getTagRecord(tagName);
      if (!rec) throw new Error(tr("errTagNotManaged", { name: tagName }));
      if ("groupId" in patch) {
        rec.groupId = patch.groupId && this._data.groups.some((g) => g.id === patch.groupId) ? patch.groupId : null;
      }
      if (typeof patch.color === "string") {
        rec.color = patch.color.trim();
      }
      if (typeof patch.description === "string") {
        rec.description = patch.description.trim();
      }
      this._commit("tag:update");
      return rec;
    }

    async renameTag(oldName, newName) {
      let cleanNew = String(newName || "").trim();
      if (!cleanNew) throw new Error(tr("errNewTagEmpty"));
      if (oldName === cleanNew) return;
      let rec = this.getTagRecord(oldName);
      if (!rec) throw new Error(tr("errTagNotManaged", { name: oldName }));
      if (this._data.tags.some((t) => t.name === cleanNew)) {
        throw new Error(tr("errTargetTagExists", { name: cleanNew }));
      }

      let libraryID = Zotero.Libraries.userLibraryID;
      let existingTagID = Zotero.Tags.getID(oldName);
      if (existingTagID) {
        await Zotero.Tags.rename(libraryID, oldName, cleanNew);
      }

      rec.name = cleanNew;
      this._commit("tag:rename");
    }

    async mergeTags(sourceNames, targetName) {
      let cleanTarget = String(targetName || "").trim();
      if (!cleanTarget) throw new Error(tr("errMergeTargetEmpty"));
      if (!this.isTagManaged(cleanTarget)) {
        throw new Error(tr("errMergeTargetUnmanaged", { name: cleanTarget }));
      }
      let sources = [...new Set(sourceNames.map((s) => String(s || "").trim()).filter((s) => s && s !== cleanTarget))];
      if (!sources.length) return { updatedItems: 0 };

      let libraryID = Zotero.Libraries.userLibraryID;
      await Zotero.Libraries.get(libraryID).waitForDataLoad("item");

      let affectedItemIDs = new Set();
      for (let src of sources) {
        let tagID = Zotero.Tags.getID(src);
        if (!tagID) continue;
        let ids = Zotero.Tags.getTagItems(libraryID, tagID) || [];
        for (let id of ids) {
          affectedItemIDs.add(id);
        }
      }

      let updatedItems = 0;
      if (affectedItemIDs.size > 0) {
        await Zotero.DB.executeTransaction(async () => {
          for (let id of affectedItemIDs) {
            let item = Zotero.Items.get(id);
            if (!item) continue;
            let changed = false;
            for (let src of sources) {
              if (item.hasTag(src)) {
                item.removeTag(src);
                changed = true;
              }
            }
            if (!item.hasTag(cleanTarget)) {
              item.addTag(cleanTarget);
              changed = true;
            }
            if (changed) {
              await item.save({ skipDateModifiedUpdate: true });
              updatedItems++;
            }
          }
        });
      }

      // Remove merged source tags from managed taxonomy
      let sourceSet = new Set(sources);
      this._data.tags = this._data.tags.filter((t) => !sourceSet.has(t.name));
      this._commit("tag:merge");
      return { updatedItems };
    }

    async deleteTag(tagName, removeFromLibrary = false) {
      let libraryID = Zotero.Libraries.userLibraryID;
      if (removeFromLibrary) {
        let tagID = Zotero.Tags.getID(tagName);
        if (tagID) {
          await Zotero.Tags.removeFromLibrary(libraryID, [tagID]);
        }
      }
      let before = this._data.tags.length;
      this._data.tags = this._data.tags.filter((t) => t.name !== tagName);
      if (this._data.tags.length !== before || removeFromLibrary) {
        this._commit("tag:delete");
      }
    }

    importTags(tagNames, groupId = null) {
      let resolvedGroupId = groupId && this._data.groups.some((g) => g.id === groupId) ? groupId : null;
      let grp = resolvedGroupId ? this._data.groups.find((g) => g.id === resolvedGroupId) : null;
      let added = 0;
      for (let raw of tagNames) {
        let clean = String(raw || "").trim();
        if (!clean || this.isTagManaged(clean)) continue;
        this._data.tags.push({
          name: clean,
          groupId: resolvedGroupId,
          color: grp ? grp.color : DEFAULT_PALETTE[this._data.tags.length % DEFAULT_PALETTE.length],
          description: "",
          order: this._data.tags.length
        });
        added++;
      }
      if (added > 0) {
        this._commit("tag:import");
      }
      return added;
    }

    exportJSON() {
      return JSON.stringify(this._data, null, 2);
    }

    importJSON(jsonStr) {
      let parsed = JSON.parse(jsonStr);
      if (!parsed || !Array.isArray(parsed.groups) || !Array.isArray(parsed.tags)) {
        throw new Error(tr("errInvalidJson"));
      }
      this._data = this._normalizeData(parsed);
      this._commit("taxonomy:import");
    }

    // ---- Library Analytics & Item Actions ----
    async getLibraryStats() {
      let libraryID = Zotero.Libraries.userLibraryID;
      let library = Zotero.Libraries.get(libraryID);
      await library.waitForDataLoad("item");

      let allItems = await Zotero.Items.getAll(libraryID, false, false, false);
      let activeItems = allItems.filter((it) => it && !it.deleted);
      let noteAndAnnItems = activeItems.filter((it) => it.isAnnotation() || it.isNote());

      // Batch-load extended data types (tags, note text, annotation fields) before reading
      if (noteAndAnnItems.length > 0) {
        if (typeof Zotero.Items.loadDataTypes === "function") {
          await Zotero.Items.loadDataTypes(noteAndAnnItems);
        } else {
          for (let it of noteAndAnnItems) {
            if (typeof it.loadAllData === "function") await it.loadAllData();
          }
        }
      }

      let usageMap = new Map();
      let untaggedItems = [];
      let totalAnnotations = 0;
      let totalNotes = 0;

      function ensureStat(tagName) {
        if (!usageMap.has(tagName)) {
          usageMap.set(tagName, {
            tag: tagName,
            annotationCount: 0,
            noteCount: 0,
            otherCount: 0,
            paperIds: new Set(),
            coTags: new Map(),
            items: []
          });
        }
        return usageMap.get(tagName);
      }

      for (let item of noteAndAnnItems) {
        if (this.isInternalConfigNote(item)) continue;
        let isAnn = item.isAnnotation();
        let isNote = item.isNote();
        if (isAnn) totalAnnotations++;
        if (isNote) totalNotes++;

        let rawTags = [];
        try {
          rawTags = item.getTags() || [];
        } catch (_e) {
          rawTags = [];
        }
        let tagNames = rawTags.map((t) => t.tag).filter(Boolean);

        // Determine top-level parent paper safely
        let parentPaper = null;
        let attachmentID = null;
        try {
          if (isAnn) {
            let att = item.parentItem;
            if (att) {
              attachmentID = att.id;
              parentPaper = att.parentItem || att;
            }
          } else if (isNote) {
            parentPaper = item.parentItem || null;
          }
        } catch (_e) {
          parentPaper = null;
        }

        let parentTitle = tr("standaloneNote");
        if (parentPaper) {
          try {
            parentTitle = parentPaper.getField("title") || tr("untitledPaper");
          } catch (_e) {
            parentTitle = tr("untitledPaper");
          }
        }

        let textPreview = "";
        try {
          if (isAnn) {
            let comment = (item.annotationComment || "").trim();
            let quoted = (item.annotationText || "").trim();
            textPreview = comment || quoted || `[${item.annotationType || tr("kindAnnotation")}]`;
          } else {
            textPreview = stripHtml(item.getNote()).slice(0, 140) || tr("emptyNotePreview");
          }
        } catch (_e) {
          textPreview = isAnn ? `[${tr("kindAnnotation")}]` : `[${tr("kindNote")}]`;
        }

        let summaryObj = {
          id: item.id,
          key: item.key,
          kind: isAnn ? "annotation" : "note",
          preview: textPreview.slice(0, 140),
          pageLabel: isAnn ? (item.annotationPageLabel || "") : "",
          annotationColor: isAnn ? (item.annotationColor || "") : "",
          attachmentID,
          parentID: parentPaper ? parentPaper.id : null,
          parentTitle,
          tags: tagNames
        };

        if (tagNames.length === 0) {
          untaggedItems.push(summaryObj);
        }

        for (let t of tagNames) {
          let st = ensureStat(t);
          if (isAnn) st.annotationCount++;
          else if (isNote) st.noteCount++;

          if (parentPaper) st.paperIds.add(parentPaper.id);
          if (st.items.length < 80) {
            st.items.push(summaryObj);
          }

          for (let other of tagNames) {
            if (other === t) continue;
            st.coTags.set(other, (st.coTags.get(other) || 0) + 1);
          }
        }
      }

      let managedStats = this.getTags().map((rec) => {
        let st = usageMap.get(rec.name);
        let coTags = st
          ? [...st.coTags.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 8)
              .map(([name, count]) => ({ name, count }))
          : [];
        return {
          ...rec,
          resolvedColor: this.getTagColor(rec.name),
          annotationCount: st ? st.annotationCount : 0,
          noteCount: st ? st.noteCount : 0,
          otherCount: st ? st.otherCount : 0,
          paperCount: st ? st.paperIds.size : 0,
          totalManagedKindCount: st ? st.annotationCount + st.noteCount : 0,
          coTags,
          items: st ? st.items : []
        };
      });

      let unmanagedTags = [];
      for (let [tagName, st] of usageMap.entries()) {
        if (this.isTagManaged(tagName)) continue;
        // Prioritize tags actually used on annotations or notes
        if (st.annotationCount > 0 || st.noteCount > 0) {
          unmanagedTags.push({
            name: tagName,
            annotationCount: st.annotationCount,
            noteCount: st.noteCount,
            otherCount: st.otherCount,
            paperCount: st.paperIds.size,
            totalCount: st.annotationCount + st.noteCount,
            items: st.items
          });
        }
      }
      unmanagedTags.sort((a, b) => b.totalCount - a.totalCount || a.name.localeCompare(b.name, "zh"));

      return {
        enforcementScope: this.getEnforcementScope(),
        groups: this.getGroups(),
        managedTags: managedStats,
        unmanagedTags,
        untaggedItems: untaggedItems.slice(0, 120),
        untaggedTotalCount: untaggedItems.length,
        totalAnnotations,
        totalNotes
      };
    }

    async batchAddTagToItems(itemIDs, tagName) {
      if (!this.isTagManaged(tagName)) {
        throw new Error(tr("errTagNotManaged", { name: tagName }));
      }
      let count = 0;
      await Zotero.DB.executeTransaction(async () => {
        for (let id of itemIDs) {
          let item = Zotero.Items.get(id);
          if (!item || item.hasTag(tagName)) continue;
          item.addTag(tagName);
          await item.save({ skipDateModifiedUpdate: true });
          count++;
        }
      });
      return count;
    }

    async batchRemoveTagFromItems(itemIDs, tagName) {
      let count = 0;
      await Zotero.DB.executeTransaction(async () => {
        for (let id of itemIDs) {
          let item = Zotero.Items.get(id);
          if (!item || !item.hasTag(tagName)) continue;
          item.removeTag(tagName);
          await item.save({ skipDateModifiedUpdate: true });
          count++;
        }
      });
      return count;
    }

    async toggleItemTag(itemID, tagName) {
      let item = Zotero.Items.get(itemID);
      if (!item || item.deleted) return false;
      if (typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes([item]);
      }
      if (item.hasTag(tagName)) {
        item.removeTag(tagName);
        await item.saveTx();
        return false;
      }
      if (!this.isTagManaged(tagName)) {
        throw new Error(tr("errTagNotManaged", { name: tagName }));
      }
      item.addTag(tagName);
      await item.saveTx();
      return true;
    }

    async getCanvasData() {
      let libraryID = Zotero.Libraries.userLibraryID;
      let library = Zotero.Libraries.get(libraryID);
      await library.waitForDataLoad("item");

      // 1. Load Zotero collections with hierarchical path & descendant map
      let rawCols = [];
      try {
        rawCols = Zotero.Collections.getByLibrary(libraryID, true, false) || [];
      } catch (_e) {
        rawCols = [];
      }
      let colById = new Map();
      let childrenMap = new Map();
      for (let c of rawCols) {
        if (!c || c.deleted) continue;
        colById.set(c.id, c);
        let pid = c.parentID || 0;
        if (!childrenMap.has(pid)) childrenMap.set(pid, []);
        childrenMap.get(pid).push(c.id);
      }

      function buildColPath(col) {
        let parts = [col.name];
        let curr = col;
        let guard = 0;
        while (curr.parentID && colById.has(curr.parentID) && guard < 12) {
          curr = colById.get(curr.parentID);
          parts.unshift(curr.name);
          guard++;
        }
        return parts.join(" / ");
      }

      function collectDescendants(colId) {
        let out = [colId];
        let kids = childrenMap.get(colId) || [];
        for (let k of kids) {
          out.push(...collectDescendants(k));
        }
        return out;
      }

      let collections = [...colById.values()]
        .map((c) => ({
          id: c.id,
          name: c.name,
          pathName: buildColPath(c),
          parentID: c.parentID || null,
          descendantIds: collectDescendants(c.id)
        }))
        .sort((a, b) => a.pathName.localeCompare(b.pathName, "zh"));

      // 2. Load all active annotations, notes, and their parent papers in one batch
      let allItems = await Zotero.Items.getAll(libraryID, false, false, false);
      let activeItems = allItems.filter((it) => it && !it.deleted);
      let noteAndAnnItems = activeItems.filter((it) => it.isAnnotation() || it.isNote());

      let parentSet = new Map();
      for (let item of noteAndAnnItems) {
        try {
          if (item.isAnnotation()) {
            let att = item.parentItem;
            if (att) {
              parentSet.set(att.id, att);
              if (att.parentItem) parentSet.set(att.parentItem.id, att.parentItem);
            }
          } else if (item.isNote() && item.parentItem) {
            parentSet.set(item.parentItem.id, item.parentItem);
          }
        } catch (_e) {}
      }

      let toLoad = [...noteAndAnnItems, ...parentSet.values()];
      if (toLoad.length > 0 && typeof Zotero.Items.loadDataTypes === "function") {
        await Zotero.Items.loadDataTypes(toLoad);
      }

      let papersMap = new Map();
      let elements = [];

      function ensurePaperRecord(parentItem, fallbackAttachmentID) {
        if (!parentItem) {
          if (!papersMap.has("__standalone__")) {
            papersMap.set("__standalone__", {
              id: "__standalone__",
              rawId: null,
              key: "",
              isVirtual: true,
              title: tr("standaloneNote"),
              authors: "",
              year: "",
              collectionIds: [],
              attachmentID: null
            });
          }
          return papersMap.get("__standalone__");
        }

        let pid = String(parentItem.id);
        if (!papersMap.has(pid)) {
          let title = tr("untitledPaper");
          let authors = "";
          let year = "";
          let colIds = [];
          try {
            title = parentItem.getField("title") || tr("untitledPaper");
          } catch (_e) {}
          try {
            authors = parentItem.getField("firstCreator", !!Zotero.isWin) || "";
          } catch (_e) {}
          try {
            let y = parentItem.getField("year");
            if (y && y !== "0000") year = String(y);
          } catch (_e) {}
          try {
            colIds = parentItem.getCollections() || [];
          } catch (_e) {}

          let attID = fallbackAttachmentID || null;
          if (!attID && parentItem.isAttachment && parentItem.isAttachment()) {
            attID = parentItem.id;
          }
          papersMap.set(pid, {
            id: pid,
            rawId: parentItem.id,
            key: parentItem.key || "",
            isVirtual: false,
            title,
            authors,
            year,
            collectionIds: colIds,
            attachmentID: attID
          });
        } else if (fallbackAttachmentID && !papersMap.get(pid).attachmentID) {
          papersMap.get(pid).attachmentID = fallbackAttachmentID;
        }
        return papersMap.get(pid);
      }

      for (let item of noteAndAnnItems) {
        if (this.isInternalConfigNote(item)) continue;
        let isAnn = item.isAnnotation();
        let isNote = item.isNote();

        let rawTags = [];
        try {
          rawTags = item.getTags() || [];
        } catch (_e) {}
        let tagNames = rawTags.map((tg) => tg.tag).filter(Boolean);

        let attachmentID = null;
        let parentPaper = null;
        try {
          if (isAnn) {
            let att = item.parentItem;
            if (att) {
              attachmentID = att.id;
              parentPaper = att.parentItem || att;
            }
          } else if (isNote) {
            parentPaper = item.parentItem || null;
          }
        } catch (_e) {}

        let paperRec = ensurePaperRecord(parentPaper, attachmentID);

        let comment = "";
        let quotedText = "";
        let noteText = "";
        let preview = "";
        let pageLabel = "";
        let annotationColor = "";

        if (isAnn) {
          try {
            comment = stripHtml(item.annotationComment || "");
            quotedText = (item.annotationText || "").trim();
            pageLabel = item.annotationPageLabel || "";
            annotationColor = item.annotationColor || "";
            preview = comment || quotedText || `[${item.annotationType || tr("kindAnnotation")}]`;
          } catch (_e) {
            preview = `[${tr("kindAnnotation")}]`;
          }
        } else {
          try {
            noteText = stripHtml(item.getNote() || "");
            preview = noteText || tr("emptyNotePreview");
          } catch (_e) {
            preview = `[${tr("kindNote")}]`;
          }
        }

        elements.push({
          id: item.id,
          key: item.key || "",
          kind: isAnn ? "annotation" : "note",
          paperId: paperRec.id,
          attachmentID: attachmentID || paperRec.attachmentID || null,
          pageLabel,
          pageNum: parseInt(pageLabel, 10) || 0,
          annotationColor,
          comment,
          quotedText,
          noteText,
          preview: preview.slice(0, 180),
          tags: tagNames
        });
      }

      // Sort elements cleanly by paper then page number
      elements.sort((a, b) => a.pageNum - b.pageNum || a.id - b.id);

      let managedTags = this.getTags().map((tg) => ({
        ...tg,
        resolvedColor: this.getTagColor(tg.name)
      }));

      return {
        groups: this.getGroups(),
        managedTags,
        collections,
        papers: [...papersMap.values()],
        elements
      };
    }
  }

  return Store;
})();
