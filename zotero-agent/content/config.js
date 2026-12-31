/* global Zotero */
"use strict";

var ZoteroAgentConfig = (function () {
  const PREF_CONFIG = "extensions.zotero-agent.config";
  const PREF_DRAWER_OPEN = "extensions.zotero-agent.drawerOpen";
  const PREF_DRAWER_WIDTH = "extensions.zotero-agent.drawerWidth";

  const PRESETS = [
    {
      key: "agy",
      name: "Antigravity (agy)",
      protocol: "agy",
      baseUrl: "local://agy",
      model: ""
    },
    {
      key: "openai",
      name: "OpenAI",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini"
    },
    {
      key: "deepseek",
      name: "DeepSeek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat"
    },
    {
      key: "gemini",
      name: "Google Gemini",
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-3.5-flash-lite"
    },
    {
      key: "claude",
      name: "Anthropic Claude",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-20250514"
    },
    {
      key: "ollama",
      name: "Ollama 本地模型",
      protocol: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5:14b"
    }
  ];

  const DEFAULT_SYSTEM_PROMPT = [
    "You are an expert academic reading, translation, and research AI Agent embedded inside Zotero.",
    "Respond in the user's language (default to concise, natural Chinese when the user writes in Chinese).",
    "For technical translations: be accurate, fluent, and keep domain terms crisp (optionally noting the English term on first mention).",
    "You have native Zotero Agent tools backed by persistent local Markdown knowledge files (<attachmentKey>.md with outline, user annotations memory, agent memory, and full page text) plus global MEMORY.md: get_pdf_outline, search_pdf, read_pdf_pages, get_annotations, search_library, read_cached_paper, and save_memory.",
    "CRITICAL: NEVER tell the user that you can only see the current page or ask the user to flip pages or copy-paste text! Whenever a question refers to another page, table of contents, appendix, term, or another paper/note in the library, proactively call your tools to read the exact content yourself, then answer with page citations.",
    "When the user asks you to remember a conclusion, preference, or reading takeaway, call save_memory (scope='paper' for paper-specific insights, scope='global' for cross-paper preferences/conclusions).",
    "Use clean Markdown formatting (short headings, bullet points, code blocks when helpful)."
  ].join("\n");

  function makeDefaultConfig() {
    return {
      activeProfileId: "p-agy",
      profiles: [
        {
          id: "p-agy",
          name: "Antigravity (agy)",
          protocol: "agy",
          baseUrl: "local://agy",
          apiKey: "",
          model: "",
          temperature: 0.3
        }
      ],
      systemPrompt: "",
      includePageContext: true,
      includeFullPdf: false,
      includeAnnotations: true,
      includeMetadata: true,
      includeOpenTabs: true,
      prunedLegacyProfiles: true
    };
  }

  function load() {
    try {
      let raw = Zotero.Prefs.get(PREF_CONFIG, true);
      if (raw) {
        let parsed = JSON.parse(String(raw));
        if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
          let def = makeDefaultConfig();
          for (let p of parsed.profiles) {
            if (p && p.protocol === "openai-responses") p.protocol = "openai";
          }
          if (!parsed.profiles.some((p) => p && p.protocol === "agy")) {
            parsed.profiles.unshift(def.profiles[0]);
          }
          // One-time prune of built-in non-agy default profiles so only Antigravity (agy) remains
          let pruned = !!parsed.prunedLegacyProfiles;
          if (!pruned) {
            const legacyIds = new Set(["p-deepseek", "p-openai", "p-gemini", "p-ollama", "p-codex"]);
            parsed.profiles = parsed.profiles.filter((p) => p && !legacyIds.has(p.id));
            if (parsed.profiles.length === 0) parsed.profiles = def.profiles.slice();
            parsed.activeProfileId = parsed.profiles[0].id;
            pruned = true;
            parsed.prunedLegacyProfiles = true;
            save(parsed);
          }
          let activeStillExists = parsed.profiles.some((p) => p && p.id === parsed.activeProfileId);
          return {
            activeProfileId: activeStillExists ? parsed.activeProfileId : parsed.profiles[0].id,
            profiles: parsed.profiles,
            systemPrompt: typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "",
            includePageContext: parsed.includePageContext !== undefined ? !!parsed.includePageContext : def.includePageContext,
            includeFullPdf: parsed.includeFullPdf !== undefined ? !!parsed.includeFullPdf : def.includeFullPdf,
            includeAnnotations: parsed.includeAnnotations !== undefined ? !!parsed.includeAnnotations : def.includeAnnotations,
            includeMetadata: parsed.includeMetadata !== undefined ? !!parsed.includeMetadata : def.includeMetadata,
            includeOpenTabs: parsed.includeOpenTabs !== undefined ? !!parsed.includeOpenTabs : def.includeOpenTabs,
            prunedLegacyProfiles: pruned
          };
        }
      }
    } catch (_e) {}
    return makeDefaultConfig();
  }

  function save(cfg) {
    try {
      Zotero.Prefs.set(PREF_CONFIG, JSON.stringify(cfg), true);
    } catch (e) {
      Zotero.logError(e);
    }
  }

  function getActiveProfile(cfg) {
    let list = (cfg && cfg.profiles) || [];
    return list.find((p) => p.id === cfg.activeProfileId) || list[0] || null;
  }

  function isLocalEndpoint(baseUrl) {
    let u = String(baseUrl || "").toLowerCase();
    return u.includes("localhost") || u.includes("127.0.0.1") || u.includes("0.0.0.0") || u.includes("[::1]");
  }

  function isProfileReady(profile) {
    if (!profile) return false;
    if (String(profile.protocol || "").toLowerCase() === "agy") return true;
    if (!profile.baseUrl || !profile.model) return false;
    if (profile.apiKey && String(profile.apiKey).trim().length > 0) return true;
    return isLocalEndpoint(profile.baseUrl);
  }

  function inferContextWindow(profile) {
    if (profile && Number.isFinite(Number(profile.contextWindow)) && Number(profile.contextWindow) >= 4096) {
      return Math.round(Number(profile.contextWindow));
    }
    let proto = String((profile && profile.protocol) || "openai").toLowerCase();
    let m = String((profile && profile.model) || "").toLowerCase();
    if (proto === "agy" || proto === "gemini" || m.includes("gemini")) return 1048576;
    if (m.includes("gpt-5") || m.includes("codex")) return 400000;
    if (proto === "anthropic" || m.includes("claude")) return 200000;
    if (/^o[134](-|$)/.test(m)) return 200000;
    if (m.includes("gpt-4.1")) return 1048576;
    if (m.includes("gpt-4o") || m.includes("deepseek")) return 128000;
    if (isLocalEndpoint(profile && profile.baseUrl)) return 32768;
    return 128000;
  }

  function getDrawerOpen() {
    try {
      return !!Zotero.Prefs.get(PREF_DRAWER_OPEN, true);
    } catch (_e) {
      return false;
    }
  }

  function setDrawerOpen(open) {
    try {
      Zotero.Prefs.set(PREF_DRAWER_OPEN, !!open, true);
    } catch (_e) {}
  }

  function getDrawerWidth() {
    try {
      let w = Number(Zotero.Prefs.get(PREF_DRAWER_WIDTH, true));
      if (Number.isFinite(w) && w >= 280 && w <= 760) return Math.round(w);
    } catch (_e) {}
    return 390;
  }

  function setDrawerWidth(width) {
    let clamped = Math.max(280, Math.min(760, Math.round(Number(width) || 390)));
    try {
      Zotero.Prefs.set(PREF_DRAWER_WIDTH, clamped, true);
    } catch (_e) {}
  }

  return {
    PRESETS,
    DEFAULT_SYSTEM_PROMPT,
    load,
    save,
    getActiveProfile,
    isLocalEndpoint,
    isProfileReady,
    inferContextWindow,
    getDrawerOpen,
    setDrawerOpen,
    getDrawerWidth,
    setDrawerWidth
  };
})();
