/* BoxTrade Client-Side Encrypted Decision Dashboard */
(function () {
  "use strict";

  const STORAGE_KEY_LOCAL = "boxtrade_passcode_v1";
  const STORAGE_KEY_SESSION = "boxtrade_session_passcode_v1";

  const state = {
    envelope: null,
    data: null,
    activeTab: "overview",
    chartMode: "equity",
    selectedDate: null,
    dateFilter: "all",
    symbolQuery: "",
  };

  // ==================== Helpers ====================
  function escapeHtml(val) {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtUsd(val, signed = false) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "--";
    const num = Number(val);
    const sign = signed ? (num > 0 ? "+" : num < 0 ? "-" : "") : num < 0 ? "-" : "";
    return `${sign}$${Math.abs(num).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function fmtPct(val, signed = false, digits = 2) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "--";
    const num = Number(val) * 100;
    const sign = signed ? (num > 0 ? "+" : "") : "";
    return `${sign}${num.toFixed(digits)}%`;
  }

  function fmtNum(val, digits = 2) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "--";
    return Number(val).toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function fmtCap(val) {
    if (val === null || val === undefined) return "--";
    const n = Number(val);
    if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
    if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
    return fmtUsd(n);
  }

  function fmtVol(val) {
    if (val === null || val === undefined) return "--";
    const n = Number(val);
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
    return String(Math.round(n));
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function parseSourceEntry(src) {
    if (!src || typeof src !== "string") return null;
    const idx = src.indexOf("http");
    if (idx === -1) return { label: src, url: null };
    const label = src.slice(0, idx).replace(/[:\s-]+$/, "").trim() || "来源链接";
    const url = src.slice(idx).trim();
    if (!/^https?:\/\//i.test(url)) return { label, url: null };
    return { label, url };
  }

  function reasonLabel(reason) {
    const map = {
      ranked_new_entry: "正股新开仓",
      new_entry: "新开仓",
      option_bto: "期权开仓 BTO",
      stop_loss: "正股止损",
      take_profit: "正股分批止盈",
      conviction_trim: "降置信度减仓",
      exit_existing: "逻辑证伪清仓",
      dte_force_exit: "期权 DTE≤7 强平",
      earnings_force_exit: "财报前 T-2 强平",
      option_stop_loss: "期权风险封顶止损",
      dead_money_tight_stop: "期权横盘紧止损",
      option_virtual_ratchet_stop: "期权虚拟棘轮止盈",
      option_take_profit_t1: "期权 T1 止盈",
      option_take_profit_t2: "期权 T2 抽本止盈",
      option_take_profit_t3: "期权 T3 全清止盈",
      portfolio_mtm_option_derisk: "组合红线强平期权",
    };
    return map[reason] || reason || "--";
  }

  const RISK_FLAG_META = {
    active_litigation: {
      label: "被告诉讼排期（轻度）",
      severity: "soft",
      tip: "active_litigation（轻度，最高中置信）：仅限公司作为「被告」且未来 90 天内有实质性庭审/听证/裁决排期；原告维权不计。",
    },
    governance_history: {
      label: "治理污点记录（严重）",
      severity: "severe",
      tip: "governance_history（严重，强制低置信）：近 3 年内有财务重述、因分歧换审计师，或涉及公司运营的高管/员工刑事起诉或认罪。",
    },
    dilution_risk: {
      label: "实质增发稀释（轻度）",
      severity: "soft",
      tip: "dilution_risk（轻度，最高中置信）：近 90 天内已完成或待执行的股权/可转债融资或 ATM 计划规模 ≥ 市值 3%（微量计划不计）。",
    },
    insolvency_or_liquidity_concern: {
      label: "流动性/破产风险（严重）",
      severity: "severe",
      tip: "insolvency_or_liquidity_concern（严重，强制低置信）：存在破产传闻、财报持续经营警示，或依赖外部资金输血维持偿付。",
    },
    leadership_turnover: {
      label: "高管动荡风险（轻度）",
      severity: "soft",
      tip: "leadership_turnover（轻度，最高中置信）：近 90 天内因经营或执行问题导致的 C-suite 高管离职/更换（正常交接除外）。",
    },
  };

  function getConvictionTiers() {
    return (
      (state.data && state.data.rules_summary && state.data.rules_summary.conviction_sizing_tiers) || {
        high: 0.35,
        medium: 0.25,
        low: 0.12,
      }
    );
  }

  function convictionBadge(conv) {
    const tiers = getConvictionTiers();
    if (conv === "high") {
      const pct = Math.round((tiers.high ?? 0.35) * 100);
      return `<span class="badge badge-gain" data-tip="高置信度（HIGH）：30 交易日内一手基本面催化 + 反证已化解 + 零风险标签。正股目标仓位 ${pct}%，并优先评估单腿期权（Long Call / Long Put）。">高置信 · ${pct}%</span>`;
    }
    if (conv === "medium") {
      const pct = Math.round((tiers.medium ?? 0.25) * 100);
      return `<span class="badge badge-accent" data-tip="中置信度（MEDIUM）：有公司特定催化且无严重风险标签（含轻度风险标签或尚在落地）。目标仓位 ${pct}%，直接交易激进碎股。">中置信 · ${pct}%</span>`;
    }
    if (conv === "low") {
      const pct = Math.round((tiers.low ?? 0.12) * 100);
      return `<span class="badge badge-warn" data-tip="低置信度（LOW）：带有严重风险标签、证据分歧或偏板块波动。目标仓位压低至 ${pct}%（v3 已关闭 Conviction Trim，不再机械砍健康持仓）。">低置信 · ${pct}%</span>`;
    }
    return `<span class="badge badge-neutral">${escapeHtml(conv || "--")}</span>`;
  }

  function directionBadge(dir) {
    if (dir === "long") {
      return `<span class="badge badge-gain" data-tip="看多 / 持有（LONG）：站上 100MA 且基本面支持做多；高置信优先评估 Long Call，未过闸门自动回退至激进碎股。">看多 / 持有</span>`;
    }
    if (dir === "short") {
      return `<span class="badge badge-loss" data-tip="看空做空（SHORT）：跌破 100MA 且有确认的基本面恶化（无并购传闻），专门用于评估单腿 Long Put，绝不裸卖空股票。">看空 · Put</span>`;
    }
    if (dir === "avoid") {
      return `<span class="badge badge-neutral" data-tip="观望回避（AVOID）：当下风险收益比不佳或不确定性过高，本周期不买股票也不买 Put。">观望回避</span>`;
    }
    if (dir === "exit_existing") {
      return `<span class="badge badge-loss" data-tip="建议清仓（EXIT_EXISTING）：现有正股或期权的基本面逻辑已证伪，Phase B 优先清仓。">建议清仓</span>`;
    }
    return `<span class="badge badge-neutral">${escapeHtml(dir || "--")}</span>`;
  }

  function optionTypeBadge(optType) {
    if (optType === "call") {
      return `<span class="badge badge-gain" data-tip="单腿买入看涨期权（Long Call，25-60 DTE，0.45-0.65 Delta，严格限价 GFD）。">LONG CALL</span>`;
    }
    if (optType === "put") {
      return `<span class="badge badge-loss" data-tip="单腿买入看跌期权（Long Put，用于熊势基本面恶化做空/对冲，无并购传闻，严格限价 GFD）。">LONG PUT</span>`;
    }
    return `<span class="badge badge-accent">期权</span>`;
  }

  function riskFlagBadge(flag) {
    const meta = RISK_FLAG_META[flag];
    if (meta) {
      const cls = meta.severity === "severe" ? "badge-loss" : "badge-warn";
      return `<span class="badge ${cls}" data-tip="${escapeHtml(meta.tip)}">${escapeHtml(meta.label)}</span>`;
    }
    return `<span class="badge badge-loss" data-tip="风险标签：${escapeHtml(flag)}">${escapeHtml(flag)}</span>`;
  }

  function approvalBadge(passed, softRetryable = false) {
    if (passed) {
      return `<span class="badge badge-gain" data-tip="通过买入（APPROVED）：已通过跳空、20日均线乖离、洗售、冷却期与仓位/期权闸门校验，获批下单。">通过下单</span>`;
    }
    if (softRetryable) {
      return `<span class="badge badge-warn" data-tip="软拦截·盘中可重试（SOFT RETRYABLE）：早盘高开 >6%、期权点差 >8% 或槽位暂满，允许 B2/B3 时段条件改善后重新评估。">软拦截·可重试</span>`;
    }
    return `<span class="badge badge-loss" data-tip="硬拦截（REJECTED）：触碰洗售、财报黑窗、冷却期、熔断或合约预算红线，当日锁定跳过。">风控拦截</span>`;
  }

  function sideBadge(side) {
    return side === "buy"
      ? `<span class="badge badge-gain">买入</span>`
      : `<span class="badge badge-loss">卖出</span>`;
  }

  function sourceBadge(src) {
    if (src === "watchlist") return `<span class="badge badge-neutral" data-tip="来自你的 Robinhood 自选列表（Watchlist）">自选池</span>`;
    if (src === "market_scan") return `<span class="badge badge-accent" data-tip="来自 Robinhood 补充异动扫描器（先硬过滤后截断 15 席）">异动扫描</span>`;
    return `<span class="badge badge-neutral">${escapeHtml(src || "--")}</span>`;
  }

  function initTermTooltips() {
    const tipEl = document.getElementById("term-tooltip");
    if (!tipEl) return;
    let activeTarget = null;

    function positionTip(target) {
      const text = target.getAttribute("data-tip");
      if (!text) return;
      tipEl.textContent = text;
      tipEl.hidden = false;
      const rect = target.getBoundingClientRect();
      const ttW = tipEl.offsetWidth || 260;
      const ttH = tipEl.offsetHeight || 60;
      let left = rect.left + rect.width / 2 - ttW / 2;
      left = Math.max(10, Math.min(window.innerWidth - ttW - 10, left));
      let top = rect.top - ttH - 10;
      if (top < 10) top = rect.bottom + 10;
      tipEl.style.left = `${left}px`;
      tipEl.style.top = `${top}px`;
    }

    function hideTip() {
      activeTarget = null;
      tipEl.hidden = true;
    }

    document.addEventListener("mouseover", (e) => {
      const target = e.target.closest("[data-tip]");
      if (!target) return;
      activeTarget = target;
      positionTip(target);
    });

    document.addEventListener("mouseout", (e) => {
      if (!activeTarget) return;
      const related = e.relatedTarget;
      if (!related || !activeTarget.contains(related)) {
        hideTip();
      }
    });

    document.addEventListener("click", (e) => {
      const target = e.target.closest("[data-tip]");
      if (target) {
        if (activeTarget === target && !tipEl.hidden) {
          hideTip();
        } else {
          activeTarget = target;
          positionTip(target);
        }
      } else if (!tipEl.hidden) {
        hideTip();
      }
    });

    window.addEventListener("scroll", hideTip, true);
  }

  function openGlossaryModal() {
    const modal = document.getElementById("glossary-modal");
    if (!modal) return;
    renderGlossaryModal();
    modal.hidden = false;
  }

  function closeGlossaryModal() {
    const modal = document.getElementById("glossary-modal");
    if (modal) modal.hidden = true;
  }

  function renderGlossaryModal() {
    const body = document.getElementById("glossary-modal-body");
    if (!body) return;
    const tiers = getConvictionTiers();
    const hi = Math.round((tiers.high ?? 0.35) * 100);
    const md = Math.round((tiers.medium ?? 0.25) * 100);
    const lo = Math.round((tiers.low ?? 0.12) * 100);

    body.innerHTML = `
      <div>
        <h3 class="gloss-section-title">1. 研判方向与股期路由（Phase A 结论）</h3>
        <div class="gloss-list">
          <div class="gloss-row"><div>${directionBadge("long")}</div><div><strong>LONG</strong>：站上 100MA 且基本面支持看多；高置信优先评估 <strong>Long Call</strong>，若无合规/预算内合约则自动回退买碎股。</div></div>
          <div class="gloss-row"><div>${directionBadge("short")}</div><div><strong>SHORT</strong>：跌破 100MA 且基本面确认恶化（排除并购传闻），专用于评估 <strong>Long Put</strong>，不裸卖空股票。</div></div>
          <div class="gloss-row"><div>${directionBadge("avoid")}</div><div><strong>AVOID</strong>：风险收益比不佳，本周期跳过（绝不等于买 Put）。</div></div>
          <div class="gloss-row"><div>${directionBadge("exit_existing")}</div><div><strong>EXIT_EXISTING</strong>：现有持仓（股或期权）基本面证伪，Phase B 优先清仓。</div></div>
        </div>
      </div>

      <div>
        <h3 class="gloss-section-title">2. 置信度与目标仓位（v3 激进配资）</h3>
        <div class="gloss-list">
          <div class="gloss-row"><div>${convictionBadge("high")}</div><div><strong>HIGH</strong>：30 交易日内一手确认事件 + 化解基本面反证 + 零风险标签。正股目标 <strong>${hi}%</strong>，解锁单腿期权评估。</div></div>
          <div class="gloss-row"><div>${convictionBadge("medium")}</div><div><strong>MEDIUM</strong>：有公司特定催化（或仅含轻度风险标签）。目标仓位 <strong>${md}%</strong>。</div></div>
          <div class="gloss-row"><div>${convictionBadge("low")}</div><div><strong>LOW</strong>：存在严重风险标签或证据分歧。目标仓位 <strong>${lo}%</strong>。</div></div>
        </div>
      </div>

      <div>
        <h3 class="gloss-section-title">3. 单腿期权风控与多时段高频机制（v3 核心）</h3>
        <div class="gloss-list">
          <div class="gloss-row"><div>${optionTypeBadge("call")}</div><div><strong>期权硬闸门</strong>：严格要求 <code>25–60 DTE</code>、<code>|Delta| 0.45–0.65</code>、点差 <code>≤ 8%</code>、<code>OI ≥ 500</code>、财报前 14 天禁开仓，仅限 <code>Limit GFD</code> 限价单。</div></div>
          <div class="gloss-row"><div><span class="badge badge-warn">虚拟棘轮 Ratchet</span></div><div><strong>单张期权锁利引擎</strong>：当仅持 1 张合约无法分批卖时，浮盈达 <code>+50%</code> 自动将止损线上移至 <code>max(1.10×成本, 0.75×高点)</code>，达 <code>+100%</code> 上移至 <code>max(1.60×成本, 0.80×高点)</code>，锁死收益不回吐。</div></div>
          <div class="gloss-row"><div><span class="badge badge-loss">DTE≤7 / T-2 强平</span></div><div><strong>防归零硬线</strong>：期权剩余到期日 <code>≤ 7</code> 天或距财报 <code>≤ 2</code> 天无条件限价清仓，避开末日 Gamma 绞杀与财报 IV Crush。</div></div>
          <div class="gloss-row"><div>${approvalBadge(false, true)}</div><div><strong>双态幂等（B1/B2/B3）</strong>：早盘高开或宽点差仅跳过当前时段，<code>B2 (11:30 CT)</code> 与 <code>B3 (14:35 CT)</code> 可自动重试；洗售/黑窗/当日已卖则全天硬锁定。</div></div>
          <div class="gloss-row"><div><span class="badge badge-neutral">MTM 联合熔断</span></div><div><strong>股+期合并风控</strong>：日 MTM <code>-6%</code> 停买 / <code>-10%</code> 强平浮亏期权；<strong>周 MTM <code>-6%</code> 自动关停新期权</strong>，<code>-12%</code> 全停。</div></div>
        </div>
      </div>

      <div>
        <h3 class="gloss-section-title">4. 五类风险标签（轻度封顶中置信，严重强制低置信）</h3>
        <div class="gloss-list">
          ${Object.entries(RISK_FLAG_META)
            .map(
              ([, meta]) =>
                `<div class="gloss-row"><div><span class="badge ${meta.severity === "severe" ? "badge-loss" : "badge-warn"}">${escapeHtml(meta.label)}</span></div><div>${escapeHtml(meta.tip)}</div></div>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  // ==================== Crypto & Auth ====================
  async function decryptEnvelope(envelope, passcode) {
    if (!envelope.encrypted) {
      return envelope.payload;
    }
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前浏览器环境不支持 Web Crypto API（请通过 HTTPS 或 localhost 访问）。");
    }
    const enc = new TextEncoder();
    const salt = b64ToBytes(envelope.salt);
    const iv = b64ToBytes(envelope.iv);
    const ciphertext = b64ToBytes(envelope.ciphertext);

    const keyMaterial = await window.crypto.subtle.importKey(
      "raw",
      enc.encode(passcode),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    const aesKey = await window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations: envelope.iterations || 310000,
        hash: "SHA-256",
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );

    const decryptedBuf = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      aesKey,
      ciphertext
    );
    const jsonText = new TextDecoder().decode(decryptedBuf);
    return JSON.parse(jsonText);
  }

  function showLockError(msg) {
    const el = document.getElementById("lock-error");
    el.textContent = msg;
    el.hidden = false;
  }

  function clearLockError() {
    const el = document.getElementById("lock-error");
    el.textContent = "";
    el.hidden = true;
  }

  async function tryUnlock(passcode, remember) {
    clearLockError();
    const btn = document.getElementById("unlock-btn");
    btn.disabled = true;
    btn.textContent = "解密中…";
    try {
      const data = await decryptEnvelope(state.envelope, passcode);
      state.data = data;
      if (state.envelope.encrypted) {
        sessionStorage.setItem(STORAGE_KEY_SESSION, passcode);
        if (remember) {
          localStorage.setItem(STORAGE_KEY_LOCAL, passcode);
        }
      }
      document.getElementById("lock-screen").hidden = true;
      document.getElementById("app-shell").hidden = false;
      renderApp();
    } catch (err) {
      sessionStorage.removeItem(STORAGE_KEY_SESSION);
      localStorage.removeItem(STORAGE_KEY_LOCAL);
      showLockError(
        err && err.name === "OperationError"
          ? "口令不正确，无法解密数据，请重试。"
          : `解密失败：${err.message || err}`
      );
    } finally {
      btn.disabled = false;
      btn.textContent = "解锁看板";
    }
  }

  function lockDashboard() {
    sessionStorage.removeItem(STORAGE_KEY_SESSION);
    localStorage.removeItem(STORAGE_KEY_LOCAL);
    state.data = null;
    document.getElementById("passcode-input").value = "";
    document.getElementById("app-shell").hidden = true;
    document.getElementById("lock-screen").hidden = false;
    clearLockError();
    document.getElementById("passcode-input").focus();
  }

  // ==================== App Bootstrap ====================
  async function init() {
    bindStaticEvents();
    try {
      const resp = await fetch(`./data.enc.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.envelope = await resp.json();
    } catch (err) {
      showLockError(`无法加载数据文件 data.enc.json（${err.message}）。请确认已运行构建脚本。`);
      return;
    }

    if (!state.envelope.encrypted) {
      await tryUnlock("", false);
      return;
    }

    const saved = sessionStorage.getItem(STORAGE_KEY_SESSION) || localStorage.getItem(STORAGE_KEY_LOCAL);
    if (saved) {
      await tryUnlock(saved, Boolean(localStorage.getItem(STORAGE_KEY_LOCAL)));
    }
  }

  function bindStaticEvents() {
    document.getElementById("unlock-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const passcode = document.getElementById("passcode-input").value.trim();
      const remember = document.getElementById("remember-device").checked;
      if (!passcode) return;
      await tryUnlock(passcode, remember);
    });

    document.getElementById("toggle-passcode-btn").addEventListener("click", () => {
      const inp = document.getElementById("passcode-input");
      const btn = document.getElementById("toggle-passcode-btn");
      if (inp.type === "password") {
        inp.type = "text";
        btn.textContent = "隐藏";
      } else {
        inp.type = "password";
        btn.textContent = "显示";
      }
    });

    document.getElementById("lock-now-btn").addEventListener("click", lockDashboard);
    document.getElementById("glossary-btn").addEventListener("click", openGlossaryModal);
    document.getElementById("glossary-close-btn").addEventListener("click", closeGlossaryModal);
    document.getElementById("glossary-modal").addEventListener("click", (e) => {
      if (e.target.id === "glossary-modal") closeGlossaryModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeGlossaryModal();
    });
    initTermTooltips();

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll("[data-chart-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.chartMode = btn.dataset.chartMode;
        document.querySelectorAll("[data-chart-mode]").forEach((b) =>
          b.classList.toggle("active", b.dataset.chartMode === state.chartMode)
        );
        renderMainChart();
      });
    });

    document.getElementById("view-all-orders-btn").addEventListener("click", () => switchTab("ledger"));

    document.getElementById("symbol-filter-input").addEventListener("input", (e) => {
      state.symbolQuery = e.target.value.trim().toUpperCase();
      renderDateRail();
    });

    document.getElementById("date-filter-pills").addEventListener("click", (e) => {
      const pill = e.target.closest("[data-filter]");
      if (!pill) return;
      state.dateFilter = pill.dataset.filter;
      document.querySelectorAll("#date-filter-pills .pill-btn").forEach((p) =>
        p.classList.toggle("active", p.dataset.filter === state.dateFilter)
      );
      renderDateRail();
    });

    window.addEventListener("resize", () => {
      if (state.data && state.activeTab === "overview") renderMainChart();
    });
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const active = b.dataset.tab === tabName;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.hidden = p.id !== `panel-${tabName}`;
    });
    if (tabName === "overview") renderMainChart();
    if (tabName === "decisions") {
      renderDateRail();
      renderSelectedDay();
    }
  }

  function jumpToDate(dateStr) {
    state.selectedDate = dateStr;
    state.dateFilter = "all";
    state.symbolQuery = "";
    document.getElementById("symbol-filter-input").value = "";
    document.querySelectorAll("#date-filter-pills .pill-btn").forEach((p) =>
      p.classList.toggle("active", p.dataset.filter === "all")
    );
    switchTab("decisions");
  }

  // ==================== Render Root ====================
  function renderApp() {
    const d = state.data;
    const kpi = d.summary_kpis;

    // Header metadata
    const modeBadge = document.getElementById("mode-badge");
    const isLive = kpi.execution_mode === "live";
    const verTag = kpi.strategy_version ? ` · ${String(kpi.strategy_version).toUpperCase()}` : "";
    modeBadge.textContent = (isLive ? "实盘 LIVE" : "模拟 DRY RUN") + verTag;
    modeBadge.className = `badge ${isLive ? "badge-gain" : "badge-warn"}`;
    modeBadge.setAttribute(
      "data-tip",
      isLive
        ? "正股实盘模式（live）：通过全部机械风控门控后，Phase B（B1/B2/B3）会向 Robinhood 提交真实订单。"
        : "模拟演练模式（dry_run）：只记录策略判断与风控结果，绝不向券商提交真实订单。"
    );

    const optBadge = document.getElementById("options-mode-badge");
    if (optBadge) {
      if (kpi.options_enabled) {
        const optLive = kpi.options_mode === "live";
        optBadge.hidden = false;
        optBadge.textContent = optLive ? "期权 LIVE" : "期权 模拟";
        optBadge.className = `badge ${optLive ? "badge-accent" : "badge-warn"}`;
        optBadge.setAttribute(
          "data-tip",
          optLive
            ? "单腿期权实盘已开启（Level 2 Long Call / Long Put，仅限 Limit GFD，受 scripts/option_gate.py 与 option_risk.py 硬控）。"
            : "单腿期权处于 dry_run 演练模式，只记录合约选型与虚拟棘轮状态。"
        );
      } else {
        optBadge.hidden = true;
      }
    }

    document.getElementById("as-of-meta").textContent =
      `截至 ${kpi.as_of_date || "--"} · ${kpi.total_cycles} 个周期 · ${kpi.total_orders} 笔成交`;

    document.getElementById("lock-now-btn").hidden = !state.envelope.encrypted;

    // Status Banner
    const banner = document.getElementById("status-banner");
    if (kpi.entries_halted || kpi.options_entries_halted || kpi.operational_entries_halted) {
      banner.hidden = false;
      banner.className = `alert-banner ${kpi.entries_halted ? "loss" : "warn"}`;
      const headline = kpi.entries_halted
        ? "硬性 MTM 亏损熔断已触发"
        : kpi.options_entries_halted
        ? "周 MTM 降档：新期权开仓已自动关闭"
        : "最新周期存在运维/休市暂停";
      banner.innerHTML = `
        <div>
          <strong>${headline}</strong>
          <div style="margin-top:2px;">${escapeHtml(kpi.halt_reason || "新开仓与加仓已按 fail-safe 暂停")}</div>
        </div>
        <button type="button" class="text-link-btn" id="banner-jump-btn">查看当日日志 →</button>
      `;
      document.getElementById("banner-jump-btn").addEventListener("click", () => {
        if (d.daily_cycles.length) jumpToDate(d.daily_cycles[0].date);
      });
    } else {
      banner.hidden = true;
    }

    if (!state.selectedDate && d.daily_cycles.length > 0) {
      state.selectedDate = d.daily_cycles[0].date;
    }

    renderKPIs();
    renderMainChart();
    renderLossLimitCard();
    renderAllocationCard();
    renderHeldPositions();
    renderOrdersTable("recent-orders-wrap", d.orders.slice(0, 6));
    renderOrdersTable("full-orders-wrap", d.orders);
    renderRejectionChart();
    renderOpsHealth();
    renderRulesGrid();
    renderDateRail();
    renderSelectedDay();
  }

  // ==================== Tab 1: Overview ====================
  function renderKPIs() {
    const k = state.data.summary_kpis;
    const pnlClass = k.total_pnl_usd > 0 ? "gain" : k.total_pnl_usd < 0 ? "loss" : "";
    const realClass = k.all_time_realized_pnl_usd > 0 ? "gain" : k.all_time_realized_pnl_usd < 0 ? "loss" : "";
    const unrlClass = k.unrealized_pnl_usd > 0 ? "gain" : k.unrealized_pnl_usd < 0 ? "loss" : "";
    const totalSlots = k.held_total_slots ?? k.held_positions_count;
    const investedVal = (k.equity_value || 0) + (k.option_value || 0);
    const investedPct = k.invested_alloc_pct ?? k.equity_alloc_pct;

    const html = `
      <div class="kpi-card">
        <span class="kpi-label">账户总资产 Total Value</span>
        <span class="kpi-value">${fmtUsd(k.total_value)}</span>
        <div class="kpi-sub">
          <span>净入金 <strong class="mono">${fmtUsd(k.net_deposits_usd)}</strong></span>
          <span>峰值 <strong class="mono">${fmtUsd(k.peak_total_value)}</strong></span>
        </div>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">累计总盈亏 Total P&amp;L</span>
        <span class="kpi-value ${pnlClass}">${fmtUsd(k.total_pnl_usd, true)}</span>
        <div class="kpi-sub">
          <span>收益率 <strong class="mono">${fmtPct(k.return_pct, true)}</strong></span>
          <span>最大回撤 <strong class="mono">-${fmtPct(k.max_drawdown_pct)}</strong></span>
        </div>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">已实现 / 未实现盈亏</span>
        <span class="kpi-value ${realClass}">${fmtUsd(k.all_time_realized_pnl_usd, true)}</span>
        <div class="kpi-sub">
          <span>已实现盈亏</span>
          <span>浮盈 <strong class="mono" style="color:var(--${unrlClass || "ink"})">${fmtUsd(k.unrealized_pnl_usd, true)}</strong></span>
        </div>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">现金 / 股+期持仓配比</span>
        <span class="kpi-value">${fmtPct(k.cash_alloc_pct, false, 1)} <span style="font-size:13px;font-weight:500;color:var(--ink-muted)">现金</span></span>
        <div class="kpi-sub">
          <span>股+期 <strong class="mono">${fmtUsd(investedVal)} (${fmtPct(investedPct, false, 1)})</strong></span>
          <span>槽位 <strong class="mono">${totalSlots}/${k.max_concurrent_positions}</strong></span>
        </div>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">决策通过率与成交</span>
        <span class="kpi-value">${k.total_orders} <span style="font-size:13px;font-weight:500;color:var(--ink-muted)">笔成交</span></span>
        <div class="kpi-sub">
          <span>买 ${k.buy_orders} / 卖 ${k.sell_orders}${k.option_orders ? ` · 期权 ${k.option_orders}` : ""}</span>
          <span>门控通过 <strong class="mono">${k.risk_checks_approved}/${k.risk_checks_total}</strong></span>
        </div>
      </div>
    `;
    document.getElementById("kpi-grid").innerHTML = html;
  }

  function renderMainChart() {
    const series = state.data.equity_series.filter((p) => p.has_data);
    const stage = document.getElementById("main-chart-svg");
    const legendEl = document.getElementById("chart-legend");
    const tooltipEl = document.getElementById("chart-tooltip");
    tooltipEl.hidden = true;

    if (!series.length) {
      stage.innerHTML = `<div class="empty-state">暂无有效净值记录</div>`;
      return;
    }

    const width = Math.max(560, stage.clientWidth || 720);
    const height = 290;
    const pad = { top: 18, right: 20, bottom: 32, left: 62 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const xAt = (i) =>
      series.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (series.length - 1)) * plotW;

    let svgBody = "";
    let yTicks = [];
    let yMin = 0;
    let yMax = 1;
    let yFmt = (v) => fmtUsd(v);

    if (state.chartMode === "equity") {
      legendEl.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background:#1e3a5f"></span>账户总资产</span>
        <span class="legend-item"><span class="legend-swatch dashed"></span>净入金基线</span>
        <span class="legend-item"><span class="legend-dot" style="background:#15803d"></span>买入成交</span>
        <span class="legend-item"><span class="legend-dot" style="background:#b91c1c"></span>卖出成交</span>
      `;
      const vals = series.flatMap((p) => [p.total_value, p.net_deposits_usd]);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const span = Math.max(hi - lo, 2);
      yMin = lo - span * 0.14;
      yMax = hi + span * 0.14;
      yFmt = (v) => `$${v.toFixed(0)}`;
      const yAt = (v) => pad.top + ((yMax - v) / (yMax - yMin)) * plotH;

      yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => yMin + (yMax - yMin) * t);

      const linePts = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.total_value).toFixed(1)}`).join(" ");
      const depPts = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.net_deposits_usd).toFixed(1)}`).join(" ");
      const areaPath =
        `M ${xAt(0).toFixed(1)},${yAt(series[0].total_value).toFixed(1)} ` +
        series.slice(1).map((p, i) => `L ${xAt(i + 1).toFixed(1)},${yAt(p.total_value).toFixed(1)}`).join(" ") +
        ` L ${xAt(series.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)}` +
        ` L ${xAt(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;

      const markers = series
        .map((p, i) => {
          if (!p.orders || !p.orders.length) return "";
          const hasBuy = p.orders.some((o) => o.side === "buy");
          const hasSell = p.orders.some((o) => o.side === "sell");
          const color = hasBuy && !hasSell ? "#15803d" : hasSell && !hasBuy ? "#b91c1c" : "#b45309";
          return `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.total_value).toFixed(1)}" r="4.5" fill="${color}" stroke="#ffffff" stroke-width="1.8" />`;
        })
        .join("");

      svgBody = `
        <defs>
          <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#1e3a5f" stop-opacity="0.16" />
            <stop offset="100%" stop-color="#1e3a5f" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <path d="${areaPath}" fill="url(#eqGrad)" />
        <polyline points="${depPts}" fill="none" stroke="#9ca3af" stroke-width="1.4" stroke-dasharray="4 4" />
        <polyline points="${linePts}" fill="none" stroke="#1e3a5f" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
        ${markers}
      `;
    } else if (state.chartMode === "pnl") {
      legendEl.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background:#1e3a5f"></span>总盈亏 (Total P&amp;L)</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#15803d"></span>已实现盈亏 (Realized)</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#b45309"></span>未实现浮盈 (Unrealized)</span>
      `;
      const vals = series.flatMap((p) => [
        p.total_pnl_usd,
        p.all_time_realized_pnl_usd,
        p.unrealized_pnl_usd,
        0,
      ]);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const span = Math.max(hi - lo, 2);
      yMin = lo - span * 0.14;
      yMax = hi + span * 0.14;
      yFmt = (v) => `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(1)}`;
      const yAt = (v) => pad.top + ((yMax - v) / (yMax - yMin)) * plotH;
      yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => yMin + (yMax - yMin) * t);

      const zeroY = yAt(0);
      const totPts = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.total_pnl_usd).toFixed(1)}`).join(" ");
      const realPts = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.all_time_realized_pnl_usd).toFixed(1)}`).join(" ");
      const unrlPts = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.unrealized_pnl_usd).toFixed(1)}`).join(" ");

      svgBody = `
        <line x1="${pad.left}" x2="${pad.left + plotW}" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#9ca3af" stroke-width="1.2" stroke-dasharray="3 3" />
        <polyline points="${unrlPts}" fill="none" stroke="#b45309" stroke-width="1.6" stroke-opacity="0.85" />
        <polyline points="${realPts}" fill="none" stroke="#15803d" stroke-width="1.9" />
        <polyline points="${totPts}" fill="none" stroke="#1e3a5f" stroke-width="2.3" />
      `;
    } else {
      const minCash = state.data.summary_kpis.min_cash_buffer_pct || 0.1;
      legendEl.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background:#1e3a5f"></span>股票持仓占比 (Equity %)</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#cbd5e1"></span>现金占比 (Cash %)</span>
        <span class="legend-item"><span class="legend-swatch dashed" style="border-color:#b91c1c"></span>最高仓位上限 (${((1 - minCash) * 100).toFixed(0)}%，留 ${Math.round(minCash * 100)}% 现金底线)</span>
      `;
      yMin = 0;
      yMax = 1;
      yFmt = (v) => `${Math.round(v * 100)}%`;
      const yAt = (v) => pad.top + ((yMax - v) / (yMax - yMin)) * plotH;
      yTicks = [0, 0.25, 0.5, 0.75, 1];

      const eqArea =
        `M ${xAt(0).toFixed(1)},${yAt(series[0].equity_alloc_pct).toFixed(1)} ` +
        series.slice(1).map((p, i) => `L ${xAt(i + 1).toFixed(1)},${yAt(p.equity_alloc_pct).toFixed(1)}`).join(" ") +
        ` L ${xAt(series.length - 1).toFixed(1)},${yAt(0).toFixed(1)} L ${xAt(0).toFixed(1)},${yAt(0).toFixed(1)} Z`;
      const eqLine = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.equity_alloc_pct).toFixed(1)}`).join(" ");
      const capY = yAt(1 - minCash);

      svgBody = `
        <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="#eef0f3" rx="2" />
        <path d="${eqArea}" fill="rgba(30, 58, 95, 0.25)" />
        <polyline points="${eqLine}" fill="none" stroke="#1e3a5f" stroke-width="2" />
        <line x1="${pad.left}" x2="${pad.left + plotW}" y1="${capY.toFixed(1)}" y2="${capY.toFixed(1)}" stroke="#b91c1c" stroke-width="1.3" stroke-dasharray="4 4" />
      `;
    }

    const yAtGlobal = (v) => pad.top + ((yMax - v) / (yMax - yMin)) * plotH;
    const gridLines = yTicks
      .map((val) => {
        const y = yAtGlobal(val);
        return `
          <line x1="${pad.left}" x2="${pad.left + plotW}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(17,24,39,0.07)" stroke-width="1" />
          <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="var(--font-mono)" font-size="11" fill="#6b7280">${escapeHtml(yFmt(val))}</text>
        `;
      })
      .join("");

    // X axis labels (~5 evenly spaced)
    const xCount = Math.min(5, series.length);
    const xLabels = [];
    for (let k = 0; k < xCount; k++) {
      const idx = xCount === 1 ? 0 : Math.round((k / (xCount - 1)) * (series.length - 1));
      xLabels.push(
        `<text x="${xAt(idx).toFixed(1)}" y="${height - 8}" text-anchor="middle" font-family="var(--font-mono)" font-size="11" fill="#6b7280">${series[idx].date.slice(5)}</text>`
      );
    }

    stage.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="账户净值与盈亏走势图">
        ${gridLines}
        ${svgBody}
        ${xLabels.join("")}
        <line id="chart-crosshair" x1="0" x2="0" y1="${pad.top}" y2="${pad.top + plotH}" stroke="#1e3a5f" stroke-width="1" stroke-dasharray="3 3" opacity="0" />
        <circle id="chart-focus-dot" cx="0" cy="0" r="4.5" fill="#1e3a5f" stroke="#ffffff" stroke-width="2" opacity="0" />
        <rect id="chart-hit-area" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:pointer;" />
      </svg>
    `;

    const hitArea = document.getElementById("chart-hit-area");
    const crosshair = document.getElementById("chart-crosshair");
    const focusDot = document.getElementById("chart-focus-dot");

    let activeIdx = -1;

    function updateHover(clientX) {
      const rect = hitArea.getBoundingClientRect();
      const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const ratio = rect.width > 0 ? relX / rect.width : 0;
      const idx = Math.round(ratio * (series.length - 1));
      activeIdx = idx;
      const pt = series[idx];
      const cx = xAt(idx);
      const focusVal =
        state.chartMode === "equity"
          ? pt.total_value
          : state.chartMode === "pnl"
          ? pt.total_pnl_usd
          : pt.equity_alloc_pct;
      const cy = yAtGlobal(focusVal);

      crosshair.setAttribute("x1", cx.toFixed(1));
      crosshair.setAttribute("x2", cx.toFixed(1));
      crosshair.setAttribute("opacity", "0.7");
      focusDot.setAttribute("cx", cx.toFixed(1));
      focusDot.setAttribute("cy", cy.toFixed(1));
      focusDot.setAttribute("opacity", "1");

      const ordersHtml =
        pt.orders && pt.orders.length
          ? `<div class="tt-orders">${pt.orders
              .map(
                (o) =>
                  `<div class="tt-order-tag" style="color:${o.side === "buy" ? "#86efac" : "#fca5a5"}">${o.side === "buy" ? "▲ 买入" : "▼ 卖出"} ${escapeHtml(o.symbol)} ${fmtUsd(o.dollar_amount)} (${escapeHtml(reasonLabel(o.reason))})</div>`
              )
              .join("")}</div>`
          : "";

      tooltipEl.innerHTML = `
        <div class="tt-date"><span>${escapeHtml(pt.date)}</span><span>点击看决策</span></div>
        <div class="tt-row"><span class="tt-label">总资产</span><span>${fmtUsd(pt.total_value)}</span></div>
        <div class="tt-row"><span class="tt-label">净入金</span><span>${fmtUsd(pt.net_deposits_usd)}</span></div>
        <div class="tt-row"><span class="tt-label">总盈亏</span><span>${fmtUsd(pt.total_pnl_usd, true)} (${fmtPct(pt.return_pct, true)})</span></div>
        <div class="tt-row"><span class="tt-label">已实现 / 浮盈</span><span>${fmtUsd(pt.all_time_realized_pnl_usd, true)} / ${fmtUsd(pt.unrealized_pnl_usd, true)}</span></div>
        <div class="tt-row"><span class="tt-label">持仓 / 现金</span><span>${fmtPct(pt.equity_alloc_pct, false, 1)} / ${fmtPct(pt.cash_alloc_pct, false, 1)}</span></div>
        ${ordersHtml}
      `;
      tooltipEl.hidden = false;

      const stageRect = document.getElementById("main-chart-stage").getBoundingClientRect();
      const ttW = tooltipEl.offsetWidth || 220;
      const leftPx = relX + pad.left + 16 + ttW > stageRect.width
        ? Math.max(8, relX + pad.left - ttW - 14)
        : relX + pad.left + 14;
      tooltipEl.style.left = `${leftPx}px`;
      tooltipEl.style.top = `10px`;
    }

    hitArea.addEventListener("mousemove", (e) => updateHover(e.clientX));
    hitArea.addEventListener("touchmove", (e) => {
      if (e.touches[0]) updateHover(e.touches[0].clientX);
    }, { passive: true });
    hitArea.addEventListener("mouseleave", () => {
      crosshair.setAttribute("opacity", "0");
      focusDot.setAttribute("opacity", "0");
      tooltipEl.hidden = true;
    });
    hitArea.addEventListener("click", () => {
      if (activeIdx >= 0 && series[activeIdx]) {
        jumpToDate(series[activeIdx].date);
      }
    });
  }

  function renderLossLimitCard() {
    const k = state.data.summary_kpis;
    const badge = document.getElementById("loss-limit-badge");
    if (k.entries_halted) {
      badge.textContent = "全线熔断";
      badge.className = "badge badge-loss";
    } else if (k.options_entries_halted) {
      badge.textContent = "期权降档关停";
      badge.className = "badge badge-warn";
    } else if (k.operational_entries_halted) {
      badge.textContent = "休市/暂停";
      badge.className = "badge badge-warn";
    } else {
      badge.textContent = "正常 OK";
      badge.className = "badge badge-gain";
    }

    const dailyLossUsed = Math.max(0, -(k.daily_pnl_pct || 0));
    const weeklyLossUsed = Math.max(0, -(k.weekly_pnl_pct || 0));
    const dailyPctBar = Math.min(100, (dailyLossUsed / k.daily_loss_limit_pct) * 100);
    const weeklyPctBar = Math.min(100, (weeklyLossUsed / k.weekly_loss_limit_pct) * 100);

    const dailyFillClass = dailyPctBar >= 100 ? "loss" : dailyPctBar >= 60 ? "warn" : "gain";
    const weeklyFillClass = weeklyPctBar >= 100 ? "loss" : weeklyPctBar >= 60 ? "warn" : "gain";

    document.getElementById("loss-limit-body").innerHTML = `
      <div class="meter-block">
        <div class="meter-head">
          <span class="meter-label">当日 MTM 盈亏 vs -${fmtPct(k.daily_loss_limit_pct, false, 0)} 停买 / -${fmtPct(k.daily_option_derisk_pct || 0.10, false, 0)} 强平</span>
          <span class="meter-val" style="color:var(--${(k.daily_realized_usd || 0) < 0 ? "loss" : "gain"})">
            ${fmtUsd(k.daily_realized_usd || 0, true)} (${fmtPct(k.daily_pnl_pct || 0, true)})
          </span>
        </div>
        <div class="meter-track">
          <div class="meter-fill ${dailyFillClass}" style="width:${Math.max(dailyPctBar, 2)}%"></div>
        </div>
        <div class="meter-foot">
          <span>已用日亏损额度 ${dailyPctBar.toFixed(1)}%</span>
          <span>距停买缓冲 ${fmtPct(k.daily_loss_limit_pct - dailyLossUsed, false, 2)}</span>
        </div>
      </div>

      <div class="meter-block">
        <div class="meter-head">
          <span class="meter-label">本周 MTM 盈亏 vs -${fmtPct(k.weekly_option_degrade_pct || 0.06, false, 0)} 关期权 / -${fmtPct(k.weekly_loss_limit_pct, false, 0)} 全停</span>
          <span class="meter-val" style="color:var(--${(k.weekly_realized_usd || 0) < 0 ? "loss" : "gain"})">
            ${fmtUsd(k.weekly_realized_usd || 0, true)} (${fmtPct(k.weekly_pnl_pct || 0, true)})
          </span>
        </div>
        <div class="meter-track">
          <div class="meter-fill ${weeklyFillClass}" style="width:${Math.max(weeklyPctBar, 2)}%"></div>
        </div>
        <div class="meter-foot">
          <span>已用周亏损额度 ${weeklyPctBar.toFixed(1)}%</span>
          <span>距全停缓冲 ${fmtPct(k.weekly_loss_limit_pct - weeklyLossUsed, false, 2)}</span>
        </div>
      </div>
    `;
  }

  function renderAllocationCard() {
    const k = state.data.summary_kpis;
    const eqPct = (k.equity_alloc_pct || 0) * 100;
    const optPct = (k.option_alloc_pct || 0) * 100;
    const cashPct = (k.cash_alloc_pct || 0) * 100;
    const maxInvPct = (1 - (k.min_cash_buffer_pct || 0.1)) * 100;
    const totalSlots = k.held_total_slots ?? k.held_positions_count;

    document.getElementById("allocation-body").innerHTML = `
      <div>
        <div class="meter-head" style="margin-bottom:6px;">
          <span class="meter-label">正股 ${eqPct.toFixed(1)}%${optPct > 0 ? ` · 期权 ${optPct.toFixed(1)}%` : ""} / 现金 ${cashPct.toFixed(1)}%</span>
          <span class="mono-meta">现金底线 ≥ ${Math.round((k.min_cash_buffer_pct || 0.1) * 100)}%</span>
        </div>
        <div class="alloc-bar">
          <div class="alloc-seg-eq" style="width:${eqPct.toFixed(1)}%"></div>
          ${optPct > 0 ? `<div style="width:${optPct.toFixed(1)}%;background:#7c3aed;height:100%;"></div>` : ""}
          <div class="alloc-seg-cash" style="width:${cashPct.toFixed(1)}%"></div>
          <div class="alloc-floor-mark" style="left:${maxInvPct.toFixed(1)}%" title="最高持仓上限（保留现金缓冲）"></div>
        </div>
      </div>

      <div class="mini-stats-row">
        <div class="mini-stat">
          <div class="mini-stat-label">正股 / 期权市值</div>
          <div class="mini-stat-val">${fmtUsd(k.equity_value)} / ${fmtUsd(k.option_value || 0)}</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-label">可用现金余额</div>
          <div class="mini-stat-val">${fmtUsd(k.cash_value)}</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-label">并发总槽位 (股+期)</div>
          <div class="mini-stat-val">${totalSlots} / ${k.max_concurrent_positions}</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-label">MCP 异常天数</div>
          <div class="mini-stat-val">${k.data_failure_days} 天</div>
        </div>
      </div>
    `;
  }

  function renderHeldPositions() {
    const eqList = state.data.held_positions || [];
    const optList = state.data.held_options || [];
    const k = state.data.summary_kpis;
    const totalCount = eqList.length + optList.length;
    document.getElementById("held-count-meta").textContent =
      `正股 ${eqList.length} · 期权 ${optList.length}（合计 ${totalCount} / ${k.max_concurrent_positions} 槽位）`;

    const grid = document.getElementById("held-positions-grid");
    if (!totalCount) {
      grid.innerHTML = `<div class="card empty-state">当前空仓（100% 现金）</div>`;
      return;
    }

    const tpRules = (state.data.rules_summary && state.data.rules_summary.take_profit_tiers) || [];
    const tpDesc = tpRules.length
      ? tpRules.map((t) => `+${Math.round(t.gain_pct * 100)}%(卖${Math.round(t.sell_fraction_of_position * 100)}%)`).join(" / ")
      : "三档分批止盈";

    const optCards = optList.map((o) => {
      const gainCls = (o.gain_pct || 0) >= 0 ? "gain" : "loss";
      const dteCls = (o.dte ?? 99) <= 10 ? "badge-loss" : (o.dte ?? 99) <= 18 ? "badge-warn" : "badge-accent";
      return `
        <article class="pos-card">
          <div class="pos-top">
            <div>
              <div class="pos-symbol">${escapeHtml(o.symbol)} <span style="font-size:13px;font-weight:600;color:var(--ink-secondary)">$${fmtNum(o.strike_price, 2)} ${escapeHtml((o.option_type || "").toUpperCase())}</span></div>
              <div class="pos-badges">
                ${optionTypeBadge(o.option_type)}
                <span class="badge ${dteCls}" data-tip="剩余到期日（DTE ≤ 7 天将强制清仓）">DTE ${o.dte ?? "--"} 天</span>
                ${o.ratchet_tier ? `<span class="badge badge-gain" data-tip="单张虚拟棘轮已激活，锁死止盈底线防止盈利回吐">棘轮 ${escapeHtml(o.ratchet_tier)}</span>` : ""}
              </div>
            </div>
            <div class="pos-price-block">
              <div class="pos-price">${fmtUsd(o.eval_price)}</div>
              <div class="pos-pnl" style="color:var(--${gainCls})">
                ${fmtPct(o.gain_pct, true)} (${fmtUsd(o.unrealized_pnl_usd, true)})
              </div>
              <div class="mono-meta">成本 ${fmtUsd(o.average_cost)} · ${o.contracts} 张</div>
            </div>
          </div>

          <div class="pos-metrics">
            <div>
              <div class="pos-metric-label">到期日 / 市值</div>
              <div class="pos-metric-val">${escapeHtml(o.expiration_date)} / ${fmtUsd(o.current_value_usd)}</div>
            </div>
            <div>
              <div class="pos-metric-label">硬止损线</div>
              <div class="pos-metric-val">${fmtUsd(o.hard_stop_price)} (-${fmtPct(o.effective_stop_pct, false, 1)})</div>
            </div>
            <div>
              <div class="pos-metric-label">虚拟棘轮底线 / 峰值</div>
              <div class="pos-metric-val">${o.ratchet_floor ? fmtUsd(o.ratchet_floor) : "待激活"} / ${fmtUsd(o.peak_price)}</div>
            </div>
          </div>
          ${o.days_to_earnings !== null && o.days_to_earnings !== undefined ? `<div class="mono-meta">距下次财报 ${o.days_to_earnings} 天（T-2 自动强平）</div>` : ""}
        </article>
      `;
    });

    const eqCards = eqList.map((p) => {
      const gainCls = (p.gain_pct || 0) >= 0 ? "gain" : "loss";
      const flagsHtml = (p.risk_flags || []).map((f) => riskFlagBadge(f)).join("");
      const tiersHtml = (p.tiers_status || [])
        .map(
          (t) =>
            `<span class="tp-chip ${t.fired ? "fired" : ""}">+${Math.round(t.gain_pct * 100)}% ${t.fired ? "已止盈" : "待触发"}</span>`
        )
        .join("");

      let stopSummary = "盈利中（止损未触发计算）";
      let stopFillPct = 0;
      let stopBarCls = "gain";
      if (p.stop_pct_used) {
        const dd = Math.max(0, p.drawdown_pct || 0);
        stopFillPct = Math.min(100, (dd / p.stop_pct_used) * 100);
        stopBarCls = stopFillPct >= 75 ? "loss" : stopFillPct >= 40 ? "warn" : "accent";
        const floorTag = p.breakeven_floor_applied ? " · 保本垫已锁" : "";
        stopSummary = `回撤 ${fmtPct(dd)} / 波动止损 ${fmtPct(p.stop_pct_used)} (止损价约 ${fmtUsd(p.stop_price)}${floorTag})`;
      }

      const ctEnabled = state.data.rules_summary && state.data.rules_summary.conviction_trim && state.data.rules_summary.conviction_trim.enabled;
      const trimLabel = ctEnabled
        ? `${p.consecutive_overweight_cycles || 0} / ${p.min_overweight_cycles || 3} 周期`
        : "已关闭 (v3)";
      const sourcesHtml = (p.sources || [])
        .map((s) => {
          const parsed = parseSourceEntry(s);
          if (!parsed || !parsed.url) return "";
          return `<a class="source-link" href="${escapeHtml(parsed.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(parsed.label)} ↗</a>`;
        })
        .join("");

      return `
        <article class="pos-card">
          <div class="pos-top">
            <div>
              <div class="pos-symbol">${escapeHtml(p.symbol)}</div>
              <div class="pos-badges">
                ${convictionBadge(p.conviction)}
                ${p.indicative_only ? `<span class="badge badge-warn">休市参考价</span>` : ""}
                ${flagsHtml}
              </div>
            </div>
            <div class="pos-price-block">
              <div class="pos-price">${fmtUsd(p.current_price)}</div>
              <div class="pos-pnl" style="color:var(--${gainCls})">
                ${fmtPct(p.gain_pct, true)} (${fmtUsd(p.est_unrealized_pnl_usd, true)})
              </div>
              <div class="mono-meta">成本 ${fmtUsd(p.entry_price)}</div>
            </div>
          </div>

          <div class="pos-metrics">
            <div>
              <div class="pos-metric-label">持仓市值 / 目标</div>
              <div class="pos-metric-val">${fmtUsd(p.current_position_value)} / ${fmtUsd(p.target_size)}</div>
            </div>
            <div>
              <div class="pos-metric-label">估算股数</div>
              <div class="pos-metric-val">${p.est_shares ? fmtNum(p.est_shares, 4) : "--"}</div>
            </div>
            <div>
              <div class="pos-metric-label">Conviction Trim</div>
              <div class="pos-metric-val">${escapeHtml(trimLabel)}</div>
            </div>
          </div>

          <div class="meter-block">
            <div class="meter-head">
              <span class="meter-label">止损安全垫 (${p.stop_reference_basis === "trailing_high" ? "追踪高点" : "成本基准"})</span>
              <span class="mono-meta">${escapeHtml(stopSummary)}</span>
            </div>
            <div class="meter-track">
              <div class="meter-fill ${stopBarCls}" style="width:${Math.max(stopFillPct, p.stop_pct_used ? 3 : 0)}%"></div>
            </div>
          </div>

          <div>
            <div class="meter-label" style="margin-bottom:6px;">分批止盈档位（${escapeHtml(tpDesc)}）</div>
            <div class="tp-tiers">${tiersHtml || `<span class="mono-meta">--</span>`}</div>
          </div>

          ${
            p.thesis
              ? `<details class="pos-thesis-details">
                  <summary>展开最新 Phase A 研判与证伪条件</summary>
                  <p class="pos-thesis-text">${escapeHtml(p.thesis)}</p>
                  ${p.invalidation ? `<p class="pos-invalidation"><strong>证伪条件：</strong>${escapeHtml(p.invalidation)}</p>` : ""}
                  ${sourcesHtml ? `<div class="source-links">${sourcesHtml}</div>` : ""}
                </details>`
              : ""
          }
        </article>
      `;
    });

    grid.innerHTML = optCards.concat(eqCards).join("");
  }

  function renderOrdersTable(containerId, ordersList) {
    const wrap = document.getElementById(containerId);
    if (!ordersList || !ordersList.length) {
      wrap.innerHTML = `<div class="empty-state">暂无成交记录</div>`;
      return;
    }
    const rows = ordersList
      .map((o) => {
        const sideHtml = sideBadge(o.side);
        const isOpt = o.asset_class === "option";
        const symLabel = isOpt
          ? `${escapeHtml(o.symbol)} <span class="badge badge-accent" style="margin-left:4px;">${escapeHtml((o.option_type || "").toUpperCase())} $${fmtNum(o.strike_price, 1)} ${(o.expiration_date || "").slice(5)}</span>`
          : escapeHtml(o.symbol);
        const qtyLabel = o.fill_quantity
          ? isOpt
            ? `${Math.round(o.fill_quantity)} 张`
            : fmtNum(o.fill_quantity, 4)
          : "--";
        const pnlText =
          o.realized_pnl_usd !== null && o.realized_pnl_usd !== undefined
            ? `<span style="color:var(--${o.realized_pnl_usd >= 0 ? "gain" : "loss"});font-weight:600">${fmtUsd(o.realized_pnl_usd, true)}</span>`
            : `<span class="mono-meta">--</span>`;
        const stateNote = o.reconciled_date
          ? `${escapeHtml(o.order_state || "filled")} <span class="mono-meta">(${escapeHtml(o.reconciled_date)}对账)</span>`
          : escapeHtml(o.order_state || "--");

        return `
          <tr>
            <td class="mono">${escapeHtml(o.date)}${o.session_id ? ` <span class="mono-meta">${escapeHtml(o.session_id)}</span>` : ""}</td>
            <td class="mono" style="font-weight:700">${symLabel}</td>
            <td>${sideHtml}</td>
            <td><span class="badge badge-neutral">${escapeHtml(reasonLabel(o.reason))}</span></td>
            <td class="num-col">${fmtUsd(o.dollar_amount)}</td>
            <td class="num-col">${o.fill_price ? fmtUsd(o.fill_price) : "--"}</td>
            <td class="num-col">${qtyLabel}</td>
            <td class="num-col">${pnlText}</td>
            <td>${stateNote}</td>
          </tr>
        `;
      })
      .join("");

    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>日期 / 时段</th>
            <th>标的 / 合约</th>
            <th>方向</th>
            <th>触发类型</th>
            <th class="num-col">金额</th>
            <th class="num-col">成交价</th>
            <th class="num-col">数量</th>
            <th class="num-col">已实现盈亏</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  // ==================== Tab 2: Daily Decisions ====================
  function getFilteredCycles() {
    const q = state.symbolQuery;
    return state.data.daily_cycles.filter((c) => {
      if (state.dateFilter === "orders") {
        if (!c.phase_b || !c.phase_b.orders || !c.phase_b.orders.length) return false;
      } else if (state.dateFilter === "blocked") {
        if (!c.phase_b || !c.phase_b.risk_checks.some((r) => !r.passed)) return false;
      } else if (state.dateFilter === "failure") {
        if (!c.phase_b || !c.phase_b.failures.length) return false;
      }

      if (q) {
        const syms = new Set();
        if (c.phase_a) {
          c.phase_a.screened.forEach((s) => syms.add((s.symbol || "").toUpperCase()));
          c.phase_a.theses.forEach((t) => syms.add((t.symbol || "").toUpperCase()));
        }
        if (c.phase_b) {
          c.phase_b.risk_checks.forEach((r) => syms.add((r.symbol || "").toUpperCase()));
          c.phase_b.orders.forEach((o) => syms.add((o.symbol || "").toUpperCase()));
          c.phase_b.stop_loss.forEach((s) => syms.add((s.symbol || "").toUpperCase()));
        }
        const match = Array.from(syms).some((s) => s.includes(q));
        if (!match) return false;
      }
      return true;
    });
  }

  function renderDateRail() {
    const list = getFilteredCycles();
    const container = document.getElementById("date-list");
    if (!list.length) {
      container.innerHTML = `<div class="empty-state">没有匹配的交易日期</div>`;
      return;
    }

    if (!list.some((c) => c.date === state.selectedDate)) {
      state.selectedDate = list[0].date;
    }

    container.innerHTML = list
      .map((c) => {
        const active = c.date === state.selectedDate ? "active" : "";
        const tags = [];
        if (c.has_phase_a) tags.push(`<span class="tiny-tag pa">A:${c.phase_a.counts.total_screened}</span>`);
        if (c.has_phase_b) tags.push(`<span class="tiny-tag">B:${c.phase_b.risk_checks.length}审</span>`);
        if (c.phase_b && c.phase_b.orders.length)
          tags.push(`<span class="tiny-tag order">${c.phase_b.orders.length}成交</span>`);
        if (c.phase_b && c.phase_b.failures.length)
          tags.push(`<span class="tiny-tag fail">异常</span>`);

        const ts = c.phase_b && c.phase_b.timestamp ? c.phase_b.timestamp.slice(0, 5) : "";
        return `
          <button type="button" class="date-item ${active}" data-date="${escapeHtml(c.date)}">
            <div class="date-item-top">
              <span>${escapeHtml(c.date)}</span>
              <span class="mono-meta">${escapeHtml(ts)}</span>
            </div>
            <div class="date-item-tags">${tags.join("")}</div>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".date-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDate = btn.dataset.date;
        renderDateRail();
        renderSelectedDay();
      });
    });
  }

  function renderSelectedDay() {
    const pane = document.getElementById("day-detail-pane");
    const cycle = state.data.daily_cycles.find((c) => c.date === state.selectedDate);
    if (!cycle) {
      pane.innerHTML = `<div class="card empty-state">请选择左侧日期查看当日 Phase A / B 决策</div>`;
      return;
    }

    const parts = [];

    // Phase B Section
    if (cycle.phase_b) {
      const pb = cycle.phase_b;
      const lc = pb.loss_limit_check || {};
      const failHtml = pb.failures.length
        ? pb.failures
            .map(
              (f) =>
                `<div class="alert-banner loss" style="margin-bottom:12px;"><div><strong>数据刷新异常：</strong>${escapeHtml(f.reason || f.detail || f.notes || f.action || "未知原因")}</div></div>`
            )
            .join("")
        : "";

      // Sell checks summary table (equities + options)
      let sellHtml = "";
      if (pb.stop_loss.length) {
        const tpMap = Object.fromEntries(pb.take_profit.map((t) => [t.symbol, t]));
        const ctMap = Object.fromEntries(pb.conviction_trim.map((t) => [t.symbol, t]));
        const rows = pb.stop_loss
          .map((sl) => {
            const tp = tpMap[sl.symbol] || {};
            const ct = ctMap[sl.symbol] || {};
            return `
              <tr>
                <td class="mono" style="font-weight:700">${escapeHtml(sl.symbol)}</td>
                <td class="num-col">${fmtUsd(sl.entry_price)} → ${fmtUsd(sl.current_price)}</td>
                <td class="num-col" style="color:var(--${(tp.gain_pct || 0) >= 0 ? "gain" : "loss"})">${fmtPct(tp.gain_pct, true)}</td>
                <td>${sl.triggered ? `<span class="badge badge-loss">触发止损</span>` : `<span class="mono-meta">${sl.stop_pct_used ? `止损线 ${fmtPct(sl.stop_pct_used)}` : "盈利持仓"}</span>`}</td>
                <td>${tp.triggered ? `<span class="badge badge-gain">触发止盈</span>` : `<span class="mono-meta">未触发</span>`}</td>
                <td>${ct.triggered ? `<span class="badge badge-warn">触发减仓 ${fmtUsd(ct.trim_dollar_amount)}</span>` : `<span class="mono-meta">${ct.action === "skip_no_fresh_quote" ? "休市跳过" : ct.consecutive_cycles !== undefined ? `计数 ${ct.consecutive_cycles}` : "v3 已关闭"}</span>`}</td>
              </tr>
            `;
          })
          .join("");
        sellHtml += `
          <div style="margin-bottom:16px;">
            <h3 class="card-title" style="font-size:13.5px;margin-bottom:8px;">正股持仓卖端检查（止损 / 止盈）</h3>
            <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--radius-md);">
              <table class="data-table">
                <thead>
                  <tr><th>标的</th><th class="num-col">成本 → 现价</th><th class="num-col">盈亏</th><th>止损</th><th>止盈</th><th>Conviction Trim</th></tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
      }

      if (pb.option_risk && pb.option_risk.length) {
        const optRows = pb.option_risk
          .map(
            (op) => `
            <tr>
              <td class="mono" style="font-weight:700">${escapeHtml(op.symbol)} ${escapeHtml((op.option_type || "").toUpperCase())} $${fmtNum(op.strike_price, 1)} <span class="mono-meta">${escapeHtml((op.expiration_date || "").slice(5))}</span></td>
              <td class="mono">${op.session_id || "--"}</td>
              <td class="num-col">${op.dte ?? "--"} 天</td>
              <td class="num-col">${fmtUsd(op.average_cost)} → ${fmtUsd(op.eval_price)}</td>
              <td class="num-col" style="color:var(--${(op.gain_pct || 0) >= 0 ? "gain" : "loss"})">${fmtPct(op.gain_pct, true)}</td>
              <td>${op.ratchet_floor ? `棘轮 ${fmtUsd(op.ratchet_floor)}` : `硬止损 ${fmtUsd(op.hard_stop_price)}`}</td>
              <td>${op.triggered ? `<span class="badge badge-loss">${escapeHtml(reasonLabel(op.trigger_reason))}</span>` : `<span class="mono-meta">持有监控</span>`}</td>
            </tr>
          `
          )
          .join("");
        sellHtml += `
          <div style="margin-bottom:16px;">
            <h3 class="card-title" style="font-size:13.5px;margin-bottom:8px;">单腿期权持仓风控（DTE / 财报 / 硬止损 / 虚拟棘轮）</h3>
            <div class="table-wrap" style="border:1px solid var(--border);border-radius:var(--radius-md);">
              <table class="data-table">
                <thead>
                  <tr><th>合约</th><th>时段</th><th class="num-col">DTE</th><th class="num-col">成本 → 估值</th><th class="num-col">盈亏</th><th>保护线</th><th>状态</th></tr>
                </thead>
                <tbody>${optRows}</tbody>
              </table>
            </div>
          </div>
        `;
      }

      // Buy-side risk checks
      const rcHtml = pb.risk_checks.length
        ? pb.risk_checks
            .map((rc) => {
              const gateChips = [];
              if (rc.entry_price_gap) {
                gateChips.push(
                  `<span class="gate-chip ${rc.entry_price_gap.blocked ? "block" : "pass"}">跳空 ${fmtPct(rc.entry_price_gap.gap_pct, true)}</span>`
                );
              }
              if (rc.entry_extension) {
                gateChips.push(
                  `<span class="gate-chip ${rc.entry_extension.blocked ? "block" : "pass"}">20日乖离 ${fmtPct(rc.entry_extension.extension_pct, true)}</span>`
                );
              }
              if (rc.wash_sale_avoidance) {
                gateChips.push(
                  `<span class="gate-chip ${rc.wash_sale_avoidance.blocked ? "block" : "pass"}">洗售 ${rc.wash_sale_avoidance.blocked ? "拦截" : "通过"}</span>`
                );
              }
              if (rc.sell_reentry_lock) {
                gateChips.push(
                  `<span class="gate-chip ${rc.sell_reentry_lock.blocked ? "block" : "pass"}">冷却锁 ${rc.sell_reentry_lock.blocked ? "锁定" : "无"}</span>`
                );
              }

              const reasonsHtml = rc.reasons.length
                ? `<ul class="reason-list">${rc.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
                : "";
              let approvedNote = "";
              if (rc.passed) {
                if (rc.asset_class === "option" && rc.selected_contract) {
                  const sc = rc.selected_contract;
                  approvedNote = `<div style="font-size:12.5px;color:var(--gain);font-weight:600;margin-top:4px;">获批期权：${escapeHtml((sc.option_type || "").toUpperCase())} $${fmtNum(sc.strike_price, 1)} (${escapeHtml(sc.expiration_date)}, ${sc.dte}DTE, Δ=${sc.abs_delta}) × ${sc.contracts} 张 · Limit ${fmtUsd(sc.limit_price_initial)}</div>`;
                } else {
                  approvedNote = `<div style="font-size:12.5px;color:var(--gain);font-weight:600;margin-top:4px;">获批下单金额 ${fmtUsd(rc.dollar_amount)}${rc.partial_cash_fill ? "（剩余现金缩容成交）" : ""} · 交易后现金缓冲 ${fmtPct(rc.cash_buffer_after_pct, false, 1)}</div>`;
                }
              }

              return `
                <div class="decision-item">
                  <div class="decision-item-head">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong class="mono" style="font-size:15px;">${escapeHtml(rc.symbol)}</strong>
                      ${rc.session_id ? `<span class="badge badge-neutral">${escapeHtml(rc.session_id)}</span>` : ""}
                      ${rc.asset_class === "option" ? `<span class="badge badge-accent">期权评估</span>` : ""}
                      ${approvalBadge(rc.passed, rc.soft_retryable)}
                      ${convictionBadge(rc.conviction)}
                      <span class="badge badge-neutral" data-tip="${rc.group === "held" ? "已持有标的的加仓评估（不占用新持仓槽位）" : "未持有标的的新开仓评估（需占用一个并发持仓槽位）"}">${rc.group === "held" ? "加仓评估" : "新开仓"}</span>
                      ${rc.fallback_to_equity ? `<span class="badge badge-accent">已回退碎股</span>` : ""}
                      ${rc.quote_ask ? `<span class="mono-meta">卖一价 ${fmtUsd(rc.quote_ask)}</span>` : ""}
                    </div>
                    <span class="mono-meta">提案日 ${escapeHtml(rc.proposal_date || "--")}</span>
                  </div>
                  ${gateChips.length ? `<div class="gate-chips">${gateChips.join("")}</div>` : ""}
                  ${approvedNote}
                  ${reasonsHtml}
                  ${rc.gap_recheck ? `<p class="pos-invalidation"><strong>跳空复核：</strong>${escapeHtml(rc.gap_recheck)}</p>` : ""}
                </div>
              `;
            })
            .join("")
        : `<div class="empty-state" style="padding:14px;">当日无新的买入候选评估（可能因幂等跳过或无新提案）</div>`;

      // Orders executed that day
      const ordersHtml = pb.orders.length
        ? `<div style="margin-top:16px;">
            <h3 class="card-title" style="font-size:13.5px;margin-bottom:8px;">当日提交订单</h3>
            <div class="decision-card-list">
              ${pb.orders
                .map(
                  (o) => `
                  <div class="decision-item" style="background:var(--surface);">
                    <div class="decision-item-head" style="margin-bottom:4px;">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <strong class="mono">${escapeHtml(o.symbol)}</strong>
                        ${o.session_id ? `<span class="badge badge-neutral">${escapeHtml(o.session_id)}</span>` : ""}
                        ${o.asset_class === "option" ? optionTypeBadge(o.option_type) : ""}
                        ${sideBadge(o.side)}
                        <span class="badge badge-neutral">${escapeHtml(reasonLabel(o.reason))}</span>
                      </div>
                      <span class="mono">${fmtUsd(o.dollar_amount)} @ ${o.fill_price ? fmtUsd(o.fill_price) : "待成交"}</span>
                    </div>
                    ${o.notes ? `<div class="mono-meta">${escapeHtml(o.notes)}</div>` : ""}
                  </div>
                `
                )
                .join("")}
            </div>
          </div>`
        : "";

      const sessTag = pb.sessions && pb.sessions.length ? ` · 时段 ${pb.sessions.join(" / ")}` : "";
      parts.push(`
        <article class="card">
          <div class="phase-banner">
            <div>
              <h2 class="card-title">Phase B — 复核、风控与执行（${escapeHtml(cycle.date)}）</h2>
              <p class="card-subtitle">末次运行 ${escapeHtml(pb.timestamp || "--")} CT${escapeHtml(sessTag)} · 状态 ${escapeHtml(pb.status || "normal")}</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${lc.total_value ? `<span class="badge badge-neutral">净值 ${fmtUsd(lc.total_value)}</span>` : ""}
              ${lc.options_entries_halted && !lc.entries_halted ? `<span class="badge badge-warn">周亏关期权</span>` : ""}
              <span class="badge ${lc.entries_halted ? "badge-loss" : "badge-gain"}" data-tip="按全账户股+期 MTM 亏损相对净投入本金核算。">${lc.entries_halted ? "熔断停买" : "MTM 红线 OK"}</span>
            </div>
          </div>
          ${failHtml}
          ${sellHtml}
          <div>
            <h3 class="card-title" style="font-size:13.5px;margin-bottom:8px;">买端门控与仓位审批（${pb.risk_checks.length} 条）</h3>
            <div class="decision-card-list">${rcHtml}</div>
          </div>
          ${ordersHtml}
        </article>
      `);
    }

    // Phase A Section
    if (cycle.phase_a) {
      const pa = cycle.phase_a;
      const c = pa.counts;
      const thesesHtml = pa.theses.length
        ? pa.theses
            .map((t) => {
              const flags = (t.risk_flags || []).map((f) => riskFlagBadge(f)).join("");
              const trendTag =
                t.trend_regime === "bull"
                  ? `<span class="badge badge-gain">100MA 多头</span>`
                  : t.trend_regime === "bear"
                  ? `<span class="badge badge-warn">100MA 空头</span>`
                  : "";
              const earnTag = t.next_earnings_date
                ? `<span class="mono-meta">· 财报 ${escapeHtml(t.next_earnings_date)}</span>`
                : "";
              const links = (t.sources || [])
                .map((s) => {
                  const p = parseSourceEntry(s);
                  return p && p.url
                    ? `<a class="source-link" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.label)} ↗</a>`
                    : "";
                })
                .join("");
              return `
                <div class="decision-item">
                  <div class="decision-item-head">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong class="mono" style="font-size:15px;">${escapeHtml(t.symbol)}</strong>
                      ${directionBadge(t.direction)}
                      ${convictionBadge(t.conviction)}
                      ${trendTag}
                      ${flags}
                    </div>
                    <span class="mono-meta">${t.current_price ? `参考价 ${fmtUsd(t.current_price)}` : ""} ${t.pct_below_52wk_high !== null && t.pct_below_52wk_high !== undefined ? `· 距52周高点 -${fmtPct(t.pct_below_52wk_high, false, 1)}` : ""} ${earnTag}</span>
                  </div>
                  <p class="pos-thesis-text" style="margin-top:4px;">${escapeHtml(t.thesis)}</p>
                  ${t.invalidation ? `<p class="pos-invalidation"><strong>证伪条件：</strong>${escapeHtml(t.invalidation)}</p>` : ""}
                  ${links ? `<div class="source-links">${links}</div>` : ""}
                </div>
              `;
            })
            .join("")
        : `<div class="empty-state" style="padding:14px;">当日无 Thesis 产出</div>`;

      const screenedRows = pa.screened
        .map(
          (s) => `
          <tr>
            <td class="mono" style="font-weight:700">${escapeHtml(s.symbol)}</td>
            <td>${sourceBadge(s.source)}</td>
            <td><span class="badge ${s.passed_filters ? "badge-gain" : "badge-loss"}">${s.passed_filters ? "通过" : "淘汰"}</span></td>
            <td class="num-col">${fmtCap(s.market_cap)}</td>
            <td class="num-col">${fmtVol(s.avg_volume)}</td>
            <td style="font-size:12px;color:var(--ink-secondary)">${escapeHtml(s.signal_check && s.signal_check !== "none" ? s.signal_check : s.reason || "--")}</td>
          </tr>
        `
        )
        .join("");

      parts.push(`
        <article class="card">
          <div class="phase-banner">
            <div>
              <h2 class="card-title">Phase A — 晚间初筛与研判（${escapeHtml(pa.date)}）</h2>
              <p class="card-subtitle">运行时间 ${escapeHtml(pa.timestamp || "--")} CT · 提交快照 ${escapeHtml(pa.source_ref || "")}</p>
            </div>
          </div>

          <div class="funnel-strip">
            <div class="funnel-box"><div class="funnel-num">${c.total_screened}</div><div class="funnel-label">初筛标的</div></div>
            <div class="funnel-box"><div class="funnel-num">${c.rejected}</div><div class="funnel-label">硬过滤淘汰</div></div>
            <div class="funnel-box"><div class="funnel-num">${c.no_signal}</div><div class="funnel-label">无信号跳过</div></div>
            <div class="funnel-box"><div class="funnel-num">${c.avoid}</div><div class="funnel-label">观望 Avoid</div></div>
            <div class="funnel-box"><div class="funnel-num" style="color:var(--gain)">${c.long}</div><div class="funnel-label">看多 Long</div></div>
            ${c.short ? `<div class="funnel-box"><div class="funnel-num" style="color:var(--loss)">${c.short}</div><div class="funnel-label">看空 Short</div></div>` : ""}
          </div>

          <h3 class="card-title" style="font-size:13.5px;margin-bottom:8px;">研判结论（${pa.theses.length} 份 Thesis）</h3>
          <div class="decision-card-list" style="margin-bottom:16px;">${thesesHtml}</div>

          <details class="pos-thesis-details">
            <summary>查看当日完整初筛明细（${pa.screened.length} 只标的）</summary>
            <div class="table-wrap" style="margin-top:10px;border:1px solid var(--border);border-radius:var(--radius-md);">
              <table class="data-table">
                <thead>
                  <tr><th>标的</th><th>来源</th><th>过滤</th><th class="num-col">市值</th><th class="num-col">均量</th><th>信号 / 淘汰原因</th></tr>
                </thead>
                <tbody>${screenedRows}</tbody>
              </table>
            </div>
          </details>
        </article>
      `);
    }

    pane.innerHTML = parts.join("");
  }

  // ==================== Tab 3: Analytics, Ops & Rules ====================
  function renderRejectionChart() {
    const stats = state.data.rejection_stats || [];
    const el = document.getElementById("rejection-chart");
    if (!stats.length) {
      el.innerHTML = `<div class="empty-state">暂无拦截记录</div>`;
      return;
    }
    const maxCount = Math.max(...stats.map((s) => s.count), 1);
    const total = stats.reduce((acc, s) => acc + s.count, 0);
    document.getElementById("rejection-subtitle").textContent =
      `共统计 ${total} 次买入未通过（按主拦截原因归类）`;

    el.innerHTML = stats
      .map((s) => {
        const w = (s.count / maxCount) * 100;
        return `
          <div class="bar-row">
            <div class="bar-row-head">
              <span>${escapeHtml(s.label)}</span>
              <span class="mono">${s.count} 次 (${((s.count / total) * 100).toFixed(0)}%)</span>
            </div>
            <div class="meter-track">
              <div class="meter-fill accent" style="width:${w.toFixed(1)}%"></div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderOpsHealth() {
    const ops = state.data.ops_health || { failure_dates: [], run_times: [] };
    const el = document.getElementById("ops-health-body");

    // Map 08:00 (480) to 24:00 (1440)
    const minM = 480;
    const maxM = 1440;

    const recentRuns = ops.run_times.slice(0, 16);
    const driftHtml = recentRuns
      .map((r) => {
        const clamped = Math.max(minM, Math.min(maxM, r.minutes_from_midnight));
        const pct = ((clamped - minM) / (maxM - minM)) * 100;
        const tMin = r.target_minutes || 515;
        const targetPct = ((Math.max(minM, Math.min(maxM, tMin)) - minM) / (maxM - minM)) * 100;
        const drift = r.drift_minutes ?? r.drift_minutes_from_0835 ?? 0;
        const late = Math.abs(drift) > 90;
        const color = r.has_failure ? "#b91c1c" : late ? "#b45309" : "#15803d";
        const sid = r.session_id && r.session_id !== "B" ? ` ${r.session_id}` : "";
        return `
          <div class="drift-row">
            <span>${escapeHtml(r.date)}${escapeHtml(sid)}</span>
            <span>${escapeHtml(r.timestamp.slice(0, 5))} CT</span>
            <div class="drift-track">
              <div class="drift-target" style="left:${targetPct.toFixed(1)}%" title="该时段计划时间"></div>
              <div class="drift-dot" style="left:${pct.toFixed(1)}%;background:${color}" title="${escapeHtml(r.timestamp)} CT (漂移 ${drift >= 0 ? "+" : ""}${drift}m)"></div>
            </div>
          </div>
        `;
      })
      .join("");

    const failSummary = ops.failure_dates.length
      ? `<div class="mono-meta">近 ${ops.failure_dates.length} 天发生过 MCP/行情数据异常：${ops.failure_dates
          .slice(0, 6)
          .map((f) => escapeHtml(f.date))
          .join("、")}${ops.failure_dates.length > 6 ? " 等" : ""}</div>`
      : `<div class="mono-meta" style="color:var(--gain)">近期无数据刷新异常</div>`;

    el.innerHTML = `
      ${failSummary}
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ink-muted);font-family:var(--font-mono);">
        <span>08:00 CT（绿线=计划时刻）</span>
        <span>15:00 收盘</span>
        <span>24:00</span>
      </div>
      <div class="drift-grid">${driftHtml}</div>
    `;
  }

  function toggleBadge(enabled, onText = "已开启", offText = "已关闭") {
    return enabled
      ? `<span class="badge badge-gain">${escapeHtml(onText)}</span>`
      : `<span class="badge badge-neutral">${escapeHtml(offText)}</span>`;
  }

  function renderRulesGrid() {
    const r = state.data.rules_summary || {};
    const ps = r.position_sizing || {};
    const sl = r.stop_loss || {};
    const ct = r.conviction_trim || {};
    const srl = r.sell_reentry_lock || {};
    const ll = r.loss_limits || {};
    const ee = r.entry_extension || {};
    const ws = r.wash_sale_avoidance || {};
    const sig = r.signal_thresholds || {};
    const cad = r.cadence || {};
    const opt = r.options || {};
    const optGate = opt.contract_gate || {};
    const optExit = opt.exit_risk || {};
    const optSleeve = opt.sleeve_limits || {};
    const tiers = r.conviction_sizing_tiers || { high: 0.35, medium: 0.25, low: 0.12 };
    const cooldownMap = srl.cooldown_trading_days_by_reason || {};

    // 1. Strategy Pipeline Architecture Card (BoxTrade v3)
    document.getElementById("strategy-pipeline-card").innerHTML = `
      <article class="card">
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <h2 class="card-title">BoxTrade v3 四时段双资产架构（Antigravity 自动化 · LLM 与确定性脚本物理隔离）</h2>
            <p class="card-subtitle">正股激进碎股 + 单腿期权（Long Call / Long Put）；所有止损、虚拟棘轮、合约选型、门控、排序与 MTM 熔断由 scripts/*.py 裁决，模型永不可覆盖</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="badge ${r.execution_mode === "live" ? "badge-gain" : "badge-warn"}">正股 ${escapeHtml((r.execution_mode || "--").toUpperCase())}</span>
            ${opt.enabled ? `<span class="badge ${opt.mode === "live" ? "badge-accent" : "badge-warn"}">期权 ${escapeHtml((opt.mode || "--").toUpperCase())}</span>` : ""}
          </div>
        </div>

        <div class="pipeline-phases">
          <div class="pipeline-col">
            <div class="pipeline-col-head">
              <span class="pipeline-col-title">Phase A — 盘后深度研究（Pro）</span>
              <span class="badge badge-accent">16:30 CT · 零下单权限</span>
            </div>
            <div class="pipeline-steps">
              <div class="pipeline-step">
                <span class="step-num">1</span>
                <div>
                  <div class="step-title">先过滤后截断 + 100MA 趋势打标</div>
                  <div class="step-desc">拉取 Watchlist (<code>${escapeHtml(r.watchlist_name || "--")}</code> ≤ ${r.watchlist_max_candidates}) + 先过滤后截断 Scanner (+${r.scan_max_candidates}) + 现有正股与期权持仓；<code>100MA</code> 仅打标 <code>bull/bear</code> 不硬删，保留空头标的供 Long Put 研判。</div>
                </div>
              </div>
              <div class="pipeline-step">
                <span class="step-num">2</span>
                <div>
                  <div class="step-title">四维信号门控 + 财报日历排查</div>
                  <div class="step-desc">60 日 ≥ ${fmtPct(sig.price_move_60d_pct, false, 0)}、20 日 ≥ ${fmtPct(sig.price_move_20d_pct || 0.08, false, 0)}、量能 ≥ ${sig.volume_spike_multiple}x 或距 52 周极值 ≤ ${fmtPct(sig.pct_from_52wk_extreme, false, 0)} 任一触发；必查 <code>get_earnings_calendar</code> 写入 <code>next_earnings_date</code>。</div>
                </div>
              </div>
              <div class="pipeline-step">
                <span class="step-num">3</span>
                <div>
                  <div class="step-title">多空研判与实质性风险标签</div>
                  <div class="step-desc">输出 <code>long</code> / <code>short</code>（仅基本面恶化且无并购传闻）/ <code>avoid</code> / <code>exit_existing</code>；轻度风险标签最高中置信，严重标签强制低置信；覆写 <code>pending_proposals.jsonl</code>。</div>
                </div>
              </div>
            </div>
          </div>

          <div class="pipeline-col">
            <div class="pipeline-col-head">
              <span class="pipeline-col-title">Phase B — 日内三段执行（Flash）</span>
              <span class="badge badge-gain">08:45 / 11:30 / 14:35 CT</span>
            </div>
            <div class="pipeline-steps">
              <div class="pipeline-step">
                <span class="step-num">4</span>
                <div>
                  <div class="step-title">RTH 守门 + 股期合并风控优先</div>
                  <div class="step-desc"><code>session_guard.py</code> 校验开盘窗口与报价新鲜度（防节假日/半日市）；<code>pnl_pct.py</code> 核算全账户 MTM 熔断；<code>stop_loss.py</code>（修复 0-bar 退化 + TP1 保本）与 <code>option_risk.py</code>（DTE≤7 / T-2 / 虚拟棘轮）优先卖出。</div>
                </div>
              </div>
              <div class="pipeline-step">
                <span class="step-num">5</span>
                <div>
                  <div class="step-title">双态幂等 + 午盘突破 + 单腿期权路由</div>
                  <div class="step-desc">早盘高开/宽点差为软拦截，<code>B2/B3</code> 自动重试；<code>B2</code> 扫盘中突破；高置信 <code>long</code> 优先过 <code>option_gate.py</code>（未通过自动回退碎股），<code>short</code> 评估 Long Put。</div>
                </div>
              </div>
              <div class="pipeline-step">
                <span class="step-num">6</span>
                <div>
                  <div class="step-title">近新高排序 + 剩余现金缩容 + Limit GFD</div>
                  <div class="step-desc"><code>rank_candidates.py</code> 优先领涨龙头（近 52 周高点），<code>position_sizing.py</code> 自动缩容充分利用剩余现金；期权严禁市价单，统一 <code>Limit GFD</code> + 15 秒一次追价后撤单。</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;

    // 2. Live Risk Rules Cards (8 detailed v3 groups)
    const cards = [
      {
        title: "执行模式与每日 4 时段节奏",
        badge: `<span class="badge ${r.execution_mode === "live" ? "badge-gain" : "badge-warn"}">${escapeHtml((r.strategy_version || "v3").toUpperCase())}</span>`,
        rows: [
          ["正股 / 期权执行模式", `${escapeHtml((r.execution_mode || "--").toUpperCase())} / ${opt.enabled ? escapeHtml((opt.mode || "--").toUpperCase()) : "关闭"}`],
          ["账户类型 account_type", escapeHtml(r.account_type || "margin_no_leverage")],
          ["盘中执行时段 (CT)", "B1 08:45 · B2 11:30 · B3 14:35"],
          ["盘后研究 / 新单截断 (CT)", `A 16:30 / ${escapeHtml(cad.rth_end_ct || "14:55")} 硬截断`],
          ["防高频自残铁律", `单日同票 ≤ ${cad.max_entries_per_symbol_per_day ?? 1} 次 · 当日卖后禁买回`],
        ],
      },
      {
        title: "股票池、扫描器与 100MA 打标",
        badge: `<span class="badge badge-accent">${r.trend_filter_mode === "tag_only" ? "100MA 趋势打标" : "均线过滤"}</span>`,
        rows: [
          ["Watchlist / Scanner 配额", `${escapeHtml(r.watchlist_name || "--")} (${r.watchlist_max_candidates}) + 扫描 ${r.scan_max_candidates}（先过滤后截断）`],
          ["最低 30 日均量 / 市值下限", `${fmtVol(r.min_avg_daily_volume)} / ${fmtCap(r.min_market_cap_usd)}（无上限）`],
          ["低价股 / 杠杆反向 ETF", `< ${fmtUsd(r.penny_stock_price_threshold_usd)} 剔除 · 杠杆/反向 ETF 禁用`],
          ["趋势均线机制", `${r.trend_filter_days ?? 100} 日 MA（bull 做多 / bear 仅评估 Put）`],
          ["Phase A 四维信号", `60d ≥${fmtPct(sig.price_move_60d_pct, false, 0)} · 20d ≥${fmtPct(sig.price_move_20d_pct || 0.08, false, 0)} · 量 ${sig.volume_spike_multiple}x · 极值 ≤${fmtPct(sig.pct_from_52wk_extreme, false, 0)}`],
        ],
      },
      {
        title: "正股仓位分配与现金底线",
        badge: `<span class="badge badge-neutral">股+期上限 ${ps.max_concurrent_positions ?? 5} 槽</span>`,
        rows: [
          ["置信度目标仓位 (H/M/L)", `${fmtPct(tiers.high, false, 0)} / ${fmtPct(tiers.medium, false, 0)} / ${fmtPct(tiers.low, false, 0)}`],
          ["同标的股+期联合上限", fmtPct(ps.max_single_symbol_combined_pct || 0.30, false, 0)],
          ["最低现金缓冲底线", fmtPct(ps.min_cash_buffer_pct, false, 0)],
          ["剩余现金自动缩容", ps.allow_partial_cash_fill ? `开启（≥ ${fmtUsd(ps.min_entry_usd || 25)} 即买，消灭闲置现金）` : "关闭"],
          ["候选排序优先级", "置信度 → risk_flags↑ → 距52周高点升序（领涨优先）"],
        ],
      },
      {
        title: "正股卖端硬风控（止损 / 止盈）",
        badge: `<span class="badge badge-loss">不可覆盖</span>`,
        rows: [
          ["入场波动止损 (TP1 前)", `${sl.volatility_stdev_multiplier ?? 2.5}×20d σ，钳制 ${fmtPct(sl.min_stop_pct, false, 0)}–${fmtPct(sl.max_stop_pct, false, 0)}`],
          ["追踪波动止损 (TP1 后)", `${sl.trailing_stop_multiplier ?? 3.0}×20d σ，钳制 ${fmtPct(sl.trailing_min_stop_pct || 0.08, false, 0)}–${fmtPct(sl.trailing_max_stop_pct || 0.18, false, 0)}`],
          ["TP1 后保本底线保护", sl.trailing_breakeven_floor_enabled ? "开启（追踪止损价永不低于成本价）" : "关闭"],
          ["分批止盈档位", (r.take_profit_tiers || []).map((t) => `+${Math.round(t.gain_pct * 100)}%(卖${Math.round(t.sell_fraction_of_position * 100)}%)`).join(" → ")],
          ["Conviction Trim", ct.enabled ? "已开启" : "已关闭（v3 杜绝错砍赢家与自制洗售）"],
        ],
      },
      {
        title: "单腿期权合约闸门（option_gate.py）",
        badge: toggleBadge(opt.enabled, "Level 2 单腿开", "已关闭"),
        rows: [
          ["允许策略 / 禁止补仓", "Long Call · Long Put（单腿，永不补仓摊平）"],
          ["DTE / Delta / 杠杆要求", `${optGate.min_dte ?? 25}–${optGate.max_dte ?? 60} 天 · |Δ| ${optGate.min_abs_delta ?? 0.45}–${optGate.max_abs_delta ?? 0.65} · 杠杆 ≥ ${optGate.min_effective_leverage ?? 2.5}x`],
          ["流动性与点差硬线", `Mid ≥ ${fmtUsd(optGate.min_mid_price_usd || 0.35)} · 点差 ≤ ${fmtPct(optGate.max_bid_ask_spread_pct || 0.08, false, 0)} · OI ≥ ${optGate.min_open_interest ?? 500}`],
          ["IV 防过贵与财报黑窗", `IV/HV20 ≤ ${optGate.max_iv_to_hv20_ratio ?? 1.35} · IV ≤ ${fmtPct(optGate.max_implied_volatility || 0.90, false, 0)} · 财报前 ${optGate.earnings_blackout_days ?? 14} 天禁买`],
          ["预算平滑公式 / 槽位", `max(min(25%NAV, $${optSleeve.single_cost_bridge_usd ?? 250}), 16%NAV) · 1/2/3 槽`],
        ],
      },
      {
        title: "期权出场与虚拟棘轮（option_risk.py）",
        badge: `<span class="badge badge-loss">Limit GFD 专用</span>`,
        rows: [
          ["P1 / P2 强制清仓", `DTE ≤ ${optExit.mandatory_dte_force_exit ?? 7} 天强平 · 财报前 T-${optExit.earnings_force_exit_days ?? 2} 强平`],
          ["P3 风险封顶硬止损", `min(${fmtPct(optExit.hard_stop_pct || 0.35, false, 0)}, ${fmtPct(optExit.max_risk_pct_of_nav || 0.075, false, 1)} NAV / 本金)；DTE≤14 亏损收紧至 -25%`],
          ["P4 虚拟棘轮 T1 (+50%)", "qty≥3 卖 1 张；1–2 张抬高底线至 max(1.10×成本, 0.75×高点)"],
          ["P4 虚拟棘轮 T2 (+100%)", "qty≥2 卖一半抽本金；1 张抬高底线至 max(1.60×成本, 0.80×高点)"],
          ["P4 终极止盈 T3 (+200%)", "100% 限价全清 3× 落袋（严禁市价单）"],
        ],
      },
      {
        title: "买端闸门与冷却期（entry_gate.py）",
        badge: toggleBadge(ws.enabled, "洗售保护开", "洗售保护关"),
        rows: [
          ["跳空上限（对称多/空）", `±${fmtPct(r.entry_price_gap_max_pct, false, 0)}（超限为软拦截，B2/B3 可重试）`],
          ["20 日均线乖离上限", ee.enabled ? `±${fmtPct(ee.max_extension_pct, false, 0)}（对称防追高/追空）` : "关闭"],
          ["卖出再入场机制", srl.loss_close_price_lock_enabled ? "旧版亏损价格锁" : "纯交易日冷却（已取消永久亏损锁）"],
          ["分类冷却天数", `止损 ${cooldownMap.stop_loss ?? 7}d · 证伪清仓 ${cooldownMap.exit_existing ?? 10}d · 止盈 ${cooldownMap.take_profit ?? 0}d`],
          ["跨账户 IRS 洗售保护", ws.enabled ? `${ws.lookback_window_days} 天窗口，跨 ${ws.linked_accounts_count} 个关联账户（仅拦买）` : "关闭"],
        ],
      },
      {
        title: "全账户股+期联合 MTM 熔断",
        badge: `<span class="badge badge-warn">两级降档保护</span>`,
        rows: [
          ["口径（pnl_pct.py）", "已实现 + 未实现 MTM（股票 + 期权合并）"],
          ["日 MTM 停买红线", `≤ -${fmtPct(ll.daily_loss_limit_pct_of_account || 0.06, false, 0)}（冻结当日全部新开仓/加仓）`],
          ["日 MTM 红色强平线", `≤ -${fmtPct(ll.daily_option_derisk_pct_of_account || 0.10, false, 0)}（同步强平全部浮亏期权）`],
          ["周 MTM 自动关期权", `≤ -${fmtPct(ll.weekly_option_degrade_pct_of_account || 0.06, false, 0)}（本周自动禁开新期权，仅许轻量正股）`],
          ["周 MTM 全线熔断", `≤ -${fmtPct(ll.weekly_loss_limit_pct_of_account || 0.12, false, 0)}（全周停买并强平浮亏期权）`],
        ],
      },
    ];

    document.getElementById("rules-grid").innerHTML = cards
      .map(
        (card) => `
        <article class="rule-card">
          <div class="rule-card-head">
            <h3>${escapeHtml(card.title)}</h3>
            ${card.badge}
          </div>
          ${card.rows
            .map(
              ([k, v]) =>
                `<div class="rule-kv"><span class="rule-k">${escapeHtml(k)}</span><span class="rule-v">${v}</span></div>`
            )
            .join("")}
        </article>
      `
      )
      .join("");

    // 3. Conviction Rubric & Routing Table (v3)
    document.getElementById("conviction-rubric-wrap").innerHTML = `
      <article class="card table-card">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>置信度档位</th>
                <th class="num-col">正股目标仓位</th>
                <th>股 / 期权路由结果</th>
                <th>核心判定标准（Phase A v3 固定 Rubric）</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${convictionBadge("high")}</td>
                <td class="num-col" style="font-weight:700">${fmtPct(tiers.high, false, 0)}</td>
                <td><code>long</code> 优先评估 <strong>Long Call</strong>（未通过自动回退碎股）；<code>short</code> 评估 <strong>Long Put</strong></td>
                <td>30 交易日内已确认一手公司事件 + 正面化解基本面反证 + 至少 1 份一手/通讯社信源 + <code>risk_flags</code> 为空 + 近期无未决二元事件（持仓豁免时效）。</td>
              </tr>
              <tr>
                <td>${convictionBadge("medium")}</td>
                <td class="num-col" style="font-weight:700">${fmtPct(tiers.medium, false, 0)}</td>
                <td><code>long</code> 直接交易激进碎股；<code>short</code> 仅在 NAV ≥ $1,500 时解锁 Long Put</td>
                <td>可信的公司特定催化且无严重风险标签；包含仅带<strong>轻度风险标签</strong>、事件待落地或缺少一手信源的标的。</td>
              </tr>
              <tr>
                <td>${convictionBadge("low")}</td>
                <td class="num-col" style="font-weight:700">${fmtPct(tiers.low, false, 0)}</td>
                <td>仅限轻仓正股（不开期权；已关闭 Conviction Trim）</td>
                <td>带有<strong>严重风险标签</strong>（治理污点/破产流动性风险）、证据互相抵消，或仅由情绪/板块波动驱动。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>
    `;

    // 4. Risk Flags Glossary (v3 two-tier severity)
    const glossary = [
      {
        flag: "active_litigation",
        desc: "仅限公司作为「被告」面临实质性诉讼或监管执法，且未来约 90 天内有明确庭审/听证/裁决或合规截止日（公司作为原告维权不标）。",
      },
      {
        flag: "dilution_risk",
        desc: "过去约 90 天内已完成或待执行的股权/可转债融资、增发或 ATM 计划规模 ≥ 公司总市值 3%（微量计划与员工期权不标）。",
      },
      {
        flag: "leadership_turnover",
        desc: "过去约 90 天内因经营或执行问题导致的 C-suite 高管离职/更换（正常平稳交接除外）。",
      },
      {
        flag: "governance_history",
        desc: "过去 3 年内已确认披露的财务重述、因分歧解聘/辞任审计师，或与公司运营相关的现任/前任高管与员工刑事起诉/认罪（严重标签：强制低置信）。",
      },
      {
        flag: "insolvency_or_liquidity_concern",
        desc: "破产传闻、财报出现持续经营（going-concern）警示，或依赖外部资金方输血维持偿付能力（严重标签：强制低置信）。",
      },
    ];

    document.getElementById("risk-flags-glossary").innerHTML = glossary
      .map((g) => {
        const meta = RISK_FLAG_META[g.flag];
        const badgeCls = meta && meta.severity === "severe" ? "badge-loss" : "badge-warn";
        return `
        <div class="glossary-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span class="badge ${badgeCls}">${escapeHtml(meta ? meta.label : g.flag)}</span>
          </div>
          <div class="mono-meta" style="margin-top:5px;">${escapeHtml(g.flag)}</div>
          <p class="glossary-desc">${escapeHtml(g.desc)}</p>
        </div>
      `;
      })
      .join("");

    // 5. Raw Sanitized JSON
    const rawEl = document.getElementById("raw-rules-json");
    if (rawEl) {
      rawEl.textContent = JSON.stringify(r.raw_sanitized_json || {}, null, 2);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
