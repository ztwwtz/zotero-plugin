/* global Zotero, IOUtils, PathUtils */
"use strict";

var ZoteroAgentHistory = (function () {
  const MAX_SESSIONS = 60;
  const MAX_MESSAGES_PER_SESSION = 60;
  const LEGACY_PREF_THREAD = "extensions.zotero-agent.lastThread";

  function getHistoryFilePath() {
    try {
      if (Zotero.DataDirectory && Zotero.DataDirectory.dir) {
        return PathUtils.join(Zotero.DataDirectory.dir, "zotero-agent-history.json");
      }
    } catch (_e) {}
    return "";
  }

  function deriveTitle(messages) {
    let firstUser = (messages || []).find((m) => m && m.role === "user" && m.content);
    if (!firstUser) return "New Chat";
    let raw = String(firstUser.content)
      .split(/\r?\n/)
      .map((l) => l.replace(/^>\s*/, "").trim())
      .filter(Boolean)[0] || "";
    let clean = raw.replace(/\s+/g, " ").trim();
    return clean.length > 46 ? clean.slice(0, 46) + "…" : clean || "New Chat";
  }

  function sanitizeMessages(messages) {
    return (messages || [])
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-MAX_MESSAGES_PER_SESSION)
      .map((m) => ({
        role: m.role,
        content: String(m.content || ""),
        reasoning: m.reasoning ? String(m.reasoning) : "",
        toolSteps: Array.isArray(m.toolSteps)
          ? m.toolSteps.map((s) => ({ id: s.id || "", name: s.name || "", label: String(s.label || ""), status: "done" }))
          : [],
        usage: m.usage && m.usage.hasUsage
          ? {
              inputTokens: Number(m.usage.inputTokens) || 0,
              outputTokens: Number(m.usage.outputTokens) || 0,
              reasoningTokens: Number(m.usage.reasoningTokens) || 0,
              cachedTokens: Number(m.usage.cachedTokens) || 0,
              totalTokens: Number(m.usage.totalTokens) || 0,
              lastContextTokens: Number(m.usage.lastContextTokens) || 0,
              estimated: !!m.usage.estimated,
              hasUsage: true
            }
          : null,
        isSummary: !!m.isSummary,
        compactedCount: Number(m.compactedCount) || 0,
        isContextBreak: !!m.isContextBreak,
        isError: !!m.isError
      }));
  }

  function readLegacyPrefMessages() {
    try {
      let raw = Zotero.Prefs.get(LEGACY_PREF_THREAD, true);
      if (raw) {
        let arr = JSON.parse(String(raw));
        if (Array.isArray(arr) && arr.length > 0) {
          return sanitizeMessages(arr);
        }
      }
    } catch (_e) {}
    return [];
  }

  async function loadAll() {
    let filePath = getHistoryFilePath();
    if (filePath) {
      try {
        let exists = await IOUtils.exists(filePath);
        if (exists) {
          let text = await IOUtils.readUTF8(filePath);
          let parsed = JSON.parse(text);
          if (parsed && Array.isArray(parsed.sessions)) {
            return {
              activeId: parsed.activeId || null,
              sessions: parsed.sessions
            };
          }
        }
      } catch (e) {
        Zotero.logError(e);
      }
    }

    // One-time migration from v0.1.5 single-thread pref
    let legacyMsgs = readLegacyPrefMessages();
    if (legacyMsgs.length > 0) {
      let migrated = {
        id: "s-" + Date.now(),
        title: deriveTitle(legacyMsgs),
        docTitle: "",
        updatedAt: Date.now(),
        messages: legacyMsgs
      };
      let state = { activeId: migrated.id, sessions: [migrated] };
      await saveAll(state);
      return state;
    }

    return { activeId: null, sessions: [] };
  }

  async function saveAll(state) {
    let filePath = getHistoryFilePath();
    if (!filePath) return;
    try {
      let trimmedSessions = (state.sessions || [])
        .filter((s) => s && s.id && Array.isArray(s.messages) && s.messages.length > 0)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, MAX_SESSIONS)
        .map((s) => ({
          id: s.id,
          title: s.title || deriveTitle(s.messages),
          docTitle: s.docTitle || "",
          updatedAt: s.updatedAt || Date.now(),
          messages: sanitizeMessages(s.messages)
        }));
      let payload = {
        activeId: state.activeId || null,
        sessions: trimmedSessions
      };
      await IOUtils.writeUTF8(filePath, JSON.stringify(payload, null, 2));
    } catch (e) {
      Zotero.logError(e);
    }
  }

  return {
    loadAll,
    saveAll,
    deriveTitle,
    sanitizeMessages
  };
})();
