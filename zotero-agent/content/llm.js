/* global Zotero, ZoteroAgentConfig */
"use strict";

var ZoteroAgentLLM = (function () {
  function getFetchAndDecoders() {
    let win = Zotero.getMainWindow && Zotero.getMainWindow();
    let fetchFn = (win && win.fetch && win.fetch.bind(win)) || (typeof fetch === "function" ? fetch : null);
    let AbortCtrl = (win && win.AbortController) || (typeof AbortController === "function" ? AbortController : null);
    let Decoder = (win && win.TextDecoder) || (typeof TextDecoder === "function" ? TextDecoder : null);
    return { fetchFn, AbortCtrl, Decoder };
  }

  function trimSlash(url) {
    return String(url || "").trim().replace(/\/+$/, "");
  }

  function isReasoningOrCodexModel(model) {
    let m = String(model || "").toLowerCase();
    return m.includes("codex") || /^o[134](-|$)/.test(m) || m.startsWith("gpt-5") || m.includes("deepseek-reasoner");
  }

  function prefersResponsesAPI(profile) {
    let base = trimSlash(profile && profile.baseUrl).toLowerCase();
    if (base.endsWith("/responses")) return true;
    let m = String((profile && profile.model) || "").toLowerCase();
    return m.includes("codex");
  }

  function normalizeOpenAIBase(baseUrl) {
    let b = trimSlash(baseUrl || "https://api.openai.com/v1");
    b = b.replace(/\/chat\/completions$/i, "").replace(/\/responses$/i, "");
    return b;
  }

  async function readSSEStream(response, onEventData, signal) {
    let { Decoder } = getFetchAndDecoders();
    if (!response.body || typeof response.body.getReader !== "function") {
      let fullText = await response.text();
      onEventData(fullText, true);
      return;
    }

    let reader = response.body.getReader();
    let decoder = new Decoder("utf-8");
    let buffer = "";

    try {
      while (true) {
        if (signal && signal.aborted) break;
        let { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (let line of lines) {
          let trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(":")) continue;
          if (trimmed.startsWith("data:")) {
            let data = trimmed.slice(5).trim();
            if (data === "[DONE]") return;
            onEventData(data, false);
          }
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (let line of buffer.split(/\r?\n/)) {
          let trimmed = line.trim();
          if (trimmed.startsWith("data:")) {
            let data = trimmed.slice(5).trim();
            if (data && data !== "[DONE]") onEventData(data, false);
          }
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (_e) {}
    }
  }

  async function streamOpenAI({ profile, systemPrompt, messages, onDelta, onReasoning, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl);
    let url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";

    let headers = { "Content-Type": "application/json" };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers.Authorization = "Bearer " + String(profile.apiKey).trim();
    }

    let payloadMessages = [];
    if (systemPrompt) {
      payloadMessages.push({ role: "system", content: systemPrompt });
    }
    for (let m of messages) {
      payloadMessages.push({ role: m.role, content: m.content });
    }

    let body = {
      model: profile.model,
      messages: payloadMessages,
      stream: true
    };
    if (!isReasoningOrCodexModel(profile.model) && Number.isFinite(Number(profile.temperature))) {
      body.temperature = Number(profile.temperature);
    }

    let res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      let errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
    }

    let contentType = (res.headers && res.headers.get("content-type")) || "";
    if (contentType.includes("application/json")) {
      let json = await res.json();
      let msg = json?.choices?.[0]?.message;
      if (msg?.reasoning_content && onReasoning) onReasoning(msg.reasoning_content);
      if (msg?.content && onDelta) onDelta(msg.content);
      return;
    }

    await readSSEStream(
      res,
      (data) => {
        try {
          let json = JSON.parse(data);
          let delta = json?.choices?.[0]?.delta;
          if (!delta) return;
          if (delta.reasoning_content && onReasoning) onReasoning(delta.reasoning_content);
          if (delta.content && onDelta) onDelta(delta.content);
        } catch (_e) {}
      },
      signal
    );
  }

  async function streamGemini({ profile, systemPrompt, messages, onDelta, onReasoning, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
    let modelPath = profile.model.startsWith("models/") ? profile.model : "models/" + profile.model;
    let url = `${base}/${modelPath}:streamGenerateContent?alt=sse`;

    let headers = { "Content-Type": "application/json" };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers["x-goog-api-key"] = String(profile.apiKey).trim();
    }

    let contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    }));

    let body = { contents };
    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }
    if (Number.isFinite(Number(profile.temperature))) {
      body.generationConfig = { temperature: Number(profile.temperature) };
    }

    let res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      let errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
    }

    let streamErr = null;
    await readSSEStream(
      res,
      (data) => {
        try {
          let json = JSON.parse(data);
          if (json && json.error) {
            streamErr = new Error(json.error.message || JSON.stringify(json.error));
            return;
          }
          let parts = json?.candidates?.[0]?.content?.parts || [];
          for (let part of parts) {
            if (!part || !part.text) continue;
            if (part.thought && onReasoning) onReasoning(part.text);
            else if (onDelta) onDelta(part.text);
          }
        } catch (_e) {}
      },
      signal
    );
    if (streamErr) throw streamErr;
  }

  async function streamAnthropic({ profile, systemPrompt, messages, onDelta, onReasoning, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl || "https://api.anthropic.com");
    let url = base.endsWith("/v1/messages") ? base : base + "/v1/messages";

    let headers = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers["x-api-key"] = String(profile.apiKey).trim();
    }

    let body = {
      model: profile.model,
      max_tokens: 4096,
      stream: true,
      messages: messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content
      }))
    };
    if (systemPrompt) body.system = systemPrompt;
    if (Number.isFinite(Number(profile.temperature))) {
      body.temperature = Number(profile.temperature);
    }

    let res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      let errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
    }

    await readSSEStream(
      res,
      (data) => {
        try {
          let json = JSON.parse(data);
          if (json.type === "content_block_delta" && json.delta) {
            if (json.delta.type === "thinking_delta" && json.delta.thinking && onReasoning) {
              onReasoning(json.delta.thinking);
            } else if (json.delta.type === "text_delta" && json.delta.text && onDelta) {
              onDelta(json.delta.text);
            }
          }
        } catch (_e) {}
      },
      signal
    );
  }

  async function streamOpenAIResponses({ profile, systemPrompt, messages, onDelta, onReasoning, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl || "https://api.openai.com/v1");
    let url = base.endsWith("/responses") ? base : normalizeOpenAIBase(base) + "/responses";

    let headers = { "Content-Type": "application/json" };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers.Authorization = "Bearer " + String(profile.apiKey).trim();
    }

    let input = messages.map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content
    }));

    let body = {
      model: profile.model,
      input,
      stream: true
    };
    if (systemPrompt) body.instructions = systemPrompt;
    if (!isReasoningOrCodexModel(profile.model) && Number.isFinite(Number(profile.temperature))) {
      body.temperature = Number(profile.temperature);
    }

    let res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      let errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
    }

    let contentType = (res.headers && res.headers.get("content-type")) || "";
    if (contentType.includes("application/json")) {
      let json = await res.json();
      if (json.output_text && onDelta) {
        onDelta(json.output_text);
        return;
      }
      if (Array.isArray(json.output)) {
        for (let item of json.output) {
          if (item && Array.isArray(item.content)) {
            for (let part of item.content) {
              if (part && part.text && onDelta) onDelta(part.text);
            }
          }
        }
      }
      return;
    }

    let streamErr = null;
    await readSSEStream(
      res,
      (data) => {
        try {
          let json = JSON.parse(data);
          let type = json && json.type;
          if (type === "response.output_text.delta" && json.delta) {
            if (onDelta) onDelta(json.delta);
          } else if (
            (type === "response.reasoning_text.delta" || type === "response.reasoning_summary_text.delta") &&
            json.delta
          ) {
            if (onReasoning) onReasoning(json.delta);
          } else if (type === "error" || type === "response.failed") {
            let msg = json?.error?.message || json?.response?.error?.message || "Responses API error";
            streamErr = new Error(msg);
          }
        } catch (_e) {}
      },
      signal
    );
    if (streamErr) throw streamErr;
  }

  async function listModels(profile) {
    if (!profile) throw new Error("No LLM profile configured");
    let { fetchFn } = getFetchAndDecoders();
    let proto = String(profile.protocol || "openai").toLowerCase();
    let apiKey = String(profile.apiKey || "").trim();

    if (proto === "gemini") {
      let base = trimSlash(profile.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
      let url = `${base}/models?pageSize=200`;
      let headers = {};
      if (apiKey) headers["x-goog-api-key"] = apiKey;
      let res = await fetchFn(url, { method: "GET", headers });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 260) : ""}`);
      }
      let json = await res.json();
      let models = (json.models || [])
        .filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => String(m.name || "").replace(/^models\//, ""))
        .filter(Boolean);
      return [...new Set(models)].sort((a, b) => b.localeCompare(a));
    }

    if (proto === "anthropic") {
      let base = trimSlash(profile.baseUrl || "https://api.anthropic.com").replace(/\/v1\/messages$/i, "");
      let url = base.endsWith("/v1") ? base + "/models" : base + "/v1/models";
      let headers = {
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      };
      if (apiKey) headers["x-api-key"] = apiKey;
      let res = await fetchFn(url, { method: "GET", headers });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 260) : ""}`);
      }
      let json = await res.json();
      let models = (json.data || []).map((m) => m && m.id).filter(Boolean);
      return [...new Set(models)].sort();
    }

    // OpenAI / OpenAI Responses (Codex) / DeepSeek / Proxy / Ollama
    let base = normalizeOpenAIBase(profile.baseUrl);
    let url = base + "/models";
    let headers = {};
    if (apiKey) headers.Authorization = "Bearer " + apiKey;
    let res = await fetchFn(url, { method: "GET", headers });
    if (!res.ok) {
      let errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 260) : ""}`);
    }
    let json = await res.json();
    let models = [];
    if (Array.isArray(json.data)) {
      models = json.data.map((m) => m && m.id).filter(Boolean);
    } else if (Array.isArray(json.models)) {
      models = json.models.map((m) => m && (m.id || m.name)).filter(Boolean);
    }
    return [...new Set(models)].sort();
  }

  function createAbortController() {
    let { AbortCtrl } = getFetchAndDecoders();
    return AbortCtrl ? new AbortCtrl() : { signal: undefined, abort: () => {} };
  }

  async function streamChat({ profile, systemPrompt, messages, onDelta, onReasoning, signal }) {
    if (!profile) throw new Error("No LLM profile configured");
    let proto = String(profile.protocol || "openai").toLowerCase();
    if (proto === "gemini") {
      return streamGemini({ profile, systemPrompt, messages, onDelta, onReasoning, signal });
    }
    if (proto === "anthropic") {
      return streamAnthropic({ profile, systemPrompt, messages, onDelta, onReasoning, signal });
    }
    if (proto === "openai-responses" || prefersResponsesAPI(profile)) {
      return streamOpenAIResponses({ profile, systemPrompt, messages, onDelta, onReasoning, signal });
    }
    try {
      return await streamOpenAI({ profile, systemPrompt, messages, onDelta, onReasoning, signal });
    } catch (e) {
      let msg = String((e && e.message) || "").toLowerCase();
      if (msg.includes("v1/responses") || msg.includes("not a chat model")) {
        return streamOpenAIResponses({ profile, systemPrompt, messages, onDelta, onReasoning, signal });
      }
      throw e;
    }
  }

  async function testConnection(profile) {
    let ctrl = createAbortController();
    let reply = "";
    await streamChat({
      profile,
      systemPrompt: "Reply briefly with OK.",
      messages: [{ role: "user", content: "Ping" }],
      onDelta: (chunk) => {
        reply += chunk;
      },
      signal: ctrl.signal
    });
    return reply.trim().slice(0, 80) || "OK";
  }

  return {
    streamChat,
    listModels,
    testConnection,
    createAbortController
  };
})();
