/* global Zotero, Components, ZoteroAgentI18n, ZoteroAgentConfig, ZoteroAgentHistory, ZoteroAgentAgy, ZoteroAgentLLM, ZoteroAgentContext, ZoteroAgentTools, ZoteroAgentMarkdown */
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

  function estimateTextTokens(str) {
    let s = String(str || "");
    if (!s) return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) > 0x2e80) cjk++;
    }
    let other = s.length - cjk;
    return Math.ceil(cjk / 1.7 + other / 3.8);
  }

  function formatTokenCount(n) {
    let v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(v >= 10000000 ? 0 : 1) + "M";
    if (v >= 1000) return (v / 1000).toFixed(v >= 100000 ? 0 : 1) + "k";
    return String(Math.round(v));
  }

  function formatUsageBadge(usage) {
    if (!usage || !usage.hasUsage) return "";
    let prefix = usage.estimated ? "~" : "";
    let inp = formatTokenCount(usage.inputTokens);
    let out = formatTokenCount(usage.outputTokens);
    let tot = formatTokenCount(usage.totalTokens || (usage.inputTokens + usage.outputTokens));
    return `${prefix}↑${inp} ↓${out} · ${tot} tok`;
  }

  function formatUsageTooltip(usage) {
    if (!usage || !usage.hasUsage) return "";
    let parts = [
      `Input: ${usage.inputTokens || 0}`,
      `Output: ${usage.outputTokens || 0}`
    ];
    if (usage.reasoningTokens > 0) parts.push(`Thinking: ${usage.reasoningTokens}`);
    if (usage.cachedTokens > 0) parts.push(`Cached: ${usage.cachedTokens}`);
    parts.push(`Total: ${usage.totalTokens || (usage.inputTokens + usage.outputTokens)}`);
    return parts.join(" | ");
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
      this._isCompacting = false;
      this._abortCtrl = null;
      this._testStatus = null; // { ok, text }
      this._fetchedModels = [];
      this._modelFilter = "";
      this._fetchingModels = false;
      this._agyStatus = null; // null | { checked, installed, loggedIn, binaryPath, detail }
      this._agyBusy = false;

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
          this._updateFooterHint();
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

    _getActiveContextSlice() {
      let lastBreak = -1;
      for (let i = this._messages.length - 1; i >= 0; i--) {
        if (this._messages[i] && this._messages[i].isContextBreak) {
          lastBreak = i;
          break;
        }
      }
      return lastBreak >= 0 ? this._messages.slice(lastBreak + 1) : this._messages;
    }

    _getSessionTotalTokens() {
      let sum = 0;
      for (let m of this._messages) {
        if (m && m.usage && m.usage.hasUsage) {
          sum += Number(m.usage.totalTokens) || (Number(m.usage.inputTokens) || 0) + (Number(m.usage.outputTokens) || 0);
        }
      }
      return sum;
    }

    _estimateCurrentContextTokens() {
      let activeSlice = this._getActiveContextSlice();
      // Prefer exact lastContextTokens from the latest completed assistant turn within the active context slice
      for (let i = activeSlice.length - 1; i >= 0; i--) {
        let m = activeSlice[i];
        if (m && m.role === "assistant" && m.usage && m.usage.hasUsage && m.usage.lastContextTokens > 0) {
          let extra = 0;
          for (let j = i + 1; j < activeSlice.length; j++) {
            extra += estimateTextTokens(activeSlice[j].content);
          }
          return { tokens: m.usage.lastContextTokens + extra, exact: extra === 0 };
        }
      }
      // Fallback estimate from visible context + active messages
      let est = 350;
      if (this._activeCtx) {
        if (this._activeCtx.pageText) est += estimateTextTokens(this._activeCtx.pageText.slice(0, 7500));
        if (this._activeCtx.abstractNote) est += estimateTextTokens(this._activeCtx.abstractNote.slice(0, 1500));
        if (this._activeCtx.globalMemory) est += estimateTextTokens(this._activeCtx.globalMemory.slice(0, 3000));
        if (this._activeCtx.paperMemory) est += estimateTextTokens(this._activeCtx.paperMemory.slice(0, 3000));
        if (Array.isArray(this._activeCtx.annotations)) {
          est += Math.min(2500, this._activeCtx.annotations.length * 45);
        }
      }
      for (let m of activeSlice) {
        if (!m.isError) est += estimateTextTokens(m.content);
      }
      return { tokens: est, exact: false };
    }

    _updateFooterHint() {
      let wrap = this._shadow.getElementById("zaCtxStatusBar");
      let hintEl = this._shadow.getElementById("zaModelHint");
      let t = ZoteroAgentI18n.t;
      let activeProfile = ZoteroAgentConfig.getActiveProfile(this._config);
      let maxCtx = ZoteroAgentConfig.inferContextWindow(activeProfile);
      let { tokens, exact } = this._estimateCurrentContextTokens();
      let ratio = maxCtx > 0 ? Math.min(1, tokens / maxCtx) : 0;
      let pct = (ratio * 100).toFixed(1);
      let sessionTokens = this._getSessionTotalTokens();

      if (hintEl) {
        let modelLabel = (activeProfile && (activeProfile.model || activeProfile.name)) || "";
        hintEl.textContent = modelLabel + (sessionTokens > 0 ? ` · 累计 ${formatTokenCount(sessionTokens)} tok` : "");
      }

      if (!wrap) return;
      let levelClass = ratio >= 0.85 ? "is-danger" : ratio >= 0.65 ? "is-warn" : "";
      let prefix = exact ? "" : "~";
      let meterText = `${prefix}${formatTokenCount(tokens)} / ${formatTokenCount(maxCtx)} (${pct}%)`;
      let meterTip = [
        `${activeProfile ? (activeProfile.model || activeProfile.name) : ""}`,
        `${t("ctxUsageLabel")}: ${prefix}${tokens.toLocaleString()} / ${maxCtx.toLocaleString()} (${pct}%)`,
        sessionTokens > 0 ? `Session Total: ${sessionTokens.toLocaleString()} tok` : ""
      ]
        .filter(Boolean)
        .join("\n");

      let activeValid = this._getActiveContextSlice().filter((m) => !m.isError);
      let canCompact = activeValid.length >= 4 && !this._isStreaming;
      let canClearCtx = activeValid.length > 0 && !this._isStreaming && !this._isCompacting;
      let canClearChat = this._messages.length > 0 && !this._isStreaming && !this._isCompacting;
      let compactHtml =
        canCompact || this._isCompacting
          ? `<button id="zaCompactBtn" type="button" class="compact-btn" title="${escapeHtml(t("btnCompactTip"))}" ${this._isCompacting ? "disabled" : ""}>
              ${escapeHtml(this._isCompacting ? t("compactingLabel") : t("btnCompact"))}
            </button>`
          : "";
      let clearCtxHtml = canClearCtx
        ? `<button id="zaClearCtxBtn" type="button" class="compact-btn" title="${escapeHtml(t("btnClearCtxTip"))}">
            ${escapeHtml(t("btnClearCtx"))}
          </button>`
        : "";
      let clearChatHtml = canClearChat
        ? `<button id="zaClearChatBtn" type="button" class="compact-btn is-danger" title="${escapeHtml(t("btnClearChatTip"))}">
            ${escapeHtml(t("btnClearChat"))}
          </button>`
        : "";

      setHtml(
        wrap,
        `
        <span class="ctx-meter ${levelClass}" title="${escapeHtml(meterTip)}">
          <span class="ctx-meter-bar"><span class="ctx-meter-fill" style="width:${Math.min(100, Math.max(3, ratio * 100)).toFixed(1)}%"></span></span>
          <span>${escapeHtml(meterText)}</span>
        </span>
        <div class="ctx-status-actions">
          ${compactHtml}
          ${clearCtxHtml}
          ${clearChatHtml}
        </div>
        `
      );

      wrap.querySelector("#zaCompactBtn")?.addEventListener("click", () => {
        this._compactConversation();
      });

      wrap.querySelector("#zaClearCtxBtn")?.addEventListener("click", () => {
        this._clearContextBoundary();
      });

      wrap.querySelector("#zaClearChatBtn")?.addEventListener("click", () => {
        this._clearCurrentChat();
      });
    }

    _clearCurrentChat() {
      if (this._isStreaming || this._isCompacting) return;
      if (this._activeSessionId) {
        this._sessions = this._sessions.filter((s) => s.id !== this._activeSessionId);
        this._activeSessionId = null;
      }
      this._messages = [];
      this._quotedText = "";
      ZoteroAgentHistory.saveAll({ activeId: null, sessions: this._sessions }).catch(() => {});
      this._renderMessages();
      this._renderQuoteBox();
      this._updateFooterHint();
    }

    _clearContextBoundary() {
      if (this._isStreaming || this._isCompacting) return;
      let activeValid = this._getActiveContextSlice().filter((m) => !m.isError);
      if (activeValid.length === 0) return;
      this._messages.push({ role: "assistant", content: "", isContextBreak: true, isError: false });
      this._persistCurrentSession();
      this._renderMessages();
      this._updateFooterHint();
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

    focusInput() {
      if (this._mode !== "chat") {
        this._mode = "chat";
        this._renderFull();
      }
      this.refreshContext();
      let input = this._shadow.getElementById("zaInput");
      if (input) input.focus();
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

      let sessionTokens = this._getSessionTotalTokens();
      let footerHint =
        (activeProfile ? activeProfile.model : "") +
        (sessionTokens > 0 ? ` · ${formatTokenCount(sessionTokens)} tok` : "");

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
            <div id="zaCtxStatusBar" class="ctx-status-bar"></div>
            <div class="composer-box">
              <textarea id="zaInput" class="composer-input" rows="2" placeholder="${escapeHtml(t("inputPlaceholder"))}"></textarea>
              <div class="composer-footer">
                <span id="zaModelHint" class="composer-hint"></span>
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
        this._updateFooterHint();
      } else if (this._mode === "history") {
        this._renderHistoryView();
      } else {
        this._renderSettingsView();
      }
    }

    async _refreshAgyStatus() {
      if (typeof ZoteroAgentAgy === "undefined") return;
      this._agyBusy = true;
      if (this._mode === "settings") this._renderSettingsView();
      try {
        let st = await ZoteroAgentAgy.getStatus();
        this._agyStatus = { checked: true, ...st };
      } catch (e) {
        this._agyStatus = {
          checked: true,
          installed: false,
          loggedIn: false,
          binaryPath: "",
          detail: e && e.message ? e.message : String(e)
        };
      } finally {
        this._agyBusy = false;
        if (this._mode === "settings") this._renderSettingsView();
        else if (this._mode === "chat" && this._messages.length === 0) this._renderMessages();
      }
    }

    async _triggerAgyLogin() {
      if (this._agyBusy || typeof ZoteroAgentAgy === "undefined") return;
      let t = ZoteroAgentI18n.t;
      this._agyBusy = true;
      this._testStatus = { ok: true, text: t("agyLoggingInNote") };
      if (this._mode === "settings") this._renderSettingsView();
      try {
        let res = await ZoteroAgentAgy.launchLogin();
        let st = await ZoteroAgentAgy.getStatus();
        this._agyStatus = { checked: true, ...st };
        if (res.ok || st.loggedIn) {
          this._testStatus = { ok: true, text: t("agyLoginSuccess") };
        } else {
          this._testStatus = { ok: false, text: t("agyLoginFailed") + (res.detail || "") };
        }
      } catch (e) {
        this._testStatus = { ok: false, text: t("agyLoginFailed") + (e && e.message ? e.message : String(e)) };
      } finally {
        this._agyBusy = false;
        if (this._mode === "settings") this._renderSettingsView();
        else this._renderMessages();
      }
    }

    _bindHeaderEvents() {
      this._shadow.getElementById("zaQuickProfile")?.addEventListener("change", (ev) => {
        this._config.activeProfileId = ev.target.value;
        this._editingProfileId = ev.target.value;
        ZoteroAgentConfig.save(this._config);
        this._renderFull();
        let active = ZoteroAgentConfig.getActiveProfile(this._config);
        if (active && active.protocol === "agy" && !this._agyStatus) {
          this._refreshAgyStatus();
        }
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
        if (this._mode === "settings") {
          let active = ZoteroAgentConfig.getActiveProfile(this._config);
          if (active && active.protocol === "agy") {
            this._refreshAgyStatus();
          }
        }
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
      let openTabs = (ctx && ctx.openTabs) || [];
      let tags = [];

      if (ctx && ctx.hasReader && ctx.pageNumber) {
        let pText = ctx.pagesCount ? `P.${ctx.pageNumber}/${ctx.pagesCount}` : `P.${ctx.pageNumber}`;
        let chars = ctx.pageText ? ctx.pageText.length : 0;
        tags.push(`<span class="ctx-tag" title="${escapeHtml(chars > 0 ? chars + " chars" : "")}">${escapeHtml(pText)}</span>`);
      }
      if (hasDoc) {
        let annCount = ctx && ctx.annotations ? ctx.annotations.length : 0;
        tags.push(`<span class="ctx-tag">${escapeHtml(t("ctxAnnotations", { count: annCount }))}</span>`);
      }
      if (openTabs.length > 0) {
        let openTip = openTabs
          .map((tb, idx) => `${idx + 1}. ${tb.isActive ? "★ " : ""}${tb.title}${tb.pageNumber ? " (P." + tb.pageNumber + ")" : ""}`)
          .join("\n");
        tags.push(`<span class="ctx-tag" title="${escapeHtml(openTip)}">${escapeHtml(t("ctxOpenTabs", { count: openTabs.length }))}</span>`);
      }

      setHtml(
        bar,
        `
        <div class="ctx-doc-row">
          <span class="ctx-doc-title ${hasDoc ? "" : "is-empty"}" title="${escapeHtml(hasDoc ? ctx.title : "")}">
            ${escapeHtml(hasDoc ? ctx.title : t("noActiveDoc"))}
          </span>
          <button id="zaRefreshCtx" type="button" class="icon-btn" title="${escapeHtml(t("ctxRefreshTip"))}">↻</button>
        </div>
        ${tags.length > 0 ? `<div class="ctx-meta-line">${tags.join("")}</div>` : ""}
        `
      );

      bar.querySelector("#zaRefreshCtx")?.addEventListener("click", () => {
        this.refreshContext();
      });
      this._updateFooterHint();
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
        let banner = "";
        if (activeProfile && activeProfile.protocol === "agy") {
          if (this._agyStatus && !this._agyStatus.installed) {
            banner = `<div class="config-banner">
              <span>${escapeHtml(t("agyNotInstalled"))}</span>
              <button id="zaBannerAgyInstall" type="button" class="btn primary">${escapeHtml(t("agyBtnInstall"))}</button>
            </div>`;
          } else if (this._agyStatus && !this._agyStatus.loggedIn) {
            banner = `<div class="config-banner">
              <span>${escapeHtml(t("agyInstalledNoLogin"))}</span>
              <button id="zaBannerAgyLogin" type="button" class="btn primary" ${this._agyBusy ? "disabled" : ""}>${escapeHtml(t("agyBtnLogin"))}</button>
            </div>`;
          }
        } else if (!ready) {
          banner = `<div class="config-banner">
              <span>${escapeHtml(t("needConfigBanner"))}</span>
              <button id="zaBannerCfg" type="button" class="btn primary">${escapeHtml(t("openSettingsNow"))}</button>
            </div>`;
        }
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

        listEl.querySelector("#zaBannerAgyInstall")?.addEventListener("click", async () => {
          this._mode = "settings";
          this._renderFull();
          try {
            await ZoteroAgentAgy.launchInstall();
            this._testStatus = { ok: true, text: t("agyInstallingNote") };
            this._renderSettingsView();
          } catch (e) {
            this._testStatus = { ok: false, text: e && e.message ? e.message : String(e) };
            this._renderSettingsView();
          }
        });

        listEl.querySelector("#zaBannerAgyLogin")?.addEventListener("click", () => {
          this._triggerAgyLogin();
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
          if (m.isContextBreak) {
            return `<div class="ctx-break-divider"><span>${escapeHtml(t("ctxBreakDivider"))}</span></div>`;
          }
          if (m.role === "user") {
            return `<div class="msg role-user"><div class="msg-bubble">${escapeHtml(m.content)}</div></div>`;
          }
          if (m.isSummary) {
            return `
              <div class="msg role-assistant is-summary">
                <div class="msg-bubble">
                  <details class="msg-summary-details">
                    <summary>📦 ${escapeHtml(t("summaryCardTitle", { count: m.compactedCount || "?" }))}</summary>
                    <div class="md-body">${ZoteroAgentMarkdown.render(m.content)}</div>
                  </details>
                </div>
              </div>`;
          }
          let isLastStreaming = this._isStreaming && idx === msgs.length - 1;
          let steps = Array.isArray(m.toolSteps) ? m.toolSteps : [];
          let toolsHtml = steps.length > 0
            ? `<details class="msg-tools" ${isLastStreaming && !m.content ? "open" : ""}>
                <summary>⚡ ${escapeHtml(t("toolStepsLabel", { count: steps.length }))}</summary>
                <div class="msg-tool-list">
                  ${steps
                    .map(
                      (st) =>
                        `<div class="msg-tool-step ${st.status === "done" ? "is-done" : "is-running"}">
                          <span class="tool-icon">${st.status === "done" ? "✓" : "⏳"}</span>
                          <span>${escapeHtml(st.label)}</span>
                        </div>`
                    )
                    .join("")}
                </div>
              </details>`
            : "";
          let reasoningHtml = m.reasoning
            ? `<details class="msg-reasoning" ${isLastStreaming && !m.content ? "open" : ""}>
                <summary>${escapeHtml(t("thinkingLabel"))}</summary>
                <div class="msg-reasoning-body">${escapeHtml(m.reasoning)}</div>
              </details>`
            : "";
          let bodyHtml = m.content ? ZoteroAgentMarkdown.render(m.content) : "";
          let cursor = isLastStreaming ? `<span class="stream-cursor"></span>` : "";
          let usageBadge = formatUsageBadge(m.usage);
          let usageTip = formatUsageTooltip(m.usage);
          let actionsHtml = !isLastStreaming
            ? `<div class="msg-actions">
                <div class="msg-actions-left">
                  <button type="button" class="msg-act-btn" data-copy-idx="${idx}">${escapeHtml(t("btnCopy"))}</button>
                  ${idx === msgs.length - 1 ? `<button type="button" class="msg-act-btn" data-retry-idx="${idx}">${escapeHtml(t("btnRetry"))}</button>` : ""}
                </div>
                ${usageBadge ? `<span class="msg-usage" title="${escapeHtml(usageTip)}">${escapeHtml(usageBadge)}</span>` : ""}
              </div>`
            : "";
          return `
            <div class="msg role-assistant ${m.isError ? "is-error" : ""}">
              <div class="msg-bubble">
                ${toolsHtml}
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

    async _compactConversation() {
      if (this._isStreaming || this._isCompacting) return;
      let lastBreak = -1;
      for (let i = this._messages.length - 1; i >= 0; i--) {
        if (this._messages[i] && this._messages[i].isContextBreak) {
          lastBreak = i;
          break;
        }
      }
      let beforeBreak = lastBreak >= 0 ? this._messages.slice(0, lastBreak + 1) : [];
      let activeMsgs = lastBreak >= 0 ? this._messages.slice(lastBreak + 1) : this._messages;
      let validMsgs = activeMsgs.filter((m) => !m.isError);
      if (validMsgs.length < 4) return;

      let t = ZoteroAgentI18n.t;
      let profile = ZoteroAgentConfig.getActiveProfile(this._config);
      if (!ZoteroAgentConfig.isProfileReady(profile)) {
        this._messages.push({ role: "assistant", content: t("errorNoKey"), isError: true });
        this._renderMessages();
        return;
      }

      let keepCount = Math.min(2, validMsgs.length - 2);
      let toCompact = validMsgs.slice(0, validMsgs.length - keepCount);
      let tail = validMsgs.slice(validMsgs.length - keepCount);

      let prevCompacted = toCompact.reduce((acc, m) => acc + (m.isSummary ? (m.compactedCount || 1) : 1), 0);
      let transcript = toCompact
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${String(m.content || "").slice(0, 3000)}`)
        .join("\n\n");

      this._isCompacting = true;
      this._updateFooterHint();

      let summaryText = "";
      try {
        await ZoteroAgentLLM.streamChat({
          profile,
          systemPrompt:
            "You are a precise conversation compactor. Summarize the earlier conversation into compact, structured bullet points in the user's language. Preserve: (1) user's goals & constraints, (2) key paper facts, technical conclusions, and exact page numbers cited, (3) unresolved questions. Be concise and factual.",
          messages: [{ role: "user", content: "Please compact this earlier conversation:\n\n" + transcript.slice(0, 24000) }],
          onDelta: (c) => {
            summaryText += c;
          }
        });

        let cleanSummary = summaryText.trim();
        if (cleanSummary) {
          let cleanTail = tail.map((m) => ({
            ...m,
            usage: m.usage ? { ...m.usage, lastContextTokens: 0 } : null
          }));
          this._messages = [
            ...beforeBreak,
            {
              role: "assistant",
              content: cleanSummary,
              isSummary: true,
              compactedCount: prevCompacted,
              isError: false
            },
            ...cleanTail
          ];
          this._persistCurrentSession();
        }
      } catch (e) {
        this._messages.push({
          role: "assistant",
          content: t("compactFailed") + (e && e.message ? e.message : String(e)),
          isError: true
        });
      } finally {
        this._isCompacting = false;
        this._renderMessages();
        this._updateFooterHint();
      }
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

      // Refresh active context right before sending so the latest scrolled page & open tabs are always up to date
      try {
        this._activeCtx = await ZoteroAgentContext.getActiveContext(this._win);
        this._renderContextBar();
      } catch (_e) {}

      let baseSys = (this._config.systemPrompt && this._config.systemPrompt.trim()) || ZoteroAgentConfig.DEFAULT_SYSTEM_PROMPT;
      let sysPrompt = ZoteroAgentContext.buildSystemPromptWithContext(baseSys, this._activeCtx, {
        includePageContext: true,
        includeFullPdf: false,
        includeAnnotations: true,
        includeMetadata: true,
        includeOpenTabs: true
      });

      let activeSlice = this._getActiveContextSlice();
      let summaryBlocks = activeSlice.filter((m) => !m.isError && m.isSummary && m.content).map((m) => m.content);
      if (summaryBlocks.length > 0) {
        sysPrompt += "\n\n=== Earlier Conversation Summary ===\n" + summaryBlocks.join("\n\n");
      }

      let historyForApi = activeSlice
        .filter((m) => !m.isError && !m.isSummary && !m.isContextBreak)
        .slice(-16)
        .map((m) => ({ role: m.role, content: m.content }));
      while (historyForApi.length > 0 && historyForApi[0].role !== "user") {
        historyForApi.shift();
      }

      let assistantMsg = { role: "assistant", content: "", reasoning: "", toolSteps: [], usage: null, isError: false };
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
          tools: ZoteroAgentTools.TOOL_DEFINITIONS,
          executeTool: (name, args) => ZoteroAgentTools.executeTool(this._win, name, args),
          signal: this._abortCtrl.signal,
          onUsage: (u) => {
            assistantMsg.usage = u;
            this._updateFooterHint();
          },
          onToolStart: (call) => {
            assistantMsg.toolSteps.push({
              id: call.id,
              name: call.name,
              label: ZoteroAgentTools.summarizeToolCall(call.name, call.args, null) + "…",
              status: "running"
            });
            this._renderMessages(true);
          },
          onToolDone: (call, result) => {
            let step = assistantMsg.toolSteps.find((s) => s.id === call.id);
            let label = ZoteroAgentTools.summarizeToolCall(call.name, call.args, result);
            if (step) {
              step.label = label;
              step.status = "done";
            } else {
              assistantMsg.toolSteps.push({ id: call.id, name: call.name, label, status: "done" });
            }
            this._renderMessages(true);
          },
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
        this._updateFooterHint();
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

      let isAgy = prof.protocol === "agy";
      let agyCardHtml = "";
      if (isAgy) {
        let st = this._agyStatus;
        let dotCls = !st ? "warn" : st.loggedIn ? "ok" : st.installed ? "warn" : "err";
        let stText = !st
          ? t("agyStatusChecking")
          : st.loggedIn
          ? t("agyReady")
          : st.installed
          ? t("agyInstalledNoLogin")
          : t("agyNotInstalled");
        let detailLine = st && st.detail ? `<div class="agy-detail">${escapeHtml(st.detail.slice(0, 180))}</div>` : "";
        let actionBtns = [];
        if (st && !st.installed) {
          actionBtns.push(`<button id="zaAgyInstall" type="button" class="btn primary" ${this._agyBusy ? "disabled" : ""}>${escapeHtml(t("agyBtnInstall"))}</button>`);
        } else if (st && !st.loggedIn) {
          actionBtns.push(`<button id="zaAgyLogin" type="button" class="btn primary" ${this._agyBusy ? "disabled" : ""}>${escapeHtml(t("agyBtnLogin"))}</button>`);
        } else if (st && st.loggedIn) {
          actionBtns.push(`<button id="zaAgyLogin" type="button" class="btn" ${this._agyBusy ? "disabled" : ""}>${escapeHtml(t("agyBtnRelogin"))}</button>`);
        }
        actionBtns.push(`<button id="zaAgyRecheck" type="button" class="btn" ${this._agyBusy ? "disabled" : ""}>${escapeHtml(t("agyBtnRecheck"))}</button>`);
        agyCardHtml = `
          <div class="agy-card">
            <div class="agy-status-row">
              <span><span class="agy-dot ${dotCls}"></span>${escapeHtml(stText)}</span>
            </div>
            ${detailLine}
            <div class="row">${actionBtns.join("")}</div>
          </div>`;
      }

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
            <option value="agy" ${prof.protocol === "agy" ? "selected" : ""}>${escapeHtml(t("protocolAgy"))}</option>
            <option value="openai" ${prof.protocol === "openai" ? "selected" : ""}>${escapeHtml(t("protocolOpenAI"))}</option>
            <option value="gemini" ${prof.protocol === "gemini" ? "selected" : ""}>${escapeHtml(t("protocolGemini"))}</option>
            <option value="anthropic" ${prof.protocol === "anthropic" ? "selected" : ""}>${escapeHtml(t("protocolAnthropic"))}</option>
          </select>
        </div>

        ${agyCardHtml}

        <div class="field ${isAgy ? "hidden" : ""}">
          <label>${escapeHtml(t("fieldBaseUrl"))}</label>
          <input id="zaProfBase" type="text" class="ctrl-input" value="${escapeHtml(prof.baseUrl)}" placeholder="https://api.openai.com/v1" />
        </div>

        <div class="field ${isAgy ? "hidden" : ""}">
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
            <input id="zaProfModel" type="text" class="ctrl-input" style="flex:2;" value="${escapeHtml(prof.model)}" placeholder="${isAgy ? escapeHtml(t("agyModelPlaceholder")) : ""}" />
            <input id="zaProfTemp" type="number" step="0.1" min="0" max="2" class="ctrl-input ${isAgy ? "hidden" : ""}" style="width:72px;" value="${escapeHtml(prof.temperature ?? 0.3)}" title="${escapeHtml(t("fieldTemp"))}" />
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
        let nextProf = this._config.profiles.find((p) => p.id === this._editingProfileId);
        if (nextProf && nextProf.protocol === "agy") {
          this._refreshAgyStatus();
        }
      });

      view.querySelector("#zaProfProto")?.addEventListener("change", () => {
        collectProfileFromForm();
        this._renderSettingsView();
        if (prof.protocol === "agy") {
          this._refreshAgyStatus();
        }
      });

      view.querySelector("#zaAgyRecheck")?.addEventListener("click", () => {
        this._refreshAgyStatus();
      });

      view.querySelector("#zaAgyInstall")?.addEventListener("click", async () => {
        try {
          await ZoteroAgentAgy.launchInstall();
          this._testStatus = { ok: true, text: t("agyInstallingNote") };
          this._renderSettingsView();
        } catch (e) {
          this._testStatus = { ok: false, text: e && e.message ? e.message : String(e) };
          this._renderSettingsView();
        }
      });

      view.querySelector("#zaAgyLogin")?.addEventListener("click", () => {
        this._triggerAgyLogin();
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
          prof.name = pr.name;
          prof.protocol = pr.protocol;
          prof.baseUrl = pr.baseUrl;
          prof.model = pr.model;
          this._fetchedModels = [];
          this._modelFilter = "";
          this._renderSettingsView();
          if (pr.protocol === "agy") {
            this._refreshAgyStatus();
          }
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
