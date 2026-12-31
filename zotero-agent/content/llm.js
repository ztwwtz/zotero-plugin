/* global Zotero, ZoteroAgentAgy */
"use strict";

var ZoteroAgentLLM = (function () {
  const MAX_TOOL_STEPS = 8;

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

  function serializeToolResult(res) {
    let str = typeof res === "string" ? res : JSON.stringify(res);
    if (str.length > 24000) {
      return str.slice(0, 24000) + "... [truncated]";
    }
    return str;
  }

  function isToolUnsupportedError(err) {
    let msg = String((err && err.message) || "").toLowerCase();
    return (
      (msg.includes("400") || msg.includes("422") || msg.includes("404")) &&
      (msg.includes("tool") || msg.includes("function") || msg.includes("not support"))
    );
  }

  function isStreamOptionsUnsupportedError(err) {
    let msg = String((err && err.message) || "").toLowerCase();
    return (msg.includes("400") || msg.includes("422")) && msg.includes("stream_options");
  }

  function newUsageAcc() {
    return {
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      lastContextTokens: 0,
      hasUsage: false
    };
  }

  function addUsage(acc, delta) {
    if (!delta) return;
    let stepIn = Number.isFinite(delta.inputTokens) ? delta.inputTokens : 0;
    let stepOut = Number.isFinite(delta.outputTokens) ? delta.outputTokens : 0;
    let stepReason = Number.isFinite(delta.reasoningTokens) ? delta.reasoningTokens : 0;
    let stepCache = Number.isFinite(delta.cachedTokens) ? delta.cachedTokens : 0;
    let stepTotal = Number.isFinite(delta.totalTokens) ? delta.totalTokens : stepIn + stepOut + stepReason;

    acc.inputTokens += stepIn;
    acc.outputTokens += stepOut;
    acc.reasoningTokens += stepReason;
    acc.cachedTokens += stepCache;
    acc.totalTokens += stepTotal;
    // Latest step's input + output approximates the actual current context window occupancy
    acc.lastContextTokens = stepIn + stepOut;
    acc.hasUsage = true;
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

  // ---- 1. OpenAI Chat Completions (/v1/chat/completions) ----
  async function runOpenAIChatLoop({ profile, systemPrompt, messages, tools, onDelta, onReasoning, onUsage, onToolStart, onToolDone, executeTool, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl);
    let url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";

    let headers = { "Content-Type": "application/json" };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers.Authorization = "Bearer " + String(profile.apiKey).trim();
    }

    let wireMessages = [];
    if (systemPrompt) wireMessages.push({ role: "system", content: systemPrompt });
    for (let m of messages) wireMessages.push({ role: m.role, content: m.content });

    let openAITools =
      Array.isArray(tools) && tools.length > 0
        ? tools.map((t) => ({
            type: "function",
            function: { name: t.name, description: t.description, parameters: t.parameters }
          }))
        : null;

    let usageAcc = newUsageAcc();
    let sendStreamOptions = true;

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal && signal.aborted) break;
      let body = {
        model: profile.model,
        messages: wireMessages,
        stream: true
      };
      if (sendStreamOptions) {
        body.stream_options = { include_usage: true };
      }
      if (openAITools) {
        body.tools = openAITools;
        body.tool_choice = "auto";
      }
      if (!isReasoningOrCodexModel(profile.model) && Number.isFinite(Number(profile.temperature))) {
        body.temperature = Number(profile.temperature);
      }

      let res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        let err = new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
        if (sendStreamOptions && isStreamOptionsUnsupportedError(err)) {
          sendStreamOptions = false;
          step--;
          continue;
        }
        throw err;
      }

      let turnText = "";
      let toolCallMap = new Map();
      let stepUsage = null;

      let contentType = (res.headers && res.headers.get("content-type")) || "";
      if (contentType.includes("application/json")) {
        let json = await res.json();
        let msg = json?.choices?.[0]?.message;
        if (msg?.reasoning_content && onReasoning) onReasoning(msg.reasoning_content);
        if (msg?.content) {
          turnText += msg.content;
          if (onDelta) onDelta(msg.content);
        }
        if (Array.isArray(msg?.tool_calls)) {
          msg.tool_calls.forEach((tc, idx) => toolCallMap.set(idx, tc));
        }
        if (json && json.usage) stepUsage = json.usage;
      } else {
        await readSSEStream(
          res,
          (data) => {
            try {
              let json = JSON.parse(data);
              if (json && json.usage) {
                stepUsage = json.usage;
              }
              let delta = json?.choices?.[0]?.delta;
              if (!delta) return;
              if (delta.reasoning_content && onReasoning) onReasoning(delta.reasoning_content);
              if (delta.content) {
                turnText += delta.content;
                if (onDelta) onDelta(delta.content);
              }
              if (Array.isArray(delta.tool_calls)) {
                for (let tc of delta.tool_calls) {
                  let idx = Number.isInteger(tc.index) ? tc.index : 0;
                  let cur = toolCallMap.get(idx) || { id: "", type: "function", function: { name: "", arguments: "" } };
                  if (tc.id) cur.id = tc.id;
                  if (tc.function && tc.function.name) cur.function.name += tc.function.name;
                  if (tc.function && tc.function.arguments) cur.function.arguments += tc.function.arguments;
                  toolCallMap.set(idx, cur);
                }
              }
            } catch (_e) {}
          },
          signal
        );
      }

      if (stepUsage) {
        addUsage(usageAcc, {
          inputTokens: Number(stepUsage.prompt_tokens) || 0,
          outputTokens: Number(stepUsage.completion_tokens) || 0,
          reasoningTokens: Number(stepUsage?.completion_tokens_details?.reasoning_tokens) || 0,
          cachedTokens: Number(stepUsage?.prompt_tokens_details?.cached_tokens) || 0,
          totalTokens: Number(stepUsage.total_tokens) || undefined
        });
        if (onUsage) onUsage({ ...usageAcc });
      }

      let calls = [...toolCallMap.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((c) => c.function && c.function.name);
      if (calls.length === 0 || !executeTool) break;

      wireMessages.push({
        role: "assistant",
        content: turnText || null,
        tool_calls: calls.map((c, idx) => ({
          id: c.id || `call_${step}_${idx}`,
          type: "function",
          function: { name: c.function.name, arguments: c.function.arguments || "{}" }
        }))
      });

      for (let i = 0; i < calls.length; i++) {
        if (signal && signal.aborted) break;
        let c = calls[i];
        let callId = c.id || `call_${step}_${i}`;
        let name = c.function.name;
        let rawArgs = c.function.arguments || "{}";
        if (onToolStart) onToolStart({ id: callId, name, args: rawArgs });
        let result = await executeTool(name, rawArgs);
        if (onToolDone) onToolDone({ id: callId, name, args: rawArgs }, result);
        wireMessages.push({
          role: "tool",
          tool_call_id: callId,
          content: serializeToolResult(result)
        });
      }
    }
  }

  // ---- 2. OpenAI Responses / Codex (/v1/responses) ----
  async function runOpenAIResponsesLoop({ profile, systemPrompt, messages, tools, onDelta, onReasoning, onUsage, onToolStart, onToolDone, executeTool, signal }) {
    let { fetchFn } = getFetchAndDecoders();
    let base = trimSlash(profile.baseUrl || "https://api.openai.com/v1");
    let url = base.endsWith("/responses") ? base : normalizeOpenAIBase(base) + "/responses";

    let headers = { "Content-Type": "application/json" };
    if (profile.apiKey && String(profile.apiKey).trim()) {
      headers.Authorization = "Bearer " + String(profile.apiKey).trim();
    }

    let inputItems = messages.map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content
    }));

    let respTools =
      Array.isArray(tools) && tools.length > 0
        ? tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            parameters: t.parameters
          }))
        : null;

    let usageAcc = newUsageAcc();

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal && signal.aborted) break;
      let body = {
        model: profile.model,
        input: inputItems,
        stream: true
      };
      if (systemPrompt) body.instructions = systemPrompt;
      if (respTools) body.tools = respTools;
      if (!isReasoningOrCodexModel(profile.model) && Number.isFinite(Number(profile.temperature))) {
        body.temperature = Number(profile.temperature);
      }

      let res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
      }

      let fnCalls = new Map();
      let streamErr = null;
      let stepUsage = null;

      let contentType = (res.headers && res.headers.get("content-type")) || "";
      if (contentType.includes("application/json")) {
        let json = await res.json();
        if (json.usage) stepUsage = json.usage;
        if (json.output_text && onDelta) onDelta(json.output_text);
        if (Array.isArray(json.output)) {
          for (let item of json.output) {
            if (!item) continue;
            if (item.type === "function_call") {
              fnCalls.set(item.id || item.call_id, {
                call_id: item.call_id || item.id,
                name: item.name,
                arguments: item.arguments || "{}"
              });
            } else if (Array.isArray(item.content)) {
              for (let part of item.content) {
                if (part && part.text && onDelta) onDelta(part.text);
              }
            }
          }
        }
      } else {
        await readSSEStream(
          res,
          (data) => {
            try {
              let json = JSON.parse(data);
              let type = json && json.type;
              if (type === "response.completed" && json.response && json.response.usage) {
                stepUsage = json.response.usage;
              } else if (type === "response.output_text.delta" && json.delta) {
                if (onDelta) onDelta(json.delta);
              } else if (
                (type === "response.reasoning_text.delta" || type === "response.reasoning_summary_text.delta") &&
                json.delta
              ) {
                if (onReasoning) onReasoning(json.delta);
              } else if (type === "response.output_item.added" && json.item && json.item.type === "function_call") {
                let it = json.item;
                fnCalls.set(it.id || it.call_id, {
                  call_id: it.call_id || it.id,
                  name: it.name || "",
                  arguments: it.arguments || ""
                });
              } else if (type === "response.function_call_arguments.delta" && json.item_id) {
                let cur = fnCalls.get(json.item_id) || { call_id: json.item_id, name: "", arguments: "" };
                cur.arguments += json.delta || "";
                fnCalls.set(json.item_id, cur);
              } else if (type === "response.function_call_arguments.done" && json.item_id) {
                let cur = fnCalls.get(json.item_id);
                if (cur && typeof json.arguments === "string") cur.arguments = json.arguments;
              } else if (type === "error" || type === "response.failed") {
                streamErr = new Error(json?.error?.message || json?.response?.error?.message || "Responses API error");
              }
            } catch (_e) {}
          },
          signal
        );
      }

      if (stepUsage) {
        addUsage(usageAcc, {
          inputTokens: Number(stepUsage.input_tokens) || 0,
          outputTokens: Number(stepUsage.output_tokens) || 0,
          reasoningTokens: Number(stepUsage?.output_tokens_details?.reasoning_tokens) || 0,
          cachedTokens: Number(stepUsage?.input_tokens_details?.cached_tokens) || 0,
          totalTokens: Number(stepUsage.total_tokens) || undefined
        });
        if (onUsage) onUsage({ ...usageAcc });
      }

      if (streamErr) throw streamErr;
      let calls = [...fnCalls.values()].filter((c) => c.name);
      if (calls.length === 0 || !executeTool) break;

      for (let c of calls) {
        if (signal && signal.aborted) break;
        inputItems.push({
          type: "function_call",
          call_id: c.call_id,
          name: c.name,
          arguments: c.arguments || "{}"
        });
        if (onToolStart) onToolStart({ id: c.call_id, name: c.name, args: c.arguments || "{}" });
        let result = await executeTool(c.name, c.arguments || "{}");
        if (onToolDone) onToolDone({ id: c.call_id, name: c.name, args: c.arguments || "{}" }, result);
        inputItems.push({
          type: "function_call_output",
          call_id: c.call_id,
          output: serializeToolResult(result)
        });
      }
    }
  }

  // ---- 3. Google Gemini (/v1beta/models/{model}:streamGenerateContent?alt=sse) ----
  async function runGeminiLoop({ profile, systemPrompt, messages, tools, onDelta, onReasoning, onUsage, onToolStart, onToolDone, executeTool, signal }) {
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

    let geminiTools =
      Array.isArray(tools) && tools.length > 0
        ? [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters
              }))
            }
          ]
        : null;

    let usageAcc = newUsageAcc();

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal && signal.aborted) break;
      let body = { contents };
      if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] };
      if (geminiTools) body.tools = geminiTools;
      if (Number.isFinite(Number(profile.temperature))) {
        body.generationConfig = { temperature: Number(profile.temperature) };
      }

      let res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
      }

      let streamErr = null;
      let collectedModelParts = [];
      let fnCalls = [];
      let stepUsage = null;

      await readSSEStream(
        res,
        (data) => {
          try {
            let json = JSON.parse(data);
            if (json && json.error) {
              streamErr = new Error(json.error.message || JSON.stringify(json.error));
              return;
            }
            if (json && json.usageMetadata) {
              stepUsage = json.usageMetadata;
            }
            let parts = json?.candidates?.[0]?.content?.parts || [];
            for (let part of parts) {
              if (!part) continue;
              if (part.functionCall && part.functionCall.name) {
                let cloned = { functionCall: part.functionCall };
                if (part.thoughtSignature) cloned.thoughtSignature = part.thoughtSignature;
                collectedModelParts.push(cloned);
                fnCalls.push({
                  id: `g_${step}_${fnCalls.length}`,
                  name: part.functionCall.name,
                  args: part.functionCall.args || {}
                });
              } else if (part.text) {
                if (part.thought) {
                  if (onReasoning) onReasoning(part.text);
                } else {
                  if (onDelta) onDelta(part.text);
                  collectedModelParts.push({ text: part.text });
                }
              }
            }
          } catch (_e) {}
        },
        signal
      );

      if (stepUsage) {
        addUsage(usageAcc, {
          inputTokens: Number(stepUsage.promptTokenCount) || 0,
          outputTokens: Number(stepUsage.candidatesTokenCount) || 0,
          reasoningTokens: Number(stepUsage.thoughtsTokenCount) || 0,
          cachedTokens: Number(stepUsage.cachedContentTokenCount) || 0,
          totalTokens: Number(stepUsage.totalTokenCount) || undefined
        });
        if (onUsage) onUsage({ ...usageAcc });
      }

      if (streamErr) throw streamErr;
      if (fnCalls.length === 0 || !executeTool) break;

      contents.push({ role: "model", parts: collectedModelParts });

      let responseParts = [];
      for (let call of fnCalls) {
        if (signal && signal.aborted) break;
        if (onToolStart) onToolStart(call);
        let result = await executeTool(call.name, call.args);
        if (onToolDone) onToolDone(call, result);
        let wrapped = result && typeof result === "object" && !Array.isArray(result) ? result : { result };
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: wrapped
          }
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }
  }

  // ---- 4. Anthropic Claude (/v1/messages) ----
  async function runAnthropicLoop({ profile, systemPrompt, messages, tools, onDelta, onReasoning, onUsage, onToolStart, onToolDone, executeTool, signal }) {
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

    let wireMessages = messages.map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content
    }));

    let claudeTools =
      Array.isArray(tools) && tools.length > 0
        ? tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters
          }))
        : null;

    let usageAcc = newUsageAcc();

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal && signal.aborted) break;
      let body = {
        model: profile.model,
        max_tokens: 4096,
        stream: true,
        messages: wireMessages
      };
      if (systemPrompt) body.system = systemPrompt;
      if (claudeTools) body.tools = claudeTools;
      if (Number.isFinite(Number(profile.temperature))) {
        body.temperature = Number(profile.temperature);
      }

      let res = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal });
      if (!res.ok) {
        let errText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${res.statusText}${errText ? " — " + errText.slice(0, 300) : ""}`);
      }

      let blocks = new Map();
      let turnText = "";
      let stepInput = 0;
      let stepOutput = 0;
      let stepCached = 0;
      let gotUsage = false;

      await readSSEStream(
        res,
        (data) => {
          try {
            let json = JSON.parse(data);
            if (json.type === "message_start" && json.message && json.message.usage) {
              stepInput = Number(json.message.usage.input_tokens) || 0;
              stepCached = Number(json.message.usage.cache_read_input_tokens) || 0;
              gotUsage = true;
            } else if (json.type === "message_delta" && json.usage) {
              stepOutput = Number(json.usage.output_tokens) || stepOutput;
              gotUsage = true;
            } else if (json.type === "content_block_start" && json.content_block) {
              let b = json.content_block;
              if (b.type === "tool_use") {
                blocks.set(json.index, { type: "tool_use", id: b.id, name: b.name, partialJson: "" });
              }
            } else if (json.type === "content_block_delta" && json.delta) {
              if (json.delta.type === "thinking_delta" && json.delta.thinking && onReasoning) {
                onReasoning(json.delta.thinking);
              } else if (json.delta.type === "text_delta" && json.delta.text) {
                turnText += json.delta.text;
                if (onDelta) onDelta(json.delta.text);
              } else if (json.delta.type === "input_json_delta" && json.delta.partial_json) {
                let b = blocks.get(json.index);
                if (b) b.partialJson += json.delta.partial_json;
              }
            }
          } catch (_e) {}
        },
        signal
      );

      if (gotUsage) {
        addUsage(usageAcc, {
          inputTokens: stepInput,
          outputTokens: stepOutput,
          cachedTokens: stepCached,
          totalTokens: stepInput + stepOutput
        });
        if (onUsage) onUsage({ ...usageAcc });
      }

      let toolBlocks = [...blocks.values()].filter((b) => b.type === "tool_use" && b.name);
      if (toolBlocks.length === 0 || !executeTool) break;

      let assistantContent = [];
      if (turnText) assistantContent.push({ type: "text", text: turnText });
      for (let tb of toolBlocks) {
        let parsedInput = {};
        try {
          parsedInput = tb.partialJson ? JSON.parse(tb.partialJson) : {};
        } catch (_e) {}
        tb.parsedInput = parsedInput;
        assistantContent.push({ type: "tool_use", id: tb.id, name: tb.name, input: parsedInput });
      }
      wireMessages.push({ role: "assistant", content: assistantContent });

      let toolResults = [];
      for (let tb of toolBlocks) {
        if (signal && signal.aborted) break;
        let call = { id: tb.id, name: tb.name, args: tb.parsedInput };
        if (onToolStart) onToolStart(call);
        let result = await executeTool(tb.name, tb.parsedInput);
        if (onToolDone) onToolDone(call, result);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tb.id,
          content: serializeToolResult(result)
        });
      }
      wireMessages.push({ role: "user", content: toolResults });
    }
  }

  async function listModels(profile) {
    if (!profile) throw new Error("No LLM profile configured");
    let proto = String(profile.protocol || "openai").toLowerCase();
    if (proto === "agy") {
      if (typeof ZoteroAgentAgy === "undefined") throw new Error("agy module not loaded");
      return ZoteroAgentAgy.listModels();
    }
    let { fetchFn } = getFetchAndDecoders();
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

  async function dispatchByProtocol(opts) {
    let proto = String(opts.profile.protocol || "openai").toLowerCase();
    if (proto === "agy") {
      if (typeof ZoteroAgentAgy === "undefined") throw new Error("agy module not loaded");
      return ZoteroAgentAgy.streamChat(opts);
    }
    if (proto === "gemini") return runGeminiLoop(opts);
    if (proto === "anthropic") return runAnthropicLoop(opts);
    if (proto === "openai-responses" || prefersResponsesAPI(opts.profile)) {
      return runOpenAIResponsesLoop(opts);
    }
    try {
      return await runOpenAIChatLoop(opts);
    } catch (e) {
      let msg = String((e && e.message) || "").toLowerCase();
      if (msg.includes("v1/responses") || msg.includes("not a chat model")) {
        return runOpenAIResponsesLoop(opts);
      }
      throw e;
    }
  }

  async function streamChat(opts) {
    if (!opts || !opts.profile) throw new Error("No LLM profile configured");
    let hadDelta = false;
    let wrappedOpts = {
      ...opts,
      onDelta: (c) => {
        hadDelta = true;
        if (opts.onDelta) opts.onDelta(c);
      }
    };
    try {
      return await dispatchByProtocol(wrappedOpts);
    } catch (e) {
      // Automatic fallback if an endpoint / local model rejects tool declarations
      if (!hadDelta && opts.tools && opts.tools.length > 0 && isToolUnsupportedError(e)) {
        return dispatchByProtocol({ ...opts, tools: null, executeTool: null });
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
