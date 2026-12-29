/* global StorageMeterI18n, StorageMeterCalculator */
"use strict";

var StorageMeterPanel = (function () {
  const HTML_NS = "http://www.w3.org/1999/xhtml";

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (s) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[s]));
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

  function formatTime(date) {
    if (!date) return "";
    let hh = String(date.getHours()).padStart(2, "0");
    let mm = String(date.getMinutes()).padStart(2, "0");
    let ss = String(date.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  let settingsDrawerOpen = false;

  function renderIntoShadow(shadow, cssText, data, actions) {
    let t = StorageMeterI18n.t;
    let fmt = StorageMeterCalculator.formatBytes;
    let doc = shadow.ownerDocument;

    let styleEl = shadow.querySelector("style[data-sm-style]");
    if (!styleEl) {
      styleEl = doc.createElementNS(HTML_NS, "style");
      styleEl.setAttribute("data-sm-style", "1");
      styleEl.textContent = cssText;
      shadow.appendChild(styleEl);
    }

    let root = shadow.querySelector(".panel-root");
    if (!root) {
      root = doc.createElementNS(HTML_NS, "div");
      root.className = "panel-root";
      shadow.appendChild(root);
    }

    if (!data) {
      setHtml(
        root,
        `<div class="header"><span class="header-title">${escapeHtml(t("panelTitle"))}</span></div>` +
          `<div class="body"><div class="info-box">${escapeHtml(t("pillLoading"))}</div></div>`
      );
      return;
    }

    let { settings, planAutoDetected, effectiveUsedMB, quotaMB, remainingMB, ratio, breakdown, topFiles } = data;
    let fmtMB = StorageMeterCalculator.formatMB;
    let fmtCompact = StorageMeterCalculator.formatCompactMB;
    let isUnlimited = settings.plan === "unlimited" || quotaMB <= 0;
    let isOver = !isUnlimited && remainingMB < 0;
    let pctText = isUnlimited ? "0.0" : (ratio * 100).toFixed(1);

    let statusClass = "is-ok";
    if (isOver || ratio >= 0.95) statusClass = "is-danger";
    else if (ratio >= 0.8) statusClass = "is-warn";

    let headline = isUnlimited
      ? `${t("usedLabel")} ${fmtCompact(effectiveUsedMB)}`
      : isOver
      ? `${t("overLabel")} ${fmtCompact(Math.abs(remainingMB))}`
      : `${t("remainingLabel")} ${fmtCompact(remainingMB)}`;

    let subline = isUnlimited
      ? `${fmtMB(effectiveUsedMB)} · ${t("unlimitedLabel")}`
      : `${fmtMB(effectiveUsedMB)} / ${fmtMB(quotaMB)} (${pctText}%)`;

    // Stacked bar percentages relative to quota (in MB)
    const MB = 1024 * 1024;
    let denomMB = isUnlimited ? Math.max(0.01, data.localTotalMB) : Math.max(0.01, quotaMB);
    let pdfPct = Math.min(100, ((breakdown.pdfBytes / MB) / denomMB) * 100);
    let snapPct = Math.min(100 - pdfPct, ((breakdown.snapshotBytes / MB) / denomMB) * 100);
    let imgPct = Math.min(100 - pdfPct - snapPct, ((breakdown.imageOtherBytes / MB) / denomMB) * 100);
    let trashPct = Math.min(100 - pdfPct - snapPct - imgPct, ((breakdown.trashBytes / MB) / denomMB) * 100);

    let alertsHtml = "";
    if (data.syncMode === "webdav") {
      alertsHtml += `<div class="info-box">${escapeHtml(t("webdavNotice"))}</div>`;
    }
    if (breakdown.trashBytes > 1024 * 1024) {
      alertsHtml += `<div class="alert-box">${escapeHtml(t("trashWarning", { size: fmt(breakdown.trashBytes) }))}</div>`;
    }
    if (data.cloudOnlyCount > 0) {
      alertsHtml += `<div class="info-box">${escapeHtml(t("cloudOnlyNotice", { count: data.cloudOnlyCount }))}</div>`;
    }

    let topHtml = topFiles.length
      ? topFiles
          .map(
            (f) => `
          <div class="top-item" data-locate-id="${f.locateId}" title="${escapeHtml(t("locateTip"))}">
            <span class="top-title">${escapeHtml(f.title)}</span>
            ${f.deleted ? `<span class="trash-pill">${escapeHtml(t("inTrashTag"))}</span>` : ""}
            <span class="top-size">${escapeHtml(fmt(f.bytes))}</span>
          </div>`
          )
          .join("")
      : `<div class="summary-sub">${escapeHtml(t("topFilesEmpty"))}</div>`;

    setHtml(
      root,
      `
      <div class="header">
        <span class="header-title">☁ ${escapeHtml(t("panelTitle"))}</span>
        <div class="header-actions">
          <button id="smRefresh" type="button" class="btn">${escapeHtml(t("btnRefresh"))}</button>
          <button id="smOpenWeb" type="button" class="btn primary">${escapeHtml(t("btnOpenWeb"))}</button>
          <button id="smToggleSettings" type="button" class="btn icon-btn ${settingsDrawerOpen ? "is-active" : ""}" title="${escapeHtml(t("btnSettingsTip"))}">⚙</button>
        </div>
      </div>

      <div class="body">
        <div class="summary-card">
          <div class="summary-top">
            <span class="big-remaining ${statusClass}">${escapeHtml(headline)}</span>
            <span class="summary-sub">${escapeHtml(subline)}</span>
          </div>
          ${
            !isUnlimited
              ? `<div class="bar-track">
                  ${
                    isOver
                      ? `<div class="bar-seg over" style="width:100%"></div>`
                      : `<div class="bar-seg pdf" style="width:${pdfPct.toFixed(2)}%"></div>
                         <div class="bar-seg snap" style="width:${snapPct.toFixed(2)}%"></div>
                         <div class="bar-seg img" style="width:${imgPct.toFixed(2)}%"></div>
                         <div class="bar-seg trash" style="width:${trashPct.toFixed(2)}%"></div>`
                  }
                </div>`
              : ""
          }
        </div>

        <div id="smSettingsDrawer" class="settings-drawer ${settingsDrawerOpen ? "" : "hidden"}">
          <div class="section-title-row">
            <span class="section-title">${escapeHtml(t("planSection"))}</span>
            ${planAutoDetected ? `<span class="auto-badge">${escapeHtml(t("planAutoBadge"))}</span>` : ""}
          </div>
          <div class="plan-chips">
            <button type="button" class="plan-chip ${settings.plan === "free" ? "is-active" : ""}" data-plan="free">300 MB</button>
            <button type="button" class="plan-chip ${settings.plan === "2gb" ? "is-active" : ""}" data-plan="2gb">2 GB</button>
            <button type="button" class="plan-chip ${settings.plan === "6gb" ? "is-active" : ""}" data-plan="6gb">6 GB</button>
            <button type="button" class="plan-chip ${settings.plan === "unlimited" ? "is-active" : ""}" data-plan="unlimited">${escapeHtml(t("unlimitedLabel"))}</button>
            <button type="button" class="plan-chip ${settings.plan === "custom" ? "is-active" : ""}" data-plan="custom">${escapeHtml(t("planCustom"))}</button>
          </div>
          <div class="plan-hint">${escapeHtml(t("planHint"))}</div>
          <div id="smCustomRow" class="custom-row ${settings.plan === "custom" ? "" : "hidden"}">
            <input id="smCustomMB" type="number" min="1" class="ctrl-input" style="flex:1;" value="${settings.customQuotaMB}" placeholder="${escapeHtml(t("customQuotaPlaceholder"))}" />
            <button id="smApplyCustom" type="button" class="btn primary">${escapeHtml(t("btnApply"))}</button>
          </div>
          <div class="offset-row" title="${escapeHtml(t("offsetTip"))}">
            <span>${escapeHtml(t("offsetLabel"))}</span>
            <div style="display:flex;align-items:center;gap:5px;">
              <input id="smOffsetMB" type="number" class="ctrl-input" style="width:76px;" value="${settings.offsetMB || 0}" />
              <button id="smApplySettings" type="button" class="btn">${escapeHtml(t("btnApply"))}</button>
            </div>
          </div>
        </div>

        ${alertsHtml}

        <div>
          <div class="section-title">${escapeHtml(t("breakdownTitle"))}</div>
          <div class="breakdown-grid">
            <div class="b-item">
              <span class="b-label"><span class="dot" style="background:#2563eb"></span>${escapeHtml(t("catPdf"))}</span>
              <span class="b-val">${escapeHtml(fmt(breakdown.pdfBytes))}</span>
            </div>
            <div class="b-item">
              <span class="b-label"><span class="dot" style="background:#0d9488"></span>${escapeHtml(t("catSnapshot"))}</span>
              <span class="b-val">${escapeHtml(fmt(breakdown.snapshotBytes))}</span>
            </div>
            <div class="b-item">
              <span class="b-label"><span class="dot" style="background:#7c3aed"></span>${escapeHtml(t("catImage"))}</span>
              <span class="b-val">${escapeHtml(fmt(breakdown.imageOtherBytes))}</span>
            </div>
            <div class="b-item">
              <span class="b-label"><span class="dot" style="background:#f59e0b"></span>${escapeHtml(t("catTrash"))}</span>
              <span class="b-val">${escapeHtml(fmt(breakdown.trashBytes))}</span>
            </div>
          </div>
        </div>

        <div>
          <div class="section-title">${escapeHtml(t("topFilesTitle", { count: topFiles.length }))}</div>
          <div class="top-list">${topHtml}</div>
        </div>
      </div>

      <div class="footer">
        <span>${escapeHtml(t("footerNote"))}</span>
        <span>${escapeHtml(t("scannedAt", { time: formatTime(data.scannedAt) }))}</span>
      </div>
      `
    );

    shadow.getElementById("smRefresh")?.addEventListener("click", () => {
      if (actions.onRefresh) actions.onRefresh();
    });

    shadow.getElementById("smOpenWeb")?.addEventListener("click", () => {
      if (actions.onOpenWeb) actions.onOpenWeb();
    });

    shadow.getElementById("smToggleSettings")?.addEventListener("click", () => {
      settingsDrawerOpen = !settingsDrawerOpen;
      let drawer = shadow.getElementById("smSettingsDrawer");
      let btn = shadow.getElementById("smToggleSettings");
      if (drawer) drawer.classList.toggle("hidden", !settingsDrawerOpen);
      if (btn) btn.classList.toggle("is-active", settingsDrawerOpen);
    });

    let selectedPlan = settings.plan;
    let customRow = shadow.getElementById("smCustomRow");
    let customInput = shadow.getElementById("smCustomMB");
    let offsetInput = shadow.getElementById("smOffsetMB");

    const applyCurrentSettings = (collapseAfter = true) => {
      if (collapseAfter) settingsDrawerOpen = false;
      if (actions.onSaveSettings) {
        actions.onSaveSettings({
          plan: selectedPlan,
          customQuotaMB: Number(customInput ? customInput.value : settings.customQuotaMB),
          offsetMB: Number(offsetInput ? offsetInput.value : 0)
        });
      }
    };

    for (let chip of shadow.querySelectorAll("[data-plan]")) {
      chip.addEventListener("click", () => {
        selectedPlan = chip.dataset.plan;
        for (let other of shadow.querySelectorAll("[data-plan]")) {
          other.classList.toggle("is-active", other === chip);
        }
        if (customRow) customRow.classList.toggle("hidden", selectedPlan !== "custom");
        if (selectedPlan !== "custom") {
          applyCurrentSettings(true);
        } else if (customInput) {
          customInput.focus();
        }
      });
    }

    shadow.getElementById("smApplyCustom")?.addEventListener("click", () => applyCurrentSettings(true));
    shadow.getElementById("smApplySettings")?.addEventListener("click", () => applyCurrentSettings(true));

    for (let itemEl of shadow.querySelectorAll("[data-locate-id]")) {
      itemEl.addEventListener("click", () => {
        let id = Number(itemEl.dataset.locateId);
        if (id && actions.onLocateItem) actions.onLocateItem(id);
      });
    }
  }

  return { renderIntoShadow };
})();
