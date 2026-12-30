/* global Zotero */
"use strict";

var ZoteroAgentConfig = (function () {
  const PREF_CONFIG = "extensions.zotero-agent.config";
  const PREF_DRAWER_OPEN = "extensions.zotero-agent.drawerOpen";
  const PREF_DRAWER_WIDTH = "extensions.zotero-agent.drawerWidth";

  const PRESETS = [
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
    "You are an expert academic reading, translation, and research assistant embedded inside Zotero.",
    "Respond in the user's language (default to concise, natural Chinese when the user writes in Chinese).",
    "For technical translations: be accurate, fluent, and keep domain terms crisp (optionally noting the English term on first mention).",
    "When paper metadata, current page text, or user annotations are supplied in context, ground your answer strictly in them and clearly distinguish between what the paper states vs. your own analysis.",
    "Use clean Markdown formatting (short headings, bullet points, code blocks when helpful)."
  ].join("\n");

  function makeDefaultConfig() {
    return {
      activeProfileId: "p-deepseek",
      profiles: [
        {
          id: "p-deepseek",
          name: "DeepSeek",
          protocol: "openai",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "",
          model: "deepseek-chat",
          temperature: 0.3
        },
        {
          id: "p-openai",
          name: "OpenAI",
          protocol: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          model: "gpt-4o-mini",
          temperature: 0.3
        },
        {
          id: "p-gemini",
          name: "Google Gemini",
          protocol: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKey: "",
          model: "gemini-3.5-flash-lite",
          temperature: 0.3
        },
        {
          id: "p-ollama",
          name: "Ollama 本地",
          protocol: "openai",
          baseUrl: "http://localhost:11434/v1",
          apiKey: "",
          model: "qwen2.5:14b",
          temperature: 0.3
        }
      ],
      systemPrompt: "",
      includePageContext: true,
      includeAnnotations: true,
      includeMetadata: true,
      includeOpenTabs: true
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
            if (p && p.id === "p-openai" && (p.name === "OpenAI / 中转站" || p.name === "OpenAI / 兼容中转")) {
              p.name = "OpenAI";
            }
          }
          return {
            activeProfileId: parsed.activeProfileId || parsed.profiles[0].id,
            profiles: parsed.profiles,
            systemPrompt: typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "",
            includePageContext: parsed.includePageContext !== undefined ? !!parsed.includePageContext : def.includePageContext,
            includeAnnotations: parsed.includeAnnotations !== undefined ? !!parsed.includeAnnotations : def.includeAnnotations,
            includeMetadata: parsed.includeMetadata !== undefined ? !!parsed.includeMetadata : def.includeMetadata,
            includeOpenTabs: parsed.includeOpenTabs !== undefined ? !!parsed.includeOpenTabs : def.includeOpenTabs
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
    if (!profile || !profile.baseUrl || !profile.model) return false;
    if (profile.apiKey && String(profile.apiKey).trim().length > 0) return true;
    return isLocalEndpoint(profile.baseUrl);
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
    getDrawerOpen,
    setDrawerOpen,
    getDrawerWidth,
    setDrawerWidth
  };
})();
