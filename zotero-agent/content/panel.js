/* global Zotero, Components, ZoteroAgentI18n, ZoteroAgentConfig, ZoteroAgentHistory, ZoteroAgentLLM, ZoteroAgentContext, ZoteroAgentMarkdown */
"use strict";

var ZoteroAgentPanel = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";

  function escapeHtml(str) {
    return ZoteroAgentMarkdown.escapeHtml(str);
  }

  function setHtml(target, html) {
    let doc = target.ownerDocument;
    let parser = new doc.defaultView.DOMParser();
    let parsed = parser.parseFromString(String(html || ""), "text/html");
    let frag = doc.createDocumentFragment();
    for (let node of [...parsed.body.childNodes]) {
      frag.appendChild(doc.importNode(node, true));
    }
    target.replaceChildren(frag);
  }

  function copyToClipboard(win, text) {
    try {
      let str = String(text || "");
      if (win && win.navigator && win.navigator.clipboard && win.navigator.clipboard.writeText) {
        win.navigator.clipboard.writeText(str).catch(() => {});
        return;
      }
      const gClipboardHelper = Components.classes["@mozilla.org/widget/clipboardhelper;1"].getService(
        Components.interfaces.nsIClipboardHelper
      );
      gClipboardHelper.copyString(str);
    } catch (_e) {}
  }

  function formatHistoryTime(ts) {
    if (!ts) return "";
    let d = new Date(ts);
    let now = new Date();
    let hh = String(d.getHours()).padStart(2, "0");
    let mm = String(d.getMinutes()).padStart(2, "0");
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return `${hh}:${mm}`;
    }
    let mo = String(d.getMonth() + 1).padStart(2, "0");
    let day = String(d.getDate()).padStart(2, "0");
    return `${mo}-${day} ${hh}:${mm}`;
  }

  class PanelController {
    constructor(win, shadowRoot, cssText, { onClose }) {
      this._win = win;
      this._shadow = shadowRoot;
      this._onClose = onClose;
      this._config = ZoteroAgentConfig.load();
      this._mode = "chat"; // "chat" | "history" | "settings"
      this._editingProfileId = this._config.activeProfileId;
      this._sessions = [];
      this._activeSessionId = null;
      this._messages = [];
      this._historyQuery = "";
      this._activeCtx = null;
      this._quotedText = "";
      this._isStreaming = false;
      this._abortCtrl = null;
      this._testStatus = null; // { ok, text }
      this._fetchedModels = [];
      this._modelFilter = "";
      this._fetchingModels = false;

      this._initShadow(cssText);
      this._loadHistoryAndContext();
    }

    async _loadHistoryAndContext() {
      try {
        let loaded = await ZoteroAgentHistory.loadAll();
        this._sessions = loaded.sessions || [];
        if (loaded.activeId) {
          let hit = this._sessions.find((s) => s.id === loaded.activeId);
          if (hit) {
            this._activeSessionId = hit.id;
            this._messages = hit.messages.slice();
          }
        }
        if (this._mode === "chat") {
          this._renderMessages();
        } else if (this._mode === "history") {
          this._renderHistoryView();
        }
      } catch (e) {
        Zotero.logError(e);
      }
      await this.refreshContext();
    }

    _persistCurrentSession() {
      if (this._messages.length > 0) {
        let now = Date.now();
        let docTitle = (this._activeCtx && this._activeCtx.title) || "";
        if (!this._activeSessionId) {
          this._activeSessionId = "s-" + now + "-" + Math.floor(Math.random() * 1000);
        }
        let existing = this._sessions.find((s) => s.id === this._activeSessionId);
        let cleanMsgs = ZoteroAgentHistory.sanitizeMessages(this._messages);
        if (existing) {
          existing.messages = cleanMsgs;
          existing.updatedAt = now;
          if (!existing.title || existing.title === "New Chat") {
            existing.title = ZoteroAgentHistory.deriveTitle(cleanMsgs);
          }
          if (docTitle && !existing.docTitle) existing.docTitle = docTitle;
        } else {
          this._sessions.unshift({
            id: this._activeSessionId,
            title: ZoteroAgentHistory.deriveTitle(cleanMsgs),
            docTitle,
            updatedAt: now,
            messages: cleanMsgs
          });
        }
        this._sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      }
      ZoteroAgentHistory.saveAll({
        activeId: this._activeSessionId,
        sessions: this._sessions
      }).catch((e) => Zotero.logError(e));
    }

    _initShadow(cssText) {
      let doc = this._shadow.ownerDocument;
      let style = doc.createElementNS(HTML_NS, "style");
      style.textContent = cssText;
      this._shadow.appendChild(style);

      this._root = doc.createElementNS(HTML_NS, "div");
      this._root.className = "app-root";
      this._shadow.appendChild(this._root);

      this._renderFull();
    }

    _getMessages() {
      return this._messages;
    }

    async refreshContext() {
      try {
        this._activeCtx = await ZoteroAgentContext.getActiveContext(this._win);
        this._renderContextBar();
        if (this._mode === "chat" && this._messages.length === 0) {
          this._renderMessages();
        }
      } catch (e) {
        Zotero.logError(e);
      }
    }

    async handleSelectionAction(action, selectedText) {
      let clean = String(selectedText || "").trim();
      if (!clean) return;
      this._mode = "chat";
      await this.refreshContext();

      let t = ZoteroAgentI18n.t;
      if (action === "ask") {
        this._quotedText = clean;
        this._renderFull();
        let input = this._shadow.getElementById("zaInput");
        if (input) input.focus();
        return;
      }

      let prompt =
        action === "explain"
          ? t("promptExplainSelection", { text: clean })
          : t("promptTranslateSelection", { text: clean });
      this._quotedText = "";
      this._renderFull();
      await this._sendUserMessage(prompt);
    }

    _renderFull() {
      let t = ZoteroAgentI18n.t;
      let activeProfile = ZoteroAgentConfig.getActiveProfile(this._config);
      let profileOptions = this._config.profiles
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${p.id === this._config.activeProfileId ? "selected" : ""}>${escapeHtml(p.name)}</option>`
        )
        .join("");

      setHtml(
        this._root,
        `
        <div class="header">
          <div class="header-left">
            <span class="brand"><span class="brand-dot"></span>${escapeHtml(t("pluginTitle"))}</span>
            <select id="zaQuickProfile" class="model-select" title="${escapeHtml(activeProfile ? activeProfile.model : "")}">
              ${profileOptions}
            </select>
          </div>
          <div class="header-actions">
            <button id="zaNewChat" type="button" class="icon-btn" title="${escapeHtml(t("newChat"))}">+ ${escapeHtml(t("newChat"))}</button>
            <button id="zaHistoryBtn" type="button" class="icon-btn ${this._mode === "history" ? "is-active" : ""}" title="${escapeHtml(t("historyTip"))}">🕒</button>
            <button id="zaSettingsBtn" type="button" class="icon-btn ${this._mode === "settings" ? "is-active" : ""}" title="${escapeHtml(t("settingsTip"))}">⚙</button>
            <button id="zaCloseBtn" type="button" class="icon-btn" title="${escapeHtml(t("closeTip"))}">✕</button>
          </div>
        </div>

        <div id="zaCtxBar" class="ctx-bar ${this._mode === "chat" ? "" : "hidden"}"></div>

        <div id="zaChatView" class="chat-view ${this._mode === "chat" ? "" : "hidden"}">
          <div id="zaMessages" class="messages"></div>
          <div id="zaQuoteBox" class="quote-box ${this._quotedText ? "" : "hidden"}"></div>
          <div class="composer">
            <div class="composer-box">
              <textarea id="zaInput" class="composer-input" rows="2" placeholder="${escapeHtml(t("inputPlaceholder"))}"></textarea>
              <div class="composer-footer">
                <span id="zaModelHint" class="composer-hint">${escapeHtml(activeProfile ? activeProfile.model : "")}</span>
                <button id="zaSendBtn" type="button" class="btn ${this._isStreaming ? "danger" : "primary"}">
                  ${escapeHtml(this._isStreaming ? t("btnStop") : t("btnSend"))}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div id="zaHistoryView" class="history-view ${this._mode === "history" ? "" : "hidden"}"></div>
        <div id="zaSettingsView" class="settings-view ${this._mode === "settings" ? "" : "hidden"}"></div>
        `
      );

      this._bindHeaderEvents();
      this._renderContextBar();
      if (this._mode === "chat") {
        this._renderMessages();
        this._renderQuoteBox();
        this._bindComposerEvents();
      } else if (this._mode === "history") {
        this._renderHistoryView();
      } else {
        this._renderSettingsView();
      }
    }

    _bindHeaderEvents() {
      this._shadow.getElementById("zaQuickProfile")?.addEventListener("change", (ev) => {
        this._config.activeProfileId = ev.target.value;
        this._editingProfileId = ev.target.value;
        ZoteroAgentConfig.save(this._config);
        this._renderFull();
      });

      this._shadow.getElementById("zaNewChat")?.addEventListener("click", () => {
        this._stopStreaming();
        // Current non-empty session stays archived in this._sessions; start a clean new one
        if (this._messages.length > 0) {
          this._persistCurrentSession();
        }
        this._activeSessionId = null;
        this._messages = [];
        ZoteroAgentHistory.saveAll({ activeId: null, sessions: this._sessions }).catch(() => {});
        this._quotedText = "";
        this._mode = "chat";
        this._renderFull();
      });

      this._shadow.getElementById("zaHistoryBtn")?.addEventListener("click", () => {
        this._mode = this._mode === "history" ? "chat" : "history";
        this._renderFull();
      });

      this._shadow.getElementById("zaSettingsBtn")?.addEventListener("click", () => {
        this._mode = this._mode === "settings" ? "chat" : "settings";
        this._editingProfileId = this._config.activeProfileId;
        this._testStatus = null;
        this._renderFull();
      });

      this._shadow.getElementById("zaCloseBtn")?.addEventListener("click", () => {
        if (this._onClose) this._onClose();
      });
    }

    _renderContextBar() {
      let bar = this._shadow.getElementById("zaCtxBar");
      if (!bar) return;
      let t = ZoteroAgentI18n.t;
      let ctx = this._activeCtx;
      let hasDoc = !!(ctx && ctx.title);
      let pageLabel =
        ctx && ctx.pageNumber ? t("ctxCurrentPage", { page: ctx.pageNumber }) : t("ctxCurrentPageGeneric");
      let pageChars = ctx && ctx.pageText ? ctx.pageText.length : 0;
      let pageTip = `${t("ctxToggleTip")} (${pageChars > 0 ? pageChars + " chars" : "no text"})`;
      let annCount = ctx && ctx.annotations ? ctx.annotations.length : 0;
      let openTabs = (ctx && ctx.openTabs) || [];
      let openTabsTip = openTabs.length
        ? `${t("ctxToggleTip")}\n` +
          openTabs.map((tb, idx) => `${idx + 1}. ${tb.isActive ? "★ " : ""}${tb.title}${tb.pageNumber ? " (P." + tb.pageNumber + ")" : ""}`).join("\n")
        : t("ctxToggleTip");

      setHtml(
        bar,
        `
        <div class="ctx-doc-row">
          <span class="ctx-doc-title ${hasDoc ? "" : "is-empty"}" title="${escapeHtml(hasDoc ? ctx.title : "")}">
            ${escapeHtml(hasDoc ? ctx.title : t("noActiveDoc"))}
          </span>
          <button id="zaRefreshCtx" type="button" class="icon-btn" title="${escapeHtml(t("ctxRefreshTip"))}">↻</button>
        </div>
        ${
          hasDoc || openTabs.length > 0
            ? `<div class="ctx-chips">
                ${
                  ctx && ctx.hasReader
                    ? `<button type="button" data-ctx-toggle="includePageContext" class="ctx-chip ${this._config.includePageContext ? "is-on" : ""}" title="${escapeHtml(pageTip)}">
                        <span class="chip-dot"></span>${escapeHtml(pageLabel)}
                      </button>`
                    : ""
                }
                ${
                  hasDoc
                    ? `<button type="button" data-ctx-toggle="includeAnnotations" class="ctx-chip ${this._config.includeAnnotations ? "is-on" : ""}" title="${escapeHtml(t("ctxToggleTip"))}">
                        <span class="chip-dot"></span>${escapeHtml(t("ctxAnnotations", { count: annCount }))}
                      </button>
                      <button type="button" data-ctx-toggle="includeMetadata" class="ctx-chip ${this._config.includeMetadata ? "is-on" : ""}" title="${escapeHtml(t("ctxToggleTip"))}">
                        <span class="chip-dot"></span>${escapeHtml(t("ctxMetadata"))}
                      </button>`
                    : ""
                }
                ${
                  openTabs.length > 0
                    ? `<button type="button" data-ctx-toggle="includeOpenTabs" class="ctx-chip ${this._config.includeOpenTabs ? "is-on" : ""}" title="${escapeHtml(openTabsTip)}">
                        <span class="chip-dot"></span>${escapeHtml(t("ctxOpenTabs", { count: openTabs.length }))}
                      </button>`
                    : ""
                }
              </div>`
            : ""
        }
        `
      );

      bar.querySelector("#zaRefreshCtx")?.addEventListener("click", () => {
        this.refreshContext();
      });

      for (let btn of bar.querySelectorAll("[data-ctx-toggle]")) {
        btn.addEventListener("click", () => {
          let key = btn.dataset.ctxToggle;
          this._config[key] = !this._config[key];
          ZoteroAgentConfig.save(this._config);
          this._renderContextBar();
        });
      }
    }

    _renderQuoteBox() {
      let box = this._shadow.getElementById("zaQuoteBox");
      if (!box) return;
      if (!this._quotedText) {
        box.classList.add("hidden");
        return;
      }
      let t = ZoteroAgentI18n.t;
      box.classList.remove("hidden");
      setHtml(
        box,
        `
        <div class="quote-head">
          <span>❝ ${escapeHtml(t("quoteLabel"))}</span>
          <button id="zaClearQuote" type="button" class="msg-act-btn" title="${escapeHtml(t("quoteClear"))}">✕</button>
        </div>
        <div class="quote-text">${escapeHtml(this._quotedText)}</div>
        `
      );
      box.querySelector("#zaClearQuote")?.addEventListener("click", () => {
        this._quotedText = "";
        this._renderQuoteBox();
      });
    }

    _renderMessages(preserveScroll = false) {
      let listEl = this._shadow.getElementById("zaMessages");
      if (!listEl) return;
      let t = ZoteroAgentI18n.t;
      let msgs = this._getMessages();
      let activeProfile = ZoteroAgentConfig.getActiveProfile(this._config);
      let ready = ZoteroAgentConfig.isProfileReady(activeProfile);

      let wasNearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 60;

      if (msgs.length === 0) {
        let banner = !ready
          ? `<div class="config-banner">
              <span>${escapeHtml(t("needConfigBanner"))}</span>
              <button id="zaBannerCfg" type="button" class="btn primary">${escapeHtml(t("openSettingsNow"))}</button>
            </div>`
          : "";
        let hasReader = !!(this._activeCtx && this._activeCtx.hasReader);
        let hasAnns = !!(this._activeCtx && this._activeCtx.annotations && this._activeCtx.annotations.length > 0);
        let quickHtml = hasReader
          ? `<div class="quick-grid">
              <button type="button" class="quick-btn" data-quick="translate">${escapeHtml(t("quickTranslatePage"))}</button>
              <button type="button" class="quick-btn" data-quick="summarize">${escapeHtml(t("quickSummarizePage"))}</button>
              <button type="button" class="quick-btn" data-quick="terms">${escapeHtml(t("quickExplainTerms"))}</button>
              ${hasAnns ? `<button type="button" class="quick-btn" data-quick="notes">${escapeHtml(t("quickSynthesizeNotes"))}</button>` : ""}
            </div>`
          : "";

        setHtml(
          listEl,
          `${banner}
          <div class="empty-state">
            <div class="empty-icon">✦</div>
            <div class="empty-title">${escapeHtml(t("emptyTitle"))}</div>
            <div class="empty-desc">${escapeHtml(t("emptyDesc"))}</div>
            ${quickHtml}
          </div>`
        );

        listEl.querySelector("#zaBannerCfg")?.addEventListener("click", () => {
          this._mode = "settings";
          this._renderFull();
        });

        for (let qbtn of listEl.querySelectorAll("[data-quick]")) {
          qbtn.addEventListener("click", () => {
            let k = qbtn.dataset.quick;
            let map = {
              translate: t("promptTranslatePage"),
              summarize: t("promptSummarizePage"),
              terms: t("promptExplainTerms"),
              notes: t("promptSynthesizeNotes")
            };
            if (map[k]) this._sendUserMessage(map[k]);
          });
        }
        return;
      }

      let html = msgs
        .map((m, idx) => {
          if (m.role === "user") {
            return `<div class="msg role-user"><div class="msg-bubble">${escapeHtml(m.content)}</div></div>`;
          }
          let isLastStreaming = this._isStreaming && idx === msgs.length - 1;
          let reasoningHtml = m.reasoning
            ? `<details class="msg-reasoning" ${isLastStreaming && !m.content ? "open" : ""}>
                <summary>${escapeHtml(t("thinkingLabel"))}</summary>
                <div class="msg-reasoning-body">${escapeHtml(m.reasoning)}</div>
              </details>`
            : "";
          let bodyHtml = m.content ? ZoteroAgentMarkdown.render(m.content) : "";
          let cursor = isLastStreaming ? `<span class="stream-cursor"></span>` : "";
          let actionsHtml = !isLastStreaming
            ? `<div class="msg-actions">
                <button type="button" class="msg-act-btn" data-copy-idx="${idx}">${escapeHtml(t("btnCopy"))}</button>
                ${idx === msgs.length - 1 ? `<button type="button" class="msg-act-btn" data-retry-idx="${idx}">${escapeHtml(t("btnRetry"))}</button>` : ""}
              </div>`
            : "";
          return `
            <div class="msg role-assistant ${m.isError ? "is-error" : ""}">
              <div class="msg-bubble">
                ${reasoningHtml}
                <div class="md-body">${bodyHtml}${cursor}</div>
              </div>
              ${actionsHtml}
            </div>`;
        })
        .join("");

      setHtml(listEl, html);

      // Bind copy buttons (reply + code blocks) & retry
      for (let btn of listEl.querySelectorAll("[data-copy-idx]")) {
        btn.addEventListener("click", () => {
          let m = msgs[Number(btn.dataset.copyIdx)];
          if (m) {
            copyToClipboard(this._win, m.content);
            btn.textContent = t("btnCopied");
            let w = this._win;
            if (w && w.setTimeout) w.setTimeout(() => (btn.textContent = t("btnCopy")), 1200);
          }
        });
      }

      for (let btn of listEl.querySelectorAll(".md-copy-code")) {
        btn.addEventListener("click", () => {
          let codeEl = btn.closest(".md-code-block")?.querySelector("pre code");
          if (codeEl) {
            copyToClipboard(this._win, codeEl.textContent || "");
            btn.textContent = t("btnCopied");
            let w = this._win;
            if (w && w.setTimeout) w.setTimeout(() => (btn.textContent = "Copy"), 1200);
          }
        });
      }

      for (let btn of listEl.querySelectorAll("[data-retry-idx]")) {
        btn.addEventListener("click", () => {
          this._retryLast();
        });
      }

      if (!preserveScroll || wasNearBottom) {
        listEl.scrollTop = listEl.scrollHeight;
      }
    }

    _bindComposerEvents() {
      let input = this._shadow.getElementById("zaInput");
      let sendBtn = this._shadow.getElementById("zaSendBtn");
      if (!input || !sendBtn) return;

      const autoSize = () => {
        input.style.height = "auto";
        input.style.height = Math.min(150, Math.max(44, input.scrollHeight)) + "px";
      };

      input.addEventListener("input", autoSize);
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          this._submitComposer();
        }
      });

      sendBtn.addEventListener("click", () => {
        if (this._isStreaming) {
          this._stopStreaming();
        } else {
          this._submitComposer();
        }
      });
    }

    _submitComposer() {
      if (this._isStreaming) return;
      let input = this._shadow.getElementById("zaInput");
      if (!input) return;
      let text = String(input.value || "").trim();
      if (!text && !this._quotedText) return;

      let fullPrompt = text;
      if (this._quotedText) {
        fullPrompt = `> ${this._quotedText.replace(/\n/g, "\n> ")}\n\n${text || ZoteroAgentI18n.t("promptExplainSelection", { text: "" }).trim()}`;
        this._quotedText = "";
        this._renderQuoteBox();
      }
      input.value = "";
      input.style.height = "44px";
      this._sendUserMessage(fullPrompt);
    }

    _stopStreaming() {
      if (this._abortCtrl) {
        try {
          this._abortCtrl.abort();
        } catch (_e) {}
        this._abortCtrl = null;
      }
      this._isStreaming = false;
      this._updateSendBtn();
    }

    _updateSendBtn() {
      let btn = this._shadow.getElementById("zaSendBtn");
      if (!btn) return;
      let t = ZoteroAgentI18n.t;
      btn.textContent = this._isStreaming ? t("btnStop") : t("btnSend");
      btn.classList.toggle("danger", this._isStreaming);
      btn.classList.toggle("primary", !this._isStreaming);
    }

    async _retryLast() {
      if (this._isStreaming) return;
      let msgs = this._getMessages();
      if (msgs.length === 0) return;
      if (msgs[msgs.length - 1].role === "assistant") {
        msgs.pop();
      }
      if (msgs.length === 0 || msgs[msgs.length - 1].role !== "user") {
        this._renderMessages();
        return;
      }
      await this._runAssistantTurn(msgs);
    }

    async _sendUserMessage(promptText) {
      if (this._isStreaming) return;
      let msgs = this._getMessages();
      msgs.push({ role: "user", content: promptText });
      this._persistCurrentSession();
      this._renderMessages();
      await this._runAssistantTurn(msgs);
    }

    async _runAssistantTurn(msgs) {
      let t = ZoteroAgentI18n.t;
      let profile = ZoteroAgentConfig.getActiveProfile(this._config);
      if (!ZoteroAgentConfig.isProfileReady(profile)) {
        msgs.push({ role: "assistant", content: t("errorNoKey"), isError: true });
        this._renderMessages();
        return;
      }

      // Refresh current page right before sending so the latest scrolled page is captured
      try {
        this._activeCtx = await ZoteroAgentContext.getActiveContext(this._win);
        this._renderContextBar();
      } catch (_e) {}

      let baseSys = (this._config.systemPrompt && this._config.systemPrompt.trim()) || ZoteroAgentConfig.DEFAULT_SYSTEM_PROMPT;
      let sysPrompt = ZoteroAgentContext.buildSystemPromptWithContext(baseSys, this._activeCtx, {
        includePageContext: this._config.includePageContext,
        includeAnnotations: this._config.includeAnnotations,
        includeMetadata: this._config.includeMetadata,
        includeOpenTabs: this._config.includeOpenTabs
      });

      let historyForApi = msgs
        .filter((m) => !m.isError)
        .slice(-16)
        .map((m) => ({ role: m.role, content: m.content }));

      let assistantMsg = { role: "assistant", content: "", reasoning: "", isError: false };
      msgs.push(assistantMsg);

      this._isStreaming = true;
      this._abortCtrl = ZoteroAgentLLM.createAbortController();
      this._updateSendBtn();
      this._renderMessages();

      let lastRenderAt = 0;
      const throttledRender = () => {
        let now = Date.now();
        if (now - lastRenderAt >= 55) {
          lastRenderAt = now;
          this._renderMessages(true);
        }
      };

      try {
        await ZoteroAgentLLM.streamChat({
          profile,
          systemPrompt: sysPrompt,
          messages: historyForApi,
          signal: this._abortCtrl.signal,
          onReasoning: (chunk) => {
            assistantMsg.reasoning += chunk;
            throttledRender();
          },
          onDelta: (chunk) => {
            assistantMsg.content += chunk;
            throttledRender();
          }
        });
      } catch (e) {
        if (e && e.name === "AbortError") {
          if (!assistantMsg.content) assistantMsg.content = t("streamingStopped");
        } else {
          assistantMsg.isError = true;
          assistantMsg.content = t("errorPrefix") + (e && e.message ? e.message : String(e));
        }
      } finally {
        this._isStreaming = false;
        this._abortCtrl = null;
        this._persistCurrentSession();
        this._updateSendBtn();
        this._renderMessages(true);
      }
    }

    _renderHistoryView() {
      let view = this._shadow.getElementById("zaHistoryView");
      if (!view) return;
      let t = ZoteroAgentI18n.t;
      let q = String(this._historyQuery || "").trim().toLowerCase();
      let list = this._sessions.filter((s) => {
        if (!q) return true;
        if ((s.title || "").toLowerCase().includes(q)) return true;
        if ((s.docTitle || "").toLowerCase().includes(q)) return true;
        return (s.messages || []).some((m) => (m.content || "").toLowerCase().includes(q));
      });

      let itemsHtml =
        list.length > 0
          ? list
              .map((s) => {
                let isActive = s.id === this._activeSessionId;
                return `
                  <div class="history-item ${isActive ? "is-active" : ""}" data-open-session="${escapeHtml(s.id)}">
                    <div class="history-item-main">
                      <div class="history-item-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div>
                      ${s.docTitle ? `<div class="history-item-doc" title="${escapeHtml(s.docTitle)}">${escapeHtml(s.docTitle)}</div>` : ""}
                      <div class="history-item-meta">
                        ${isActive ? `<span class="history-active-pill">${escapeHtml(t("historyActiveTag"))}</span>` : ""}
                        <span>${escapeHtml(t("historyMsgCount", { count: (s.messages || []).length }))}</span>
                        <span>·</span>
                        <span>${escapeHtml(formatHistoryTime(s.updatedAt))}</span>
                      </div>
                    </div>
                    <button type="button" class="history-del-btn" data-del-session="${escapeHtml(s.id)}" title="${escapeHtml(t("historyDeleteTip"))}">✕</button>
                  </div>`;
              })
              .join("")
          : `<div class="empty-state"><div class="empty-desc">${escapeHtml(t("historyEmpty"))}</div></div>`;

      setHtml(
        view,
        `
        <div class="settings-top">
          <span class="settings-title">${escapeHtml(t("historyTitle"))} (${this._sessions.length})</span>
          <button id="zaHistoryBack" type="button" class="btn">${escapeHtml(t("backToChat"))}</button>
        </div>
        <input id="zaHistorySearch" type="text" class="ctrl-input" value="${escapeHtml(this._historyQuery)}" placeholder="${escapeHtml(t("historySearchPlaceholder"))}" />
        <div class="history-list">${itemsHtml}</div>
        `
      );

      view.querySelector("#zaHistoryBack")?.addEventListener("click", () => {
        this._mode = "chat";
        this._renderFull();
      });

      let searchInput = view.querySelector("#zaHistorySearch");
      searchInput?.addEventListener("input", (ev) => {
        this._historyQuery = ev.target.value || "";
        let pos = searchInput.selectionStart;
        this._renderHistoryView();
        let nextInput = this._shadow.getElementById("zaHistorySearch");
        if (nextInput) {
          nextInput.focus();
          try {
            nextInput.setSelectionRange(pos, pos);
          } catch (_e) {}
        }
      });

      for (let delBtn of view.querySelectorAll("[data-del-session]")) {
        delBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          let id = delBtn.dataset.delSession;
          this._sessions = this._sessions.filter((s) => s.id !== id);
          if (this._activeSessionId === id) {
            this._stopStreaming();
            this._activeSessionId = null;
            this._messages = [];
          }
          ZoteroAgentHistory.saveAll({ activeId: this._activeSessionId, sessions: this._sessions }).catch(() => {});
          this._renderHistoryView();
        });
      }

      for (let card of view.querySelectorAll("[data-open-session]")) {
        card.addEventListener("click", () => {
          let id = card.dataset.openSession;
          let hit = this._sessions.find((s) => s.id === id);
          if (!hit) return;
          this._stopStreaming();
          this._activeSessionId = hit.id;
          this._messages = (hit.messages || []).slice();
          ZoteroAgentHistory.saveAll({ activeId: this._activeSessionId, sessions: this._sessions }).catch(() => {});
          this._mode = "chat";
          this._renderFull();
        });
      }
    }

    _renderSettingsView() {
      let view = this._shadow.getElementById("zaSettingsView");
      if (!view) return;
      let t = ZoteroAgentI18n.t;
      let prof =
        this._config.profiles.find((p) => p.id === this._editingProfileId) ||
        ZoteroAgentConfig.getActiveProfile(this._config);
      this._editingProfileId = prof.id;

      let profOptions = this._config.profiles
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${p.id === prof.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`
        )
        .join("");

      let presetBtns = ZoteroAgentConfig.PRESETS.map(
        (pr) => `<button type="button" class="preset-chip" data-preset="${escapeHtml(pr.key)}">${escapeHtml(pr.name)}</button>`
      ).join("");

      let statusHtml = this._testStatus
        ? `<div class="status-box ${this._testStatus.ok ? "ok" : "err"}">${escapeHtml(this._testStatus.text)}</div>`
        : "";

      let filteredModels = this._fetchedModels;
      if (this._modelFilter) {
        let q = this._modelFilter.toLowerCase();
        filteredModels = this._fetchedModels.filter((m) => m.toLowerCase().includes(q));
      }
      let modelPickerHtml =
        this._fetchedModels.length > 0
          ? `<div class="model-picker">
              <div class="model-picker-head">${escapeHtml(t("modelsFetchedCount", { count: this._fetchedModels.length }))}</div>
              ${
                this._fetchedModels.length > 8
                  ? `<input id="zaModelFilter" type="text" class="ctrl-input" value="${escapeHtml(this._modelFilter)}" placeholder="${escapeHtml(t("modelsFilterPlaceholder"))}" />`
                  : ""
              }
              <div id="zaModelChips" class="model-chips">
                ${filteredModels
                  .slice(0, 80)
                  .map(
                    (m) =>
                      `<button type="button" class="model-chip ${m === prof.model ? "is-active" : ""}" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
                  )
                  .join("")}
              </div>
            </div>`
          : "";

      setHtml(
        view,
        `
        <div class="settings-top">
          <span class="settings-title">${escapeHtml(t("settingsTitle"))}</span>
          <button id="zaBackChat" type="button" class="btn">${escapeHtml(t("backToChat"))}</button>
        </div>

        <div class="field">
          <label>${escapeHtml(t("profileSelect"))}</label>
          <div class="row">
            <select id="zaEditProfileSel" class="ctrl-select" style="flex:1;">${profOptions}</select>
            <button id="zaAddProfile" type="button" class="btn">${escapeHtml(t("btnAddProfile"))}</button>
            <button id="zaDelProfile" type="button" class="btn">${escapeHtml(t("btnDeleteProfile"))}</button>
          </div>
        </div>

        <div class="field">
          <label>${escapeHtml(t("presetTemplates"))}</label>
          <div class="preset-chips">${presetBtns}</div>
        </div>

        <div class="field">
          <label>${escapeHtml(t("fieldProfileName"))}</label>
          <input id="zaProfName" type="text" class="ctrl-input" value="${escapeHtml(prof.name)}" />
        </div>

        <div class="field">
          <label>${escapeHtml(t("fieldProtocol"))}</label>
          <select id="zaProfProto" class="ctrl-select">
            <option value="openai" ${prof.protocol === "openai" ? "selected" : ""}>${escapeHtml(t("protocolOpenAI"))}</option>
            <option value="gemini" ${prof.protocol === "gemini" ? "selected" : ""}>${escapeHtml(t("protocolGemini"))}</option>
            <option value="anthropic" ${prof.protocol === "anthropic" ? "selected" : ""}>${escapeHtml(t("protocolAnthropic"))}</option>
          </select>
        </div>

        <div class="field">
          <label>${escapeHtml(t("fieldBaseUrl"))}</label>
          <input id="zaProfBase" type="text" class="ctrl-input" value="${escapeHtml(prof.baseUrl)}" placeholder="https://api.openai.com/v1" />
        </div>

        <div class="field">
          <label>${escapeHtml(t("fieldApiKey"))}</label>
          <input id="zaProfKey" type="password" class="ctrl-input" value="${escapeHtml(prof.apiKey || "")}" placeholder="${escapeHtml(t("fieldApiKeyPlaceholder"))}" />
        </div>

        <div class="field">
          <div class="row" style="justify-content:space-between;">
            <label>${escapeHtml(t("fieldModel"))}</label>
            <button id="zaFetchModels" type="button" class="btn" ${this._fetchingModels ? "disabled" : ""}>
              ${escapeHtml(this._fetchingModels ? t("fetchingModels") : t("btnFetchModels"))}
            </button>
          </div>
          <div class="row">
            <input id="zaProfModel" type="text" class="ctrl-input" style="flex:2;" value="${escapeHtml(prof.model)}" />
            <input id="zaProfTemp" type="number" step="0.1" min="0" max="2" class="ctrl-input" style="width:72px;" value="${escapeHtml(prof.temperature ?? 0.3)}" title="${escapeHtml(t("fieldTemp"))}" />
          </div>
          ${modelPickerHtml}
        </div>

        <div class="field">
          <label>${escapeHtml(t("fieldSystemPrompt"))}</label>
          <textarea id="zaSysPrompt" class="ctrl-textarea" placeholder="${escapeHtml(t("fieldSystemPromptPlaceholder"))}">${escapeHtml(this._config.systemPrompt || "")}</textarea>
        </div>

        ${statusHtml}

        <div class="row" style="justify-content:flex-end;">
          <button id="zaTestBtn" type="button" class="btn">${escapeHtml(t("btnTestConn"))}</button>
          <button id="zaSaveBtn" type="button" class="btn primary">${escapeHtml(t("btnSaveConfig"))}</button>
        </div>
        `
      );

      const collectProfileFromForm = () => {
        prof.name = (view.querySelector("#zaProfName")?.value || "").trim() || "Custom";
        prof.protocol = view.querySelector("#zaProfProto")?.value || "openai";
        prof.baseUrl = (view.querySelector("#zaProfBase")?.value || "").trim();
        prof.apiKey = (view.querySelector("#zaProfKey")?.value || "").trim();
        prof.model = (view.querySelector("#zaProfModel")?.value || "").trim();
        let tempNum = Number(view.querySelector("#zaProfTemp")?.value);
        prof.temperature = Number.isFinite(tempNum) ? Math.max(0, Math.min(2, tempNum)) : 0.3;
        this._config.systemPrompt = view.querySelector("#zaSysPrompt")?.value || "";
      };

      view.querySelector("#zaBackChat")?.addEventListener("click", () => {
        this._mode = "chat";
        this._renderFull();
      });

      view.querySelector("#zaEditProfileSel")?.addEventListener("change", (ev) => {
        this._editingProfileId = ev.target.value;
        this._testStatus = null;
        this._fetchedModels = [];
        this._modelFilter = "";
        this._renderSettingsView();
      });

      view.querySelector("#zaAddProfile")?.addEventListener("click", () => {
        let id = "p-" + Date.now();
        this._config.profiles.push({
          id,
          name: "Custom Model",
          protocol: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          model: "gpt-4o-mini",
          temperature: 0.3
        });
        this._editingProfileId = id;
        this._config.activeProfileId = id;
        ZoteroAgentConfig.save(this._config);
        this._renderSettingsView();
      });

      view.querySelector("#zaDelProfile")?.addEventListener("click", () => {
        if (this._config.profiles.length <= 1) {
          this._testStatus = { ok: false, text: t("confirmDeleteLast") };
          this._renderSettingsView();
          return;
        }
        this._config.profiles = this._config.profiles.filter((p) => p.id !== prof.id);
        this._editingProfileId = this._config.profiles[0].id;
        this._config.activeProfileId = this._config.profiles[0].id;
        ZoteroAgentConfig.save(this._config);
        this._renderSettingsView();
      });

      for (let chip of view.querySelectorAll("[data-preset]")) {
        chip.addEventListener("click", () => {
          let pr = ZoteroAgentConfig.PRESETS.find((x) => x.key === chip.dataset.preset);
          if (!pr) return;
          view.querySelector("#zaProfName").value = pr.name;
          view.querySelector("#zaProfProto").value = pr.protocol;
          view.querySelector("#zaProfBase").value = pr.baseUrl;
          view.querySelector("#zaProfModel").value = pr.model;
          this._fetchedModels = [];
          this._modelFilter = "";
        });
      }

      view.querySelector("#zaFetchModels")?.addEventListener("click", async () => {
        collectProfileFromForm();
        this._config.activeProfileId = prof.id;
        ZoteroAgentConfig.save(this._config);
        this._fetchingModels = true;
        this._testStatus = null;
        this._renderSettingsView();
        try {
          let list = await ZoteroAgentLLM.listModels(prof);
          this._fetchedModels = list;
          this._modelFilter = "";
          if (list.length === 0) {
            this._testStatus = { ok: false, text: t("modelsEmpty") };
          }
        } catch (e) {
          this._fetchedModels = [];
          this._testStatus = { ok: false, text: t("fetchModelsFailed", { err: e && e.message ? e.message : String(e) }) };
        } finally {
          this._fetchingModels = false;
          this._renderSettingsView();
        }
      });

      view.querySelector("#zaModelFilter")?.addEventListener("input", (ev) => {
        this._modelFilter = ev.target.value || "";
        let chipsWrap = view.querySelector("#zaModelChips");
        if (!chipsWrap) return;
        let q = this._modelFilter.toLowerCase();
        let currentVal = (view.querySelector("#zaProfModel")?.value || "").trim();
        let subset = q ? this._fetchedModels.filter((m) => m.toLowerCase().includes(q)) : this._fetchedModels;
        setHtml(
          chipsWrap,
          subset
            .slice(0, 80)
            .map(
              (m) =>
                `<button type="button" class="model-chip ${m === currentVal ? "is-active" : ""}" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
            )
            .join("")
        );
        for (let b of chipsWrap.querySelectorAll("[data-pick-model]")) {
          b.addEventListener("click", () => {
            let picked = b.dataset.pickModel;
            let mInput = view.querySelector("#zaProfModel");
            if (mInput) mInput.value = picked;
            prof.model = picked;
            for (let other of chipsWrap.querySelectorAll("[data-pick-model]")) {
              other.classList.toggle("is-active", other === b);
            }
          });
        }
      });

      for (let b of view.querySelectorAll("[data-pick-model]")) {
        b.addEventListener("click", () => {
          let picked = b.dataset.pickModel;
          let mInput = view.querySelector("#zaProfModel");
          if (mInput) mInput.value = picked;
          prof.model = picked;
          for (let other of view.querySelectorAll("[data-pick-model]")) {
            other.classList.toggle("is-active", other === b);
          }
        });
      }

      view.querySelector("#zaSaveBtn")?.addEventListener("click", () => {
        collectProfileFromForm();
        this._config.activeProfileId = prof.id;
        ZoteroAgentConfig.save(this._config);
        this._testStatus = { ok: true, text: t("savedToast") };
        this._renderFull();
      });

      view.querySelector("#zaTestBtn")?.addEventListener("click", async () => {
        collectProfileFromForm();
        this._config.activeProfileId = prof.id;
        ZoteroAgentConfig.save(this._config);
        if (!ZoteroAgentConfig.isProfileReady(prof)) {
          this._testStatus = { ok: false, text: t("errorNoKey") };
          this._renderSettingsView();
          return;
        }
        this._testStatus = { ok: true, text: t("testingConn") };
        this._renderSettingsView();
        try {
          let reply = await ZoteroAgentLLM.testConnection(prof);
          this._testStatus = { ok: true, text: t("testSuccess", { reply }) };
        } catch (e) {
          this._testStatus = { ok: false, text: t("testFailed", { err: e && e.message ? e.message : String(e) }) };
        }
        this._renderSettingsView();
      });
    }

    destroy() {
      this._stopStreaming();
    }
  }

  return { PanelController };
})();
