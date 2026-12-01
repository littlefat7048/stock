(function () {
  const DATA = window.__V2_DATA__ || {};
  const OPTIONS = window.__V2_OPTIONS__ || [];
  const EMBED_MODE = window.__V2_EMBED_MODE__ || "streamlit";

  const charts = {};
  let activeTab = window.__V2_INIT_TAB__ || "overview";
  let theme = localStorage.getItem("v2_theme") || "dark";
  let wbState = {
    tf: "daily",
    count: 120,
    showMA: true,
    showBB: true,
    showPattern: true,
    subInd: "atr",
    drawTool: null,
    pendingPt: null,
  };
  let starPeriod = "20d";
  let cmpPeriod = 60; // 60 | 120 | 250
  let scrState = {
    market: "all",
    minYield: "",
    maxPE: "",
    maxPB: "",
    minTurnover: "1",
    instOnly: false,
    kdGolden: false,
    minTech: "",
    limit: 30,
  };
  let btState = {
    strategy: "ma_cross", // ma_cross | bollinger | rsi | inst_follow
    includeFee: true,
    feeDiscount: 0.6,
  };

  const fmtNum = (n, d = 2) => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "--";
    return Number(n).toLocaleString("zh-TW", { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  const fmtInt = (n) => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "--";
    return Math.round(Number(n)).toLocaleString("zh-TW");
  };
  const fmtSign = (n, d = 2, suffix = "") => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "--";
    const v = Number(n);
    return `${v > 0 ? "+" : ""}${v.toFixed(d)}${suffix}`;
  };
  const clsSign = (n) => (Number(n) > 0 ? "up" : Number(n) < 0 ? "down" : "");

  function palette() {
    const isLight = theme === "light";
    return {
      text: isLight ? "#1e293b" : "#eef2ff",
      muted: isLight ? "#475569" : "#a6b4d6",
      grid: isLight ? "rgba(15,23,42,0.08)" : "rgba(139,149,255,0.12)",
      bgTip: isLight ? "rgba(255,255,255,0.97)" : "rgba(15,21,46,0.97)",
      borderTip: isLight ? "#cbd5e1" : "rgba(139,149,255,0.4)",
      up: "#ff5c77",
      down: "#22c55e",
      accent: isLight ? "#4f46e5" : "#8b95ff",
      amber: "#f59e0b",
      cyan: "#38bdf8",
      purple: "#a78bfa",
    };
  }

  function svgRing(pct, color, size = 82) {
    const isDesk = window.innerWidth >= 1200;
    const sz = isDesk ? Math.round(size * 1.12) : size;
    const val = Math.max(0, Math.min(100, Number(pct) || 0));
    const r = (sz - 12) / 2;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - val / 100);
    return `
      <svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}">
        <circle cx="${sz / 2}" cy="${sz / 2}" r="${r}" fill="none" stroke="rgba(148,163,200,0.18)" stroke-width="7"/>
        <circle cx="${sz / 2}" cy="${sz / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="7"
          stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
          transform="rotate(-90 ${sz / 2} ${sz / 2})"/>
        <text x="50%" y="55%" text-anchor="middle" fill="currentColor" font-size="${isDesk ? 18 : 15}" font-weight="800">${Math.round(val)}%</text>
      </svg>`;
  }

  function navigateStock(code) {
    const clean = String(code || "").trim().split(/\s+/)[0].toUpperCase();
    if (!clean) return;
    if (EMBED_MODE === "streamlit") {
      try {
        window.open(`/?nav=v2&stock=${encodeURIComponent(clean)}`, "_blank");
        return;
      } catch (e) {}
      alert(`請在最上方搜尋欄輸入「${clean}」並按 🔍 分析即可切換！`);
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set("stock", clean);
    window.location.href = url.toString();
  }

  function switchToV1() {
    const code = (DATA.meta && DATA.meta.code) || "2330";
    if (EMBED_MODE === "streamlit") {
      try {
        window.open(`/?stock=${encodeURIComponent(code)}`, "_blank");
        return;
      } catch (e) {}
    }
    window.location.href = `/?stock=${encodeURIComponent(code)}`;
  }

  function getDrawKey() {
    return `v2_draw_${DATA.meta?.code || "x"}_${wbState.tf}`;
  }
  function loadDrawings() {
    try { return JSON.parse(localStorage.getItem(getDrawKey()) || "[]"); } catch (e) { return []; }
  }
  function saveDrawings(arr) {
    try { localStorage.setItem(getDrawKey(), JSON.stringify(arr)); } catch (e) {}
  }

  function mountChart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    if (charts[id]) charts[id].dispose();
    const inst = echarts.init(el, null, { renderer: "canvas" });
    // 電腦寬螢幕自動放大所有圖表的座標軸、圖例與提示字體
    const isDesk = window.innerWidth >= 1200;
    if (isDesk) {
      const origSetOption = inst.setOption.bind(inst);
      inst.setOption = (opt, ...rest) => {
        const bump = (o) => {
          if (!o || typeof o !== "object") return;
          if (o.fontSize && typeof o.fontSize === "number" && o.fontSize < 15) {
            o.fontSize = Math.round(o.fontSize * 1.18);
          }
          for (const k of Object.keys(o)) {
            if (Array.isArray(o[k])) o[k].forEach(bump);
            else if (o[k] && typeof o[k] === "object") bump(o[k]);
          }
        };
        bump(opt);
        return origSetOption(opt, ...rest);
      };
    }
    charts[id] = inst;
    return inst;
  }

  function buildShell() {
    if (DATA.error) {
      document.getElementById("app").innerHTML = `<div style="padding:40px;text-align:center;"><h2>⚠️ ${DATA.error}</h2></div>`;
      return;
    }
    const m = DATA.meta;
    const k = DATA.kpi;
    const navItems = [
      { id: "overview", icon: "⊞", label: "總覽", tag: "技術面" },
      { id: "momentum", icon: "◎", label: "主力動能", tag: "技術面" },
      { id: "workbench", icon: "⫶", label: "K線工作台", tag: "技術面" },
      { id: "compare", icon: "⚖", label: "雙股對比", tag: "技術面" },
      { id: "constellation", icon: "☆", label: "產業星鏈", tag: "產業" },
      { id: "fundamentals", icon: "💲", label: "基本面", tag: "基本面" },
      { id: "financials", icon: "📊", label: "財報估值", tag: "基本面" },
      { id: "chiprisk", icon: "🛡", label: "籌碼風險", tag: "籌碼" },
      { id: "aireview", icon: "🤖", label: "AI 研判", tag: "AI 資訊" },
      { id: "news", icon: "📰", label: "新聞情緒", tag: "AI 資訊" },
      { id: "screener", icon: "▽", label: "條件選股", tag: "交易" },
      { id: "backtest", icon: "🧪", label: "策略回測", tag: "交易" },
    ];

    const datalistHtml = OPTIONS.length
      ? `<datalist id="stock-datalist">${OPTIONS.slice(0, 2500).map((o) => `<option value="${o.replace(/"/g, "&quot;")}"></option>`).join("")}</datalist>`
      : "";

    document.getElementById("app").innerHTML = `
      <div class="app-shell" id="dashboard-root">
        <aside class="sidebar">
          <div class="brand">
            <div class="brand-title">台股 AI</div>
            <div class="brand-sub">主力判讀台 · STOCK RADAR</div>
          </div>
          <nav class="nav-list">
            ${navItems.map((it) => `
              <button class="nav-btn ${it.id === activeTab ? "active" : ""}" data-tab="${it.id}">
                <span class="nav-left"><span>${it.icon}</span><span>${it.label}</span></span>
                <span class="nav-tag">${it.tag}</span>
              </button>`).join("")}
          </nav>
          <div class="sidebar-footer">
            <button class="nav-btn" id="btn-theme-side">
              <span class="nav-left"><span>◑</span><span>切換配色（${theme === "dark" ? "靛夜" : "亮白"}）</span></span>
            </button>
            ${EMBED_MODE !== "streamlit" ? `<button class="nav-btn" id="btn-to-v1-side"><span class="nav-left"><span>📊</span><span>切回經典版 (V1)</span></span></button>` : ""}
          </div>
        </aside>

        <main class="main-area">
          <div class="mobile-nav-strip">
            ${navItems.map((it) => `<button class="m-pill ${it.id === activeTab ? "active" : ""}" data-tab="${it.id}">${it.icon} ${it.label}</button>`).join("")}
            ${EMBED_MODE !== "streamlit" ? `<button class="m-pill" id="btn-to-v1-mob">📊 經典版</button>` : ""}
          </div>

          <section class="top-panel">
            <div class="top-row-1">
              <div class="header-brand-inline">
                <span class="header-title">台股 AI 儀表板</span>
                ${EMBED_MODE === "streamlit"
                  ? `<div class="search-pill" style="padding:6px 16px;"><span style="font-size:17px;font-weight:900;color:var(--accent);">${m.code}</span><span class="search-stock-name" style="color:var(--text-main);font-size:16px;">${m.name}</span><span style="font-size:12px;color:var(--text-dim);">· ${m.market}</span></div>`
                  : `<div class="search-pill"><input id="stock-input" list="stock-datalist" value="${m.code}" placeholder="代號或股名" /><span class="search-stock-name">${m.name}</span><button class="btn-primary" id="btn-analyze">分析</button></div>${datalistHtml}`
                }
              </div>
              <div class="source-pill">
                <span class="dot-green"></span>
                <span>資料來源：日K ${m.price_source} | 法人 ${m.inst_source} | 融資券 ${m.margin_source}</span>
              </div>
              <div class="top-actions">
                <button class="icon-circle-btn" id="btn-theme-top" title="切換靛夜 / 亮白主題">${theme === "dark" ? "☀" : "☾"}</button>
                ${EMBED_MODE !== "streamlit" ? `<button class="icon-circle-btn" id="btn-to-v1-top" title="切回經典版 (V1)">↩</button>` : ""}
              </div>
            </div>

            <div class="top-row-meta">
              <span>區間 ${m.date_start} ~ ${m.date_end}，共 ${m.trading_days} 個交易日，法人資料 ${m.inst_days} 日 ｜ 產業：${(m.industries || []).join(" / ") || "一般"}</span>
              <span>主題：${theme === "dark" ? "靛夜" : "亮白"} ｜ 更新（台北時間）：${m.generated_at}</span>
            </div>

            <div class="export-bar">
              <button class="pill-btn" id="exp-dash-png">下載儀表板 PNG</button>
              <button class="pill-btn" id="exp-all-png">下載全部圖表 PNG</button>
              <button class="pill-btn highlight" id="exp-csv">下載資料 CSV</button>
              <button class="pill-btn" id="exp-html">下載離線報告 HTML</button>
              <button class="pill-btn" id="exp-print">列印 / PDF</button>
            </div>

            ${(EMBED_MODE !== "streamlit" && (DATA.quick_stocks || []).length) ? `
            <div class="quick-strip">
              <span style="font-size:12.5px;color:var(--text-dim);flex-shrink:0;">⭐ 快選：</span>
              ${(DATA.quick_stocks || []).map((q) => `<button class="quick-chip ${q.code === m.code ? "active" : ""}" data-quick-code="${q.code}">${q.code} ${q.name}</button>`).join("")}
            </div>` : ""}

            <div class="kpi-grid">
              <div class="kpi-box"><div class="kpi-label">今日收盤價</div><div class="kpi-val ${clsSign(k.change)}">${fmtNum(k.close)}</div></div>
              <div class="kpi-box"><div class="kpi-label">今日漲跌</div><div class="kpi-val ${clsSign(k.change)}">${fmtSign(k.change)}</div></div>
              <div class="kpi-box"><div class="kpi-label">今日漲幅</div><div class="kpi-val ${clsSign(k.change)}">${fmtSign(k.change_pct, 2, "%")}</div></div>
              <div class="kpi-box"><div class="kpi-label">成交量(張)</div><div class="kpi-val">${fmtInt(k.volume_lots)}</div></div>
              <div class="kpi-box"><div class="kpi-label">成交筆數</div><div class="kpi-val">${k.turnover_count ? fmtInt(k.turnover_count) : "--"}</div></div>
              <div class="kpi-box"><div class="kpi-label">開盤</div><div class="kpi-val">${fmtNum(k.open)}</div></div>
              <div class="kpi-box"><div class="kpi-label">最高</div><div class="kpi-val">${fmtNum(k.high)}</div></div>
              <div class="kpi-box"><div class="kpi-label">最低</div><div class="kpi-val">${fmtNum(k.low)}</div></div>
              <div class="kpi-box"><div class="kpi-label">最新交易日</div><div class="kpi-val" style="font-size:15.5px;">${k.latest_date}</div></div>
              <div class="kpi-box"><div class="kpi-label">資料筆數</div><div class="kpi-val">${k.data_count} 日</div></div>
            </div>
          </section>

          <div id="tab-overview" class="tab-pane ${activeTab === "overview" ? "active" : ""}"></div>
          <div id="tab-momentum" class="tab-pane ${activeTab === "momentum" ? "active" : ""}"></div>
          <div id="tab-workbench" class="tab-pane ${activeTab === "workbench" ? "active" : ""}"></div>
          <div id="tab-compare" class="tab-pane ${activeTab === "compare" ? "active" : ""}"></div>
          <div id="tab-constellation" class="tab-pane ${activeTab === "constellation" ? "active" : ""}"></div>
          <div id="tab-fundamentals" class="tab-pane ${activeTab === "fundamentals" ? "active" : ""}"></div>
          <div id="tab-financials" class="tab-pane ${activeTab === "financials" ? "active" : ""}"></div>
          <div id="tab-chiprisk" class="tab-pane ${activeTab === "chiprisk" ? "active" : ""}"></div>
          <div id="tab-aireview" class="tab-pane ${activeTab === "aireview" ? "active" : ""}"></div>
          <div id="tab-news" class="tab-pane ${activeTab === "news" ? "active" : ""}"></div>
          <div id="tab-screener" class="tab-pane ${activeTab === "screener" ? "active" : ""}"></div>
          <div id="tab-backtest" class="tab-pane ${activeTab === "backtest" ? "active" : ""}"></div>

          <div class="global-footer">
            台股 AI 儀表板 V2 · FinMind 官方盤後日資料優先、Yahoo Finance 備援 ｜ 所有指標與回測皆由歷史真實數據演算，僅供研究參考，不構成投資建議。
          </div>
        </main>
      </div>`;

    bindGlobalEvents();
    renderActiveTab();
  }

  function bindGlobalEvents() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.getAttribute("data-tab");
        document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === activeTab));
        document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.id === `tab-${activeTab}`));
        renderActiveTab();
      });
    });

    const doSearch = () => {
      const inp = document.getElementById("stock-input");
      if (inp && inp.value.trim()) navigateStock(inp.value);
    };
    document.getElementById("btn-analyze")?.addEventListener("click", doSearch);
    document.getElementById("stock-input")?.addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(); });

    const toggleTheme = () => {
      theme = theme === "dark" ? "light" : "dark";
      localStorage.setItem("v2_theme", theme);
      document.body.className = theme === "light" ? "theme-light" : "theme-dark";
      buildShell();
    };
    document.getElementById("btn-theme-side")?.addEventListener("click", toggleTheme);
    document.getElementById("btn-theme-top")?.addEventListener("click", toggleTheme);
    document.getElementById("btn-to-v1-side")?.addEventListener("click", switchToV1);
    document.getElementById("btn-to-v1-top")?.addEventListener("click", switchToV1);
    document.getElementById("btn-to-v1-mob")?.addEventListener("click", switchToV1);
    document.querySelectorAll("[data-quick-code]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = btn.getAttribute("data-quick-code");
        if (c && c !== DATA.meta.code) navigateStock(c);
      });
    });

    document.getElementById("exp-dash-png")?.addEventListener("click", async () => {
      if (typeof html2canvas === "undefined") return alert("截圖元件載入中，請稍候");
      const target = document.getElementById("dashboard-root");
      const canvas = await html2canvas(target, { backgroundColor: theme === "dark" ? "#0a0f24" : "#f1f5fb", scale: 1.5 });
      const a = document.createElement("a");
      a.download = `${DATA.meta.code}_${DATA.meta.name}_${activeTab}.png`;
      a.href = canvas.toDataURL("image/png");
      a.click();
    });
    document.getElementById("exp-all-png")?.addEventListener("click", () => {
      let cnt = 0;
      Object.keys(charts).forEach((cid) => {
        const el = document.getElementById(cid);
        if (el && el.offsetParent !== null && charts[cid]) {
          const a = document.createElement("a");
          a.download = `${DATA.meta.code}_${cid}.png`;
          a.href = charts[cid].getDataURL({ type: "png", pixelRatio: 2, backgroundColor: theme === "dark" ? "#151c3a" : "#ffffff" });
          a.click();
          cnt++;
        }
      });
      if (!cnt) alert("目前頁籤沒有可匯出的圖表");
    });
    document.getElementById("exp-csv")?.addEventListener("click", () => {
      const rows = DATA.kline?.daily || [];
      const header = ["日期", "開盤", "最高", "最低", "收盤", "成交量(張)", "MA5", "MA10", "MA20", "MA60", "RSI14", "ATR14", "BIAS20", "三大法人合計(張)"];
      const lines = [header.join(",")].concat(
        rows.map((r) => [r.date, r.o, r.h, r.l, r.c, r.v, r.ma5 ?? "", r.ma10 ?? "", r.ma20 ?? "", r.ma60 ?? "", r.rsi ?? "", r.atr ?? "", r.bias ?? "", r.inst ?? 0].join(","))
      );
      const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${DATA.meta.code}_${DATA.meta.name}_日K資料.csv`;
      a.click();
    });
    document.getElementById("exp-html")?.addEventListener("click", () => {
      const cloneHtml = "<!DOCTYPE html>\n" + document.documentElement.outerHTML;
      const blob = new Blob([cloneHtml], { type: "text/html;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${DATA.meta.code}_${DATA.meta.name}_AI儀表板報告.html`;
      a.click();
    });
    document.getElementById("exp-print")?.addEventListener("click", () => window.print());
  }

  function renderActiveTab() {
    if (activeTab === "overview") renderOverview();
    else if (activeTab === "momentum") renderMomentum();
    else if (activeTab === "workbench") renderWorkbench();
    else if (activeTab === "compare") renderCompare();
    else if (activeTab === "constellation") renderConstellation();
    else if (activeTab === "fundamentals") renderFundamentals();
    else if (activeTab === "financials") renderFinancialsVal();
    else if (activeTab === "chiprisk") renderChipRisk();
    else if (activeTab === "aireview") renderAIReview();
    else if (activeTab === "news") renderNewsSentiment();
    else if (activeTab === "screener") renderScreener();
    else if (activeTab === "backtest") renderBacktest();
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 1: 總覽（改為 2 + 3 + 2 + 2 寬鬆大字佈局，零裁切零重疊）
  // ═══════════════════════════════════════════════════════════
  function renderOverview() {
    const ov = DATA.overview;
    const kl = DATA.kline;
    const p = palette();
    const badgeCls = ov.badge === "AI BULLISH" ? "badge-bull" : ov.badge === "AI CAUTION" ? "badge-warn" : "badge-info";

    document.getElementById("tab-overview").innerHTML = `
      <div class="grid-ov-r1">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">01</span><span class="card-title">主K線圖</span><span class="card-sub">| AI 主力行為判讀系統</span></div>
            <span class="card-sub">20日VWAP ${fmtNum(kl.vwap20)} ｜ 支撐 ${fmtNum(kl.support, 1)} ｜ 壓力 ${fmtNum(kl.resistance, 1)}</span>
          </div>
          <div id="ch-ov-kline" class="chart-box-k"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">02</span><span class="card-title">AI 決策核心</span></div></div>
          <div><span class="badge ${badgeCls}">⚠ ${ov.badge}</span></div>
          ${(ov.risk_flags || []).length ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${ov.risk_flags.map((fl) => `<span style="font-size:12px;padding:3px 9px;border-radius:999px;background:var(--amber-bg);color:var(--amber);font-weight:700;">${fl}</span>`).join("")}</div>` : ""}
          <div class="kv-list">
            <div class="kv-row"><span class="kv-k">趨勢判斷</span><span class="kv-v">${ov.trend_text}</span></div>
            <div class="kv-row"><span class="kv-k">短線狀態</span><span class="kv-v">${ov.short_state}</span></div>
            <div class="kv-row"><span class="kv-k">主力行為</span><span class="kv-v ${ov.inst_5d < 0 ? "down" : "up"}">${ov.main_phrase}</span></div>
            <div class="kv-row"><span class="kv-k">籌碼結構</span><span class="kv-v">${ov.chip_structure}</span></div>
            <div class="kv-row"><span class="kv-k">近5日當沖</span><span class="kv-v warn">${ov.day_trade_risk}%</span></div>
            <div class="kv-row"><span class="kv-k">ATR 防守參考</span><span class="kv-v">${ov.atr_stop ? fmtNum(ov.atr_stop, 1) + " 元" : "--"}</span></div>
            <div class="kv-row"><span class="kv-k">支撐 / 壓力</span><span class="kv-v">${fmtNum(kl.support, 1)} / ${fmtNum(kl.resistance, 1)}</span></div>
          </div>
        </div>
      </div>

      <div class="grid-ov-r2">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">03</span><span class="card-title">多維度判讀</span></div><span class="badge badge-info">${ov.grade} 級 · ${ov.overall_score}分</span></div>
          <div id="ch-ov-radar" class="chart-box-sm"></div>
          <div class="card-foot" style="display:flex;justify-content:space-between;">
            <span>綜合評分：<b>${ov.overall_score} / 100</b></span>
            <span>等級：<b>${ov.grade} 級</b></span>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">04</span><span class="card-title">AI 籌碼熱區</span><span class="card-sub">| 60日分價量能</span></div></div>
          <div style="display:flex;flex-direction:column;gap:10px;flex:1;justify-content:center;">
            ${(ov.heat_zones || []).map((z) => `
              <div class="bar-row" style="margin:0;">
                <div class="bar-head">
                  <span style="color:${z.color};font-weight:800;">${z.label}</span>
                  <span><b>${z.pct}%</b></span>
                </div>
                <div style="font-size:12px;color:var(--text-dim);margin-bottom:2px;">價位 ${z.range}（${fmtInt(z.lots)} 張）</div>
                <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, z.pct * 1.8)}%;background:${z.color};"></div></div>
              </div>`).join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">05</span><span class="card-title">風險雷達圖</span></div><span class="badge badge-warn">${ov.risk_radar.risk_level} · ${ov.risk_radar.risk_index}%</span></div>
          <div id="ch-ov-risk-radar" class="chart-box-sm"></div>
          <div class="card-foot" style="display:flex;justify-content:space-between;">
            <span>短線風險：<b>${ov.risk_radar.risk_level}</b></span>
            <span>風險指數：<b>${ov.risk_radar.risk_index}%</b></span>
          </div>
        </div>
      </div>

      <div class="grid-ov-r3">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">06</span><span class="card-title">累積型 AI 預測路徑</span><span class="card-sub">| 歷史波動常態統計</span></div></div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px;font-weight:700;">
            <span style="color:var(--red);">● 上漲機率 ${ov.projection.p_up}%</span>
            <span style="color:var(--amber);">● 震盪機率 ${ov.projection.p_flat}%</span>
            <span style="color:var(--green);">● 下跌機率 ${ov.projection.p_down}%</span>
          </div>
          <div id="ch-ov-proj" class="chart-box-sm"></div>
          <div class="card-foot">60日歷史報酬常態情境：<b>${ov.projection.bias_label}</b>（年化漂移 ${fmtSign(ov.projection.ann_drift, 1, "%")}）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">07</span><span class="card-title">成交價格結構分布</span><span class="card-sub">| 滾動20日籌碼結構</span></div></div>
          <div id="ch-ov-struct" class="chart-box-sm"></div>
          <div class="card-foot">20日VWAP：<b>${fmtNum(kl.vwap20)} 元</b> ｜ 相對均價乖離：<b class="${clsSign(kl.vwap_diff_pct)}">${fmtSign(kl.vwap_diff_pct, 1, "%")}</b></div>
        </div>
      </div>

      <div class="grid-ov-r4">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">08</span><span class="card-title">法人行為計量</span><span class="card-sub">| 三大法人買賣超(張)</span></div></div>
          <div class="inst-split">
            <div id="ch-ov-inst" class="chart-box-sm"></div>
            <div class="table-wrap">
              <table class="data-tbl">
                <thead><tr><th>日期</th><th>外資</th><th>投信</th></tr></thead>
                <tbody>
                  ${(ov.inst_series || []).slice(-6).reverse().map((r) => `
                    <tr>
                      <td>${r.date.slice(5)}</td>
                      <td class="${clsSign(r.foreign)}">${r.foreign > 0 ? "+" : ""}${fmtInt(r.foreign)}</td>
                      <td class="${clsSign(r.trust)}">${r.trust > 0 ? "+" : ""}${fmtInt(r.trust)}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>
          </div>
          <div class="card-foot">近5日合計：<b class="${clsSign(ov.inst_5d)}">${ov.inst_5d > 0 ? "+" : ""}${fmtInt(ov.inst_5d)} 張</b> ｜ 近20日：<b class="${clsSign(ov.inst_20d)}">${ov.inst_20d > 0 ? "+" : ""}${fmtInt(ov.inst_20d)} 張</b></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">09</span><span class="card-title">短線風險評分（規則）</span></div></div>
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;">
            ${(ov.short_risk_bars || []).map((b) => {
              const v = b.val === null ? 0 : b.val;
              const col = v >= 65 ? p.up : v >= 45 ? p.amber : p.down;
              return `<div class="bar-row">
                <div class="bar-head"><span style="color:var(--text-muted);">${b.label}</span><b>${b.val === null ? "--" : v + "%"}</b></div>
                <div class="bar-track"><div class="bar-fill" style="width:${v}%;background:${col};"></div></div>
              </div>`;
            }).join("")}
          </div>
          <div class="card-foot">綜合風險等級：<b>${ov.risk_radar.risk_level}</b>（${ov.risk_radar.risk_index}%）</div>
        </div>
      </div>`;

    // Chart 01: Main K-line (錯開三條參考線文字位置，絕不重疊！)
    const recent = (kl.daily || []).slice(-75);
    mountChart("ch-ov-kline")?.setOption({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 }, itemWidth: 12, itemHeight: 7, data: ["K線", "MA5", "MA20", "MA60"] },
      grid: [
        { left: 56, right: 24, top: 32, height: "58%" },
        { left: 56, right: 24, top: "74%", height: "18%" },
      ],
      xAxis: [
        { type: "category", data: recent.map((r) => r.date.slice(5)), axisLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "category", gridIndex: 1, data: recent.map((r) => r.date.slice(5)), axisLabel: { show: false }, axisLine: { lineStyle: { color: p.grid } } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
        { gridIndex: 1, splitNumber: 2, splitLine: { show: false }, axisLabel: { show: false } },
      ],
      series: [
        {
          name: "K線",
          type: "candlestick",
          data: recent.map((r) => [r.o, r.c, r.l, r.h]),
          itemStyle: { color: p.up, color0: p.down, borderColor: p.up, borderColor0: p.down },
          markLine: {
            symbol: "none",
            silent: true,
            label: { fontSize: 11.5, fontWeight: 700, backgroundColor: "rgba(10,15,36,0.75)", padding: [2, 6], borderRadius: 4 },
            data: [
              { yAxis: kl.resistance, lineStyle: { color: p.up, type: "dashed", width: 1.2 }, label: { position: "insideStartTop", formatter: `壓力 ${kl.resistance}`, color: p.up } },
              { yAxis: kl.vwap20, lineStyle: { color: p.cyan, type: "dotted", width: 1.4 }, label: { position: "insideMiddleTop", formatter: `VWAP ${kl.vwap20}`, color: p.cyan } },
              { yAxis: kl.support, lineStyle: { color: p.down, type: "dashed", width: 1.2 }, label: { position: "insideEndBottom", formatter: `支撐 ${kl.support}`, color: p.down } },
            ],
          },
        },
        { name: "MA5", type: "line", data: recent.map((r) => r.ma5), showSymbol: false, lineStyle: { width: 1.4, color: "#60a5fa" } },
        { name: "MA20", type: "line", data: recent.map((r) => r.ma20), showSymbol: false, lineStyle: { width: 1.4, color: "#f59e0b" } },
        { name: "MA60", type: "line", data: recent.map((r) => r.ma60), showSymbol: false, lineStyle: { width: 1.4, color: "#a78bfa" } },
        {
          name: "成交量",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: recent.map((r) => ({ value: r.v, itemStyle: { color: r.c >= r.o ? "rgba(255,92,119,0.65)" : "rgba(34,197,94,0.65)" } })),
        },
      ],
    });

    // Chart 03: 6-axis Radar (短標籤 + 留足邊距，絕不裁切)
    const shortLabels6 = ["法人", "動能", "趨勢", "籌碼", "流動", "波動"];
    mountChart("ch-ov-radar")?.setOption({
      tooltip: { backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      radar: {
        radius: "60%",
        center: ["50%", "52%"],
        indicator: shortLabels6.map((l) => ({ name: l, max: 100 })),
        axisName: { color: p.text, fontSize: 12.5, fontWeight: 700 },
        splitArea: { areaStyle: { color: ["rgba(139,149,255,0.03)", "rgba(139,149,255,0.08)"] } },
        splitLine: { lineStyle: { color: p.grid } },
        axisLine: { lineStyle: { color: p.grid } },
      },
      series: [{
        type: "radar",
        data: [{ name: "多維度評分", value: ov.radar_5d.values, areaStyle: { color: "rgba(255,92,119,0.28)" }, lineStyle: { color: p.up, width: 2.2 }, itemStyle: { color: p.up } }],
      }],
    });

    // Chart 05: Risk Radar (短標籤 + 留足邊距)
    const shortLabels4 = ["籌碼風險", "波動風險", "回檔風險", "賣出異常"];
    mountChart("ch-ov-risk-radar")?.setOption({
      tooltip: { backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      radar: {
        radius: "56%",
        center: ["50%", "52%"],
        indicator: shortLabels4.map((l) => ({ name: l, max: 100 })),
        axisName: { color: p.text, fontSize: 12, fontWeight: 700 },
        splitLine: { lineStyle: { color: p.grid } },
        axisLine: { lineStyle: { color: p.grid } },
      },
      series: [{
        type: "radar",
        data: [{ name: "短線風險", value: ov.risk_radar.values, areaStyle: { color: "rgba(56,189,248,0.28)" }, lineStyle: { color: p.cyan, width: 2.2 }, itemStyle: { color: p.cyan } }],
      }],
    });

    // Chart 06: Projection
    const pdays = ov.projection.days || [];
    mountChart("ch-ov-proj")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      grid: { left: 54, right: 16, top: 14, bottom: 26 },
      xAxis: { type: "category", data: pdays.map((d) => d.day), axisLabel: { color: p.muted, fontSize: 11.5, interval: 2 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
      series: [
        { name: "樂觀上緣", type: "line", data: pdays.map((d) => d.up), showSymbol: false, lineStyle: { color: p.up, width: 2 } },
        { name: "中性路徑", type: "line", data: pdays.map((d) => d.mid), showSymbol: false, lineStyle: { color: p.amber, width: 1.8, type: "dashed" } },
        { name: "保守下緣", type: "line", data: pdays.map((d) => d.down), showSymbol: false, lineStyle: { color: p.down, width: 2 } },
      ],
    });

    // Chart 07: Price structure (格式化為 萬張，左側數字絕不裁切！)
    const ps = ov.price_struct || [];
    mountChart("ch-ov-struct")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 }, itemWidth: 12, itemHeight: 7 },
      grid: { left: 54, right: 14, top: 28, bottom: 26 },
      xAxis: { type: "category", data: ps.map((x) => x.date), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: p.grid } },
        axisLabel: { color: p.muted, fontSize: 11, formatter: (v) => (v >= 10000 ? `${(v / 10000).toFixed(0)}萬` : v) },
      },
      series: [
        { name: "獲利區", type: "bar", stack: "s", data: ps.map((x) => x.profit), itemStyle: { color: "#3b82f6" } },
        { name: "平盤區", type: "bar", stack: "s", data: ps.map((x) => x.mid), itemStyle: { color: "#f59e0b" } },
        { name: "套牢區", type: "bar", stack: "s", data: ps.map((x) => x.trap), itemStyle: { color: "#22c55e" } },
      ],
    });

    // Chart 08: Inst bars
    const iser = (ov.inst_series || []).slice(-10);
    mountChart("ch-ov-inst")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 }, itemWidth: 10, itemHeight: 7 },
      grid: { left: 52, right: 10, top: 28, bottom: 26 },
      xAxis: { type: "category", data: iser.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
      series: [
        { name: "外資", type: "bar", data: iser.map((x) => x.foreign), itemStyle: { color: p.accent } },
        { name: "投信", type: "bar", data: iser.map((x) => x.trust), itemStyle: { color: p.up } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 2: 主力動能 (Cards 10 ~ 18，寬鬆 3x3 網格)
  // ═══════════════════════════════════════════════════════════
  function renderMomentum() {
    const mom = DATA.momentum;
    const ov = DATA.overview;
    const p = palette();
    const lastInst = (ov.inst_series || []).slice(-1)[0] || { foreign: 0, trust: 0, dealer: 0 };

    document.getElementById("tab-momentum").innerHTML = `
      <div class="grid-mom-top">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">10</span><span class="card-title">多空能量條</span></div></div>
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:12px;">
            <div class="bar-row"><div class="bar-head"><span>多方能量</span><b class="up">${mom.bull_energy}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.bull_energy}%;background:${p.up};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>空方能量</span><b class="down">${mom.bear_energy}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.bear_energy}%;background:${p.down};"></div></div></div>
          </div>
          <div class="card-foot">多空比：<b>${mom.energy_ratio}x</b>（20日紅K量 / 黑K量）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">11</span><span class="card-title">健康度綜合評估</span></div></div>
          <div class="ring-grid-2x2">
            ${mom.health_rings.map((r) => `<div class="ring-item">${svgRing(r.val, r.color, 68)}<div class="ring-label">${r.label}</div></div>`).join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">12</span><span class="card-title">主力動態信號燈</span></div></div>
          <div class="traffic-wrap">
            <div class="traffic-housing">
              <div class="light-dot red ${mom.lamp === "red" ? "on" : ""}"></div>
              <div class="light-dot yellow ${mom.lamp === "yellow" ? "on" : ""}"></div>
              <div class="light-dot green ${mom.lamp === "green" ? "on" : ""}"></div>
            </div>
            <div class="kv-list" style="flex:1;">
              ${Object.entries(mom.lamp_details).map(([k, v]) => `<div class="kv-row"><span class="kv-k">${k}</span><span class="kv-v">${v}</span></div>`).join("")}
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">13</span><span class="card-title">個股情緒評分</span></div></div>
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:10px;">
            <div class="bar-row"><div class="bar-head"><span>散戶情緒（資+當沖）</span><b>${mom.sentiment.retail}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.retail}%;background:${p.amber};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>法人情緒（買賣超）</span><b>${mom.sentiment.inst}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.inst}%;background:${p.cyan};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>主力綜合情緒</span><b>${mom.sentiment.main}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.main}%;background:${p.accent};"></div></div></div>
          </div>
          <div class="card-foot">全規則真實演算</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">14</span><span class="card-title">AI 信心維度</span></div><span style="font-size:20px;font-weight:900;color:var(--accent);">${mom.confidence.overall}%</span></div>
          <div>
            <div class="bar-row"><div class="bar-head"><span>260日均線勝率</span><b>${mom.confidence.hit_rate}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.confidence.hit_rate}%;background:${p.accent};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>資料完整度</span><b>${mom.confidence.completeness}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.confidence.completeness}%;background:${p.down};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>訊號穩定度</span><b>${mom.confidence.stability}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.confidence.stability}%;background:${p.cyan};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>策略適用度</span><b>${mom.confidence.fit}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.confidence.fit}%;background:${p.purple};"></div></div></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">15</span><span class="card-title">籌碼異動摘要</span></div></div>
          <div class="kv-list">
            <div class="kv-row"><span class="kv-k">最新外資</span><span class="kv-v ${clsSign(lastInst.foreign)}">${lastInst.foreign > 0 ? "+" : ""}${fmtInt(lastInst.foreign)} 張</span></div>
            <div class="kv-row"><span class="kv-k">最新投信</span><span class="kv-v ${clsSign(lastInst.trust)}">${lastInst.trust > 0 ? "+" : ""}${fmtInt(lastInst.trust)} 張</span></div>
            <div class="kv-row"><span class="kv-k">最新自營</span><span class="kv-v ${clsSign(lastInst.dealer)}">${lastInst.dealer > 0 ? "+" : ""}${fmtInt(lastInst.dealer)} 張</span></div>
          </div>
          <div id="ch-mom-cum" style="width:100%;height:100px;"></div>
        </div>
      </div>

      <div class="grid-mom-bot">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">16</span><span class="card-title">買賣力分布圖</span><span class="card-sub">| 法人 vs 非法人</span></div></div>
          <div class="ring-grid-2x2">
            <div class="ring-item">${svgRing(mom.inst_buy_pct, "#f59e0b", 72)}<div class="ring-label">法人買進占比</div></div>
            <div class="ring-item">${svgRing(mom.non_inst_buy_pct, "#60a5fa", 72)}<div class="ring-label">非法人買進占比</div></div>
            <div class="ring-item">${svgRing(mom.inst_sell_pct, "#ff5c77", 72)}<div class="ring-label">法人賣出占比</div></div>
            <div class="ring-item">${svgRing(mom.non_inst_sell_pct, "#22c55e", 72)}<div class="ring-label">非法人賣出占比</div></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">17</span><span class="card-title">多空強度分布</span></div></div>
          <div class="ring-grid-3" style="flex:1;align-items:center;">
            <div class="ring-item">${svgRing(mom.strength_rings.bull, "#ff5c77", 76)}<div class="ring-label">多方強度</div></div>
            <div class="ring-item">${svgRing(mom.strength_rings.bear, "#22c55e", 76)}<div class="ring-label">空方強度</div></div>
            <div class="ring-item">${svgRing(mom.strength_rings.vol, "#8b95ff", 76)}<div class="ring-label">量能強度</div></div>
          </div>
          <div class="card-foot" style="text-align:center;">信號等級：<b>${mom.strength_rings.rank} 級區</b>（1 級最強 ～ 5 級最弱，綜合評分 ${mom.strength_rings.score}）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">18</span><span class="card-title">主力追蹤總評</span></div><span class="badge badge-info">規則語意判讀</span></div>
          <div style="padding:10px 0;font-size:22px;font-weight:900;">
            主力語意：<span style="color:${mom.lamp === "green" ? p.up : mom.lamp === "red" ? p.down : p.amber};">${ov.main_phrase}</span>
          </div>
          <div style="font-size:14.5px;color:var(--text-muted);line-height:1.75;flex:1;">${mom.summary_text}</div>
        </div>
      </div>`;

    const iser = ov.inst_series || [];
    mountChart("ch-mom-cum")?.setOption({
      grid: { left: 4, right: 4, top: 6, bottom: 6 },
      xAxis: { type: "category", show: false, data: iser.map((x) => x.date) },
      yAxis: { type: "value", show: false, scale: true },
      series: [{ type: "line", data: iser.map((x) => x.cum_total), showSymbol: false, lineStyle: { color: p.accent, width: 2.2 }, areaStyle: { color: "rgba(139,149,255,0.18)" } }],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 3: K線工作台 + 40 型態回測
  // ═══════════════════════════════════════════════════════════
  function renderWorkbench() {
    const pats = DATA.kline.patterns || [];
    const pb = DATA.kline.pattern_backtest || { sample_bars: 0, date_start: "", date_end: "", rows: [] };
    document.getElementById("tab-workbench").innerHTML = `
      <div class="grid-wb-split">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">39</span><span class="card-title">K 線工作台</span><span class="card-sub">| 日/週/月K · 布林 · ATR/OBV/DMI/乖離率 · 畫線 · 型態辨識</span></div>
            <button class="seg-btn" id="btn-mob-draw" style="display:none;">✎ 畫線工具</button>
          </div>

          <div class="wb-controls">
            <div class="ctrl-group">
              <span class="ctrl-label">週期</span>
              ${["daily:日K", "weekly:週K", "monthly:月K"].map((s) => { const [k, lb] = s.split(":"); return `<button class="seg-btn ${wbState.tf === k ? "active" : ""}" data-wb-tf="${k}">${lb}</button>`; }).join("")}
            </div>
            <div class="ctrl-group">
              <span class="ctrl-label">範圍</span>
              ${[60, 120, 260].map((n) => `<button class="seg-btn ${wbState.count === n ? "active" : ""}" data-wb-cnt="${n}">${n} 根</button>`).join("")}
            </div>
            <div class="ctrl-group">
              <span class="ctrl-label">疊圖</span>
              <button class="seg-btn ${wbState.showMA ? "active" : ""}" id="wb-ma">均線</button>
              <button class="seg-btn ${wbState.showBB ? "active" : ""}" id="wb-bb">布林通道</button>
              <button class="seg-btn ${wbState.showPattern ? "active" : ""}" id="wb-pat">型態辨識</button>
            </div>
            <div class="ctrl-group">
              <span class="ctrl-label">副圖</span>
              ${["atr:ATR", "obv:OBV", "dmi:DMI", "bias:乖離率"].map((s) => { const [k, lb] = s.split(":"); return `<button class="seg-btn ${wbState.subInd === k ? "active" : ""}" data-wb-sub="${k}">${lb}</button>`; }).join("")}
            </div>
            <div class="ctrl-group wb-draw-group" id="wb-draw-bar">
              <span class="ctrl-label">畫線</span>
              <button class="seg-btn ${wbState.drawTool === "trend" ? "active" : ""}" data-wb-draw="trend">╱ 趨勢線</button>
              <button class="seg-btn ${wbState.drawTool === "hline" ? "active" : ""}" data-wb-draw="hline">― 水平線</button>
              <button class="seg-btn ${wbState.drawTool === "fib" ? "active" : ""}" data-wb-draw="fib">≡ 斐波那契</button>
              <button class="seg-btn" id="wb-undo">↶ 復原</button>
              <button class="seg-btn" id="wb-clear">✕ 清除</button>
            </div>
          </div>

          <div id="wb-hint" style="font-size:13px;color:var(--accent);display:${wbState.drawTool ? "block" : "none"};">
            ✎ 畫線模式已啟用（${wbState.drawTool === "hline" ? "點選圖上 1 個點即可畫水平線" : "依序點選圖上 2 個點建立線段，再次點擊按鈕可取消"}），畫線會自動儲存於本機瀏覽器。
          </div>

          <div id="ch-wb-main" class="chart-box-xl"></div>

          <div class="card-foot">
            <div><b>近期辨識型態：</b>${pats.length ? pats.slice(0, 8).map((x) => `<span style="margin-right:12px;font-weight:700;color:${x.bias === "bull" ? "var(--red)" : x.bias === "bear" ? "var(--green)" : "var(--amber)"};">${x.date.slice(5)} ${x.short_name || x.name}</span>`).join("") : "近期無明顯規則型態"}</div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">40</span><span class="card-title">型態回測</span><span class="card-sub">| 出現後 5日 / 10日統計</span></div>
          </div>
          <div class="table-wrap" style="flex:1;overflow-y:auto;">
            <table class="data-tbl">
              <thead><tr><th>型態</th><th>次數</th><th>5日後勝率</th><th>5日均報</th><th>10日後勝率</th><th>10日均報</th></tr></thead>
              <tbody>
                ${(pb.rows || []).map((r) => {
                  const dotCol = r.bias === "bull" ? "var(--red)" : r.bias === "bear" ? "var(--green)" : "var(--amber)";
                  return `<tr>
                    <td><span style="color:${dotCol};margin-right:4px;">●</span><b>${r.name}</b></td>
                    <td>${r.count}</td>
                    <td>${r.win_5d != null ? r.win_5d + "%" : "--"}</td>
                    <td class="${clsSign(r.avg_5d)}">${r.avg_5d != null ? fmtSign(r.avg_5d, 1, "%") : "--"}</td>
                    <td>${r.win_10d != null ? r.win_10d + "%" : "--"}</td>
                    <td class="${clsSign(r.avg_10d)}">${r.avg_10d != null ? fmtSign(r.avg_10d, 1, "%") : "--"}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
          <div class="card-foot">
            樣本：日K ${pb.sample_bars} 根（${pb.date_start} ～ ${pb.date_end}）。勝率定義：偏多/中性型態＝之後上漲比例，偏空型態＝之後下跌比例；均報為出現當日收盤買進並持有之平均報酬率。
          </div>
        </div>
      </div>`;

    if (window.innerWidth <= 820) {
      const mobBtn = document.getElementById("btn-mob-draw");
      if (mobBtn) {
        mobBtn.style.display = "inline-block";
        mobBtn.onclick = () => document.getElementById("wb-draw-bar")?.classList.toggle("mobile-show");
      }
    }

    document.querySelectorAll("[data-wb-tf]").forEach((b) => b.addEventListener("click", () => { wbState.tf = b.dataset.wbTf; wbState.pendingPt = null; renderWorkbench(); }));
    document.querySelectorAll("[data-wb-cnt]").forEach((b) => b.addEventListener("click", () => { wbState.count = Number(b.dataset.wbCnt); renderWorkbench(); }));
    document.querySelectorAll("[data-wb-sub]").forEach((b) => b.addEventListener("click", () => { wbState.subInd = b.dataset.wbSub; renderWorkbench(); }));
    document.getElementById("wb-ma")?.addEventListener("click", () => { wbState.showMA = !wbState.showMA; renderWorkbench(); });
    document.getElementById("wb-bb")?.addEventListener("click", () => { wbState.showBB = !wbState.showBB; renderWorkbench(); });
    document.getElementById("wb-pat")?.addEventListener("click", () => { wbState.showPattern = !wbState.showPattern; renderWorkbench(); });
    document.querySelectorAll("[data-wb-draw]").forEach((b) => b.addEventListener("click", () => {
      const t = b.dataset.wbDraw;
      wbState.drawTool = wbState.drawTool === t ? null : t;
      wbState.pendingPt = null;
      renderWorkbench();
    }));
    document.getElementById("wb-undo")?.addEventListener("click", () => { const arr = loadDrawings(); arr.pop(); saveDrawings(arr); drawWorkbenchChart(); });
    document.getElementById("wb-clear")?.addEventListener("click", () => { saveDrawings([]); drawWorkbenchChart(); });

    drawWorkbenchChart();
  }

  function drawWorkbenchChart() {
    const p = palette();
    const raw = (DATA.kline[wbState.tf] || []).slice(-wbState.count);
    if (!raw.length) return;

    const dates = raw.map((r) => r.date);
    const dateSet = new Set(dates);
    const drawings = loadDrawings();
    const markLines = [];
    const markPoints = [];

    if (wbState.showPattern && wbState.tf === "daily") {
      (DATA.kline.patterns || []).forEach((pt) => {
        if (!dateSet.has(pt.date)) return;
        const col = pt.bias === "bull" ? p.up : pt.bias === "bear" ? p.down : p.amber;
        markPoints.push({
          name: pt.name,
          coord: [pt.date, pt.price],
          value: pt.short_name || pt.name,
          symbol: pt.kind === "chart" ? "pin" : "diamond",
          symbolSize: pt.kind === "chart" ? 38 : 11,
          itemStyle: { color: col },
          label: { show: pt.kind === "chart", color: "#fff", fontSize: 11, formatter: () => pt.short_name || pt.name },
        });
        if (pt.kind === "chart" && pt.neck) {
          markLines.push({ yAxis: pt.neck, lineStyle: { color: col, type: "dashed", width: 1.2 }, label: { formatter: `${pt.name} (頸線 ${pt.neck})`, color: col, fontSize: 11, position: "insideEndTop" } });
        }
      });
    }

    drawings.forEach((d) => {
      if (d.type === "hline") {
        markLines.push({ yAxis: d.y1, lineStyle: { color: "#38bdf8", width: 1.8 }, label: { formatter: `水平線 ${d.y1.toFixed(1)}`, color: "#38bdf8", fontSize: 11 } });
      } else if (d.type === "trend" && dateSet.has(d.x1) && dateSet.has(d.x2)) {
        markLines.push([{ coord: [d.x1, d.y1], lineStyle: { color: "#facc15", width: 2.2 } }, { coord: [d.x2, d.y2] }]);
      } else if (d.type === "fib") {
        const hi = Math.max(d.y1, d.y2), lo = Math.min(d.y1, d.y2);
        [0, 0.236, 0.382, 0.5, 0.618, 1].forEach((lv) => {
          const yv = lo + (hi - lo) * lv;
          markLines.push({ yAxis: Number(yv.toFixed(2)), lineStyle: { color: "#c084fc", type: "dotted", width: 1.2 }, label: { formatter: `Fib ${(lv * 100).toFixed(1)}% (${yv.toFixed(1)})`, color: "#c084fc", fontSize: 10.5, position: "insideEndTop" } });
        });
      }
    });

    const series = [{
      name: "K線",
      type: "candlestick",
      data: raw.map((r) => [r.o, r.c, r.l, r.h]),
      itemStyle: { color: p.up, color0: p.down, borderColor: p.up, borderColor0: p.down },
      markLine: { symbol: "none", data: markLines },
      markPoint: { data: markPoints },
    }];

    if (wbState.showMA) {
      series.push(
        { name: "MA5", type: "line", data: raw.map((r) => r.ma5), showSymbol: false, lineStyle: { width: 1.4, color: "#60a5fa" } },
        { name: "MA10", type: "line", data: raw.map((r) => r.ma10), showSymbol: false, lineStyle: { width: 1.4, color: "#34d399" } },
        { name: "MA20", type: "line", data: raw.map((r) => r.ma20), showSymbol: false, lineStyle: { width: 1.5, color: "#f59e0b" } },
        { name: "MA60", type: "line", data: raw.map((r) => r.ma60), showSymbol: false, lineStyle: { width: 1.4, color: "#c084fc", type: "dashed" } }
      );
    }
    if (wbState.showBB) {
      series.push(
        { name: "布林上軌", type: "line", data: raw.map((r) => r.bbu), showSymbol: false, lineStyle: { width: 1.2, color: "rgba(251,146,60,0.75)", type: "dashed" } },
        { name: "布林下軌", type: "line", data: raw.map((r) => r.bbl), showSymbol: false, lineStyle: { width: 1.2, color: "rgba(251,146,60,0.75)", type: "dashed" } }
      );
    }

    series.push({
      name: "成交量(張)",
      type: "bar",
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: raw.map((r) => ({ value: r.v, itemStyle: { color: r.c >= r.o ? "rgba(255,92,119,0.6)" : "rgba(34,197,94,0.6)" } })),
    });

    let subTitle = "ATR(14)";
    if (wbState.subInd === "atr") {
      series.push({ name: "ATR(14)", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.atr), showSymbol: false, lineStyle: { color: "#fb923c", width: 1.8 } });
    } else if (wbState.subInd === "obv") {
      subTitle = "OBV(張)";
      series.push({ name: "OBV", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.obv), showSymbol: false, lineStyle: { color: "#38bdf8", width: 1.8 } });
    } else if (wbState.subInd === "dmi") {
      subTitle = "DMI (+DI/-DI/ADX)";
      series.push(
        { name: "+DI", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.pdi), showSymbol: false, lineStyle: { color: p.up, width: 1.5 } },
        { name: "-DI", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.mdi), showSymbol: false, lineStyle: { color: p.down, width: 1.5 } },
        { name: "ADX", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.adx), showSymbol: false, lineStyle: { color: p.amber, width: 1.7 } }
      );
    } else {
      subTitle = "20日乖離率 (%)";
      series.push({ name: "乖離率%", type: "bar", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => ({ value: r.bias, itemStyle: { color: (r.bias || 0) >= 0 ? p.up : p.down } })) });
    }

    const ch = mountChart("ch-wb-main");
    ch?.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "cross" }, backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 }, itemWidth: 12, itemHeight: 7 },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      dataZoom: [
        { type: "inside", xAxisIndex: [0, 1, 2], start: 0, end: 100 },
        { type: "slider", xAxisIndex: [0, 1, 2], bottom: 4, height: 20, borderColor: p.grid, textStyle: { color: p.muted, fontSize: 11 } },
      ],
      grid: [
        { left: 60, right: 24, top: 34, height: "48%" },
        { left: 60, right: 24, top: "60%", height: "12%" },
        { left: 60, right: 24, top: "75%", height: "15%" },
      ],
      xAxis: [
        { type: "category", data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { show: false } },
        { type: "category", gridIndex: 1, data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { show: false } },
        { type: "category", gridIndex: 2, data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
        { gridIndex: 1, splitNumber: 2, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 10 } },
        { gridIndex: 2, name: subTitle, nameTextStyle: { color: p.muted, fontSize: 11 }, splitNumber: 3, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10.5 } },
      ],
      series,
    });

    ch?.getZr().off("click");
    ch?.getZr().on("click", (params) => {
      if (!wbState.drawTool) return;
      const ptPx = [params.offsetX, params.offsetY];
      if (!ch.containPixel({ gridIndex: 0 }, ptPx)) return;
      const coord = ch.convertFromPixel({ seriesIndex: 0 }, ptPx);
      if (!coord) return;
      const xIdx = Math.max(0, Math.min(dates.length - 1, Math.round(coord[0])));
      const xDate = dates[xIdx];
      const yVal = Number(coord[1]);
      if (Number.isNaN(yVal)) return;
      const arr = loadDrawings();
      if (wbState.drawTool === "hline") {
        arr.push({ type: "hline", y1: yVal });
        saveDrawings(arr);
        drawWorkbenchChart();
      } else {
        if (!wbState.pendingPt) {
          wbState.pendingPt = { x: xDate, y: yVal };
          const h = document.getElementById("wb-hint");
          if (h) h.textContent = `✎ 已選定起點 (${xDate}, ${yVal.toFixed(1)})，請再點選終點完成畫線。`;
        } else {
          arr.push({ type: wbState.drawTool, x1: wbState.pendingPt.x, y1: wbState.pendingPt.y, x2: xDate, y2: yVal });
          wbState.pendingPt = null;
          saveDrawings(arr);
          drawWorkbenchChart();
        }
      }
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 4: 產業星鏈 (Card 19)
  // ═══════════════════════════════════════════════════════════
  function renderConstellation() {
    const cs = DATA.constellation;
    const p = palette();
    const field = starPeriod === "1d" ? "ret_1d" : starPeriod === "60d" ? "ret_60d" : "ret_20d";
    const periodLabel = starPeriod === "1d" ? "今日" : starPeriod === "60d" ? "60日" : "20日";

    document.getElementById("tab-constellation").innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">19</span><span class="card-title">產業星鏈圖</span><span class="card-sub">| 同產業個股關聯、相對強弱</span></div>
          <div class="ctrl-group">
            ${["1d:今日", "20d:20日", "60d:60日"].map((s) => { const [k, lb] = s.split(":"); return `<button class="seg-btn ${starPeriod === k ? "active" : ""}" data-star-p="${k}">${lb}</button>`; }).join("")}
          </div>
        </div>

        <div class="grid-constellation">
          <div style="background:radial-gradient(circle at center, rgba(56,70,130,0.28), rgba(7,11,26,0.92));border:1px solid var(--border-card);border-radius:14px;padding:12px;">
            <div style="font-size:14px;font-weight:800;margin-bottom:4px;">✦ ${cs.industry} <span style="font-size:12px;font-weight:500;color:var(--text-dim);">同業 ${cs.total_peers} 檔，依成交值取前 ${cs.sampled_peers} 檔｜顏色：${periodLabel}漲跌</span></div>
            <div id="ch-star" class="chart-box-lg"></div>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;min-width:0;">
            <div style="background:var(--bg-card-inner);border:1px solid var(--border-card);border-radius:14px;padding:14px;">
              <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
                <span class="badge badge-warn">${cs.industry}</span>
                ${cs.sub_industry ? `<span class="badge badge-info">${cs.sub_industry}</span>` : ""}
              </div>
              <div class="kv-list">
                <div class="kv-row"><span class="kv-k">20日漲跌</span><span class="kv-v ${clsSign(cs.target_ret_20d)}">${fmtSign(cs.target_ret_20d, 2, "%")}（排名 ${cs.rank_20d}/${cs.rank_total}）</span></div>
                <div class="kv-row"><span class="kv-k">產業中位數</span><span class="kv-v ${clsSign(cs.median_20d)}">${fmtSign(cs.median_20d, 2, "%")}</span></div>
                <div class="kv-row"><span class="kv-k">相對強弱</span><span class="kv-v ${clsSign(cs.rel_strength_20d)}">${cs.rel_strength_20d >= 0 ? "領漲產業" : "落後產業"} ${fmtSign(cs.rel_strength_20d, 2, " 個百分點")}</span></div>
                <div class="kv-row"><span class="kv-k">與同業平均相關</span><span class="kv-v">${cs.avg_corr}（${cs.avg_corr >= 0.6 ? "高度同步" : cs.avg_corr >= 0.35 ? "中度相關" : "獨立走勢"}）</span></div>
                <div class="kv-row"><span class="kv-k">最同步個股</span><span class="kv-v">${(cs.top_sync || []).map((x) => `${x.name}(${x.corr})`).join("、") || "--"}</span></div>
              </div>
            </div>

            <div class="table-wrap" style="max-height:290px;overflow-y:auto;">
              <table class="data-tbl">
                <thead><tr><th>個股</th><th>今日</th><th>20日</th><th>60日</th><th>相關</th></tr></thead>
                <tbody>
                  ${(cs.nodes || []).map((n) => `
                    <tr class="${n.is_target ? "row-target" : "clickable"}" data-jump-code="${n.code}">
                      <td>${n.code} ${n.name}</td>
                      <td class="${clsSign(n.ret_1d)}">${fmtSign(n.ret_1d, 1, "%")}</td>
                      <td class="${clsSign(n.ret_20d)}">${fmtSign(n.ret_20d, 1, "%")}</td>
                      <td class="${clsSign(n.ret_60d)}">${fmtSign(n.ret_60d, 1, "%")}</td>
                      <td>${n.is_target ? "—" : n.corr.toFixed(2)}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>`;

    document.querySelectorAll("[data-star-p]").forEach((b) => b.addEventListener("click", () => { starPeriod = b.dataset.starP; renderConstellation(); }));
    document.querySelectorAll("[data-jump-code]").forEach((tr) => tr.addEventListener("click", () => { const c = tr.getAttribute("data-jump-code"); if (c && c !== DATA.meta.code) navigateStock(c); }));

    const nodes = cs.nodes || [];
    const peers = nodes.filter((n) => !n.is_target);
    const maxVal = Math.max(...nodes.map((n) => n.avg_val_20d || 1), 1);
    const gNodes = [], gLinks = [];
    const target = nodes.find((n) => n.is_target);
    if (target) {
      gNodes.push({
        id: target.code,
        name: `${target.code} ${target.name}\n${fmtSign(target[field], 1, "%")}`,
        x: 0, y: 0, symbolSize: 52,
        itemStyle: { color: "#eab308", borderColor: "#fef08a", borderWidth: 3, shadowBlur: 22, shadowColor: "rgba(234,179,8,0.65)" },
        label: { show: true, position: "bottom", color: "#fef08a", fontWeight: 800, fontSize: 13 },
        raw: target,
      });
    }
    peers.forEach((n, idx) => {
      const angle = (2 * Math.PI * idx) / Math.max(peers.length, 1) - Math.PI / 2;
      const dist = 125 + (1 - Math.max(-0.2, Math.min(1, n.corr))) * 190;
      const sz = 20 + Math.sqrt((n.avg_val_20d || 0.2) / maxVal) * 24;
      const ret = n[field] || 0;
      const col = ret > 0 ? p.up : ret < 0 ? p.down : "#94a3b8";
      gNodes.push({
        id: n.code,
        name: `${n.name}\n${fmtSign(ret, 1, "%")}`,
        x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, symbolSize: Math.round(sz),
        itemStyle: { color: col, borderColor: "rgba(255,255,255,0.45)", borderWidth: 1.5, shadowBlur: 12, shadowColor: col },
        label: { show: true, position: "bottom", color: "#e2e8f0", fontSize: 12, fontWeight: 700 },
        raw: n,
      });
      if (target) {
        gLinks.push({ source: target.code, target: n.code, lineStyle: { color: n.corr >= 0 ? "rgba(96,165,250,0.45)" : "rgba(251,146,60,0.45)", width: Math.max(1.2, Math.abs(n.corr) * 3), type: n.corr >= 0 ? "solid" : "dashed" } });
      }
    });
    (cs.peer_links || []).forEach((lk) => gLinks.push({ source: lk.source, target: lk.target, lineStyle: { color: "rgba(167,139,250,0.35)", width: 1.2 } }));

    const ch = mountChart("ch-star");
    ch?.setOption({
      tooltip: {
        backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 },
        formatter: (params) => {
          const r = params.data?.raw;
          if (!r) return "";
          return `<b>${r.code} ${r.name}</b><br/>今日：${fmtSign(r.ret_1d, 2, "%")}<br/>20日：${fmtSign(r.ret_20d, 2, "%")}<br/>60日：${fmtSign(r.ret_60d, 2, "%")}<br/>相關係數：${r.corr}<br/>20日均成交值：${r.avg_val_20d} 億`;
        },
      },
      series: [{ type: "graph", layout: "none", roam: true, data: gNodes, links: gLinks, emphasis: { focus: "adjacency" } }],
    });
    ch?.on("click", (params) => { const r = params.data?.raw; if (r && !r.is_target) navigateStock(r.code); });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 5: 基本面 (Cards 24 ~ 27)
  // ═══════════════════════════════════════════════════════════
  function renderFundamentals() {
    const f = DATA.fundamentals;
    const p = palette();
    const rs = f.revenue_summary || {};
    const rv = f.river?.summary || {};
    const ds = f.dividend_summary || {};
    const sh = f.shareholding_summary || {};

    document.getElementById("tab-fundamentals").innerHTML = `
      <div class="grid-2x2">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">24</span><span class="card-title">月營收</span><span class="card-sub">| 年增率 · 月增率</span></div></div>
          <div id="ch-fund-rev" class="chart-box"></div>
          <div class="card-foot">最新 ${rs.latest_ym || "--"}：<b>${fmtNum(rs.latest_rev)} 億</b> ｜ 年增 <b class="${clsSign(rs.latest_yoy)}">${fmtSign(rs.latest_yoy, 1, "%")}</b> ｜ 月增 <b class="${clsSign(rs.latest_mom)}">${fmtSign(rs.latest_mom, 1, "%")}</b> ｜ 今年累計 <b class="${clsSign(rs.ytd_yoy)}">${fmtSign(rs.ytd_yoy, 1, "%")}</b></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">25</span><span class="card-title">本益比／淨值比河流圖</span><span class="card-sub">| 近5年評價位階</span></div></div>
          <div id="ch-fund-river" class="chart-box"></div>
          <div class="card-foot">本益比 <b>${rv.per ?? "--"} 倍</b>（P${rv.per_pct ?? "--"}，<b>${rv.per_zone || "--"}</b>）｜淨值比 <b>${rv.pbr ?? "--"} 倍</b>（P${rv.pbr_pct ?? "--"}，<b>${rv.pbr_zone || "--"}</b>）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">26</span><span class="card-title">股利與殖利率</span><span class="card-sub">| 歷年配發</span></div></div>
          <div id="ch-fund-div" class="chart-box"></div>
          <div class="card-foot">最近 ${ds.latest_year || "--"} 年：現金 <b>${fmtNum(ds.latest_cash)} 元</b>、股票 <b>${fmtNum(ds.latest_stock)} 元</b> ｜ 殖利率 <b>${ds.current_yield != null ? ds.current_yield + "%" : "--"}</b> ｜ 連配 <b>${ds.consecutive_years ?? "--"} 年</b></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">27</span><span class="card-title">外資持股比率</span><span class="card-sub">| 近一年 vs 股價</span></div></div>
          <div id="ch-fund-sh" class="chart-box"></div>
          <div class="card-foot">目前持股 <b>${sh.current != null ? sh.current + "%" : "--"}</b> ｜ 近20日 <b class="${clsSign(sh.chg_20d)}">${fmtSign(sh.chg_20d, 2, " 個百分點")}</b> ｜ 近一年 <b class="${clsSign(sh.chg_1y)}">${fmtSign(sh.chg_1y, 2, " 個百分點")}</b></div>
        </div>
      </div>`;

    const rev = f.revenue || [];
    mountChart("ch-fund-rev")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 } },
      grid: { left: 54, right: 48, top: 32, bottom: 42 },
      xAxis: { type: "category", data: rev.map((r) => r.ym), axisLabel: { color: p.muted, fontSize: 10.5, rotate: 38 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "億元", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "value", name: "%", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      series: [
        { name: "營收(億)", type: "bar", data: rev.map((r) => ({ value: r.rev, itemStyle: { color: (r.yoy ?? 0) >= 0 ? "rgba(255,92,119,0.75)" : "rgba(34,197,94,0.75)" } })) },
        { name: "年增率%", type: "line", yAxisIndex: 1, data: rev.map((r) => r.yoy), symbolSize: 5, lineStyle: { color: "#facc15", width: 2 }, itemStyle: { color: "#facc15" } },
        { name: "月增率%", type: "line", yAxisIndex: 1, data: rev.map((r) => r.mom), showSymbol: false, lineStyle: { color: "#94a3b8", width: 1.4, type: "dashed" } },
      ],
    });

    const river = f.river || { dates: [], per: [], pbr: [], per_q: {}, pbr_q: {} };
    const perMarks = Object.entries(river.per_q || {}).map(([q, v]) => ({ yAxis: v, lineStyle: { color: "rgba(250,204,21,0.3)", type: "dashed", width: 1 }, label: { show: q === "50" || q === "90" || q === "10", formatter: `P${q}:${v}`, color: p.muted, fontSize: 10.5, position: "insideEndTop" } }));
    const pbrMarks = Object.entries(river.pbr_q || {}).map(([q, v]) => ({ yAxis: v, lineStyle: { color: "rgba(56,189,248,0.3)", type: "dashed", width: 1 }, label: { show: q === "50" || q === "90" || q === "10", formatter: `P${q}:${v}`, color: p.muted, fontSize: 10.5, position: "insideEndTop" } }));
    mountChart("ch-fund-river")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { left: 48, right: 18, top: 18, height: "37%" },
        { left: 48, right: 18, top: "59%", height: "32%" },
      ],
      xAxis: [
        { type: "category", data: river.dates, axisLabel: { show: false }, axisLine: { lineStyle: { color: p.grid } } },
        { type: "category", gridIndex: 1, data: river.dates, axisLabel: { color: p.muted, fontSize: 11, formatter: (v) => v.slice(0, 4) }, axisLine: { lineStyle: { color: p.grid } } },
      ],
      yAxis: [
        { type: "value", name: "本益比", nameTextStyle: { color: p.muted, fontSize: 11 }, scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10.5 } },
        { type: "value", gridIndex: 1, name: "淨值比", nameTextStyle: { color: p.muted, fontSize: 11 }, scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10.5 } },
      ],
      series: [
        { name: "本益比", type: "line", data: river.per, showSymbol: false, lineStyle: { color: "#facc15", width: 2 }, markLine: { symbol: "none", silent: true, data: perMarks } },
        { name: "淨值比", type: "line", xAxisIndex: 1, yAxisIndex: 1, data: river.pbr, showSymbol: false, lineStyle: { color: "#38bdf8", width: 2 }, markLine: { symbol: "none", silent: true, data: pbrMarks } },
      ],
    });

    const divs = f.dividends || [];
    mountChart("ch-fund-div")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 } },
      grid: { left: 48, right: 48, top: 32, bottom: 28 },
      xAxis: { type: "category", data: divs.map((d) => d.year), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "元", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "value", name: "%", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      series: [
        { name: "現金股利", type: "bar", stack: "d", data: divs.map((d) => d.cash), itemStyle: { color: "#eab308", borderRadius: [3, 3, 0, 0] } },
        { name: "股票股利", type: "bar", stack: "d", data: divs.map((d) => d.stock), itemStyle: { color: "#a78bfa" } },
        { name: "平均殖利率%", type: "line", yAxisIndex: 1, data: divs.map((d) => d.yield), symbolSize: 6, lineStyle: { color: "#fb7185", width: 2 }, itemStyle: { color: "#fb7185" } },
      ],
    });

    const shs = f.shareholding || [];
    mountChart("ch-fund-sh")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 } },
      grid: { left: 52, right: 52, top: 32, bottom: 28 },
      xAxis: { type: "category", data: shs.map((x) => x.date.slice(0, 7)), axisLabel: { color: p.muted, fontSize: 11, interval: Math.max(1, Math.floor(shs.length / 6)) }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "%", scale: true, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "value", name: "元", scale: true, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      series: [
        { name: "外資持股比率%", type: "line", data: shs.map((x) => x.ratio), showSymbol: false, lineStyle: { color: "#818cf8", width: 2.2 }, areaStyle: { color: "rgba(129,140,248,0.14)" } },
        { name: "收盤價", type: "line", yAxisIndex: 1, data: shs.map((x) => x.close), showSymbol: false, lineStyle: { color: "#facc15", width: 1.8 } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 6 (Phase 2): 財報估值 (Cards 32 ~ 35)
  // ═══════════════════════════════════════════════════════════
  function renderFinancialsVal() {
    const fv = DATA.financials_val || {};
    const qs = fv.quarters || [];
    const bands = fv.val_bands || [];
    const p = palette();

    document.getElementById("tab-financials").innerHTML = `
      <div class="grid-2x2">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">32</span><span class="card-title">近 8 季 EPS 獲利趨勢</span></div>
            <span class="badge badge-info">近四季 TTM EPS：${fv.ttm_eps ?? "--"} 元</span>
          </div>
          <div id="ch-fv-eps" class="chart-box"></div>
          <div class="card-foot">最新季度 ${fv.latest_quarter || "--"} ｜ 近四季累計 EPS <b>${fv.ttm_eps ?? "--"} 元</b> ｜ 最新單季年化推估 <b>${fv.ann_eps ?? "--"} 元</b></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">33</span><span class="card-title">獲利三率趨勢（毛利 / 營益 / 淨利率）</span></div></div>
          <div id="ch-fv-margins" class="chart-box"></div>
          <div class="card-foot">最新 ${fv.latest_quarter || "--"}：毛利率 <b>${fv.latest_gm ?? "--"}%</b> ｜ 營業利益率 <b>${fv.latest_om ?? "--"}%</b> ｜ 稅後淨利率 <b>${fv.latest_nm ?? "--"}%</b></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">34</span><span class="card-title">本益比區間與合理價推算</span></div>
            ${fv.fair_pe_price ? `<span class="badge ${fv.fair_gap_pct >= 0 ? "badge-bull" : "badge-warn"}">P50合理價 ${fv.fair_pe_price} 元 (${fmtSign(fv.fair_gap_pct, 1, "%")})</span>` : ""}
          </div>
          <div id="ch-fv-bands" class="chart-box-sm"></div>
          <div class="table-wrap">
            <table class="data-tbl">
              <thead><tr><th>評價位階</th><th>5年PER倍數</th><th>推算價位</th><th>距現價 (${fmtNum(DATA.kpi.close, 1)})</th></tr></thead>
              <tbody>
                ${bands.length ? bands.map((b) => `
                  <tr class="${b.label.includes("P50") ? "row-target" : ""}">
                    <td style="color:${b.color};font-weight:800;">${b.label}</td>
                    <td>${b.mult} 倍</td>
                    <td><b>${fmtNum(b.price, 1)} 元</b></td>
                    <td class="${clsSign(b.gap_pct)}">${fmtSign(b.gap_pct, 1, "%")}</td>
                  </tr>`).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);">EPS 為負或資料不足，不適用本益比推算</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">35</span><span class="card-title">季度損益與三率明細表</span></div></div>
          <div class="table-wrap" style="max-height:365px;overflow-y:auto;">
            <table class="data-tbl">
              <thead><tr><th>季度</th><th>營收(億)</th><th>淨利(億)</th><th>EPS</th><th>毛利率</th><th>營益率</th><th>淨利率</th></tr></thead>
              <tbody>
                ${qs.length ? qs.slice().reverse().map((q) => `
                  <tr>
                    <td><b>${q.quarter}</b></td>
                    <td>${q.revenue_b != null ? fmtNum(q.revenue_b, 2) : "--"}</td>
                    <td>${q.net_b != null ? fmtNum(q.net_b, 2) : "--"}</td>
                    <td class="${clsSign(q.eps)}"><b>${q.eps != null ? fmtNum(q.eps, 2) : "--"}</b></td>
                    <td>${q.gross_margin != null ? q.gross_margin + "%" : "--"}</td>
                    <td>${q.op_margin != null ? q.op_margin + "%" : "--"}</td>
                    <td>${q.net_margin != null ? q.net_margin + "%" : "--"}</td>
                  </tr>`).join("") : `<tr><td colspan="7" style="text-align:center;color:var(--text-dim);">暫無季報資料</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="card-foot">資料來源：FinMind 季財報（單位：新台幣億元 / 每股盈餘元）</div>
        </div>
      </div>`;

    mountChart("ch-fv-eps")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 } },
      grid: { left: 48, right: 18, top: 24, bottom: 28 },
      xAxis: { type: "category", data: qs.map((q) => q.quarter), axisLabel: { color: p.muted, fontSize: 11.5 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", name: "元", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
      series: [{
        name: "單季 EPS",
        type: "bar",
        barMaxWidth: 36,
        label: { show: true, position: "top", color: p.text, fontSize: 11.5, fontWeight: 700 },
        data: qs.map((q) => ({ value: q.eps, itemStyle: { color: (q.eps || 0) >= 0 ? p.accent : p.down, borderRadius: [5, 5, 0, 0] } })),
      }],
    });

    mountChart("ch-fv-margins")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 } },
      grid: { left: 50, right: 18, top: 32, bottom: 28 },
      xAxis: { type: "category", data: qs.map((q) => q.quarter), axisLabel: { color: p.muted, fontSize: 11.5 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", name: "%", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
      series: [
        { name: "毛利率%", type: "line", data: qs.map((q) => q.gross_margin), symbolSize: 6, lineStyle: { color: "#f59e0b", width: 2.2 }, itemStyle: { color: "#f59e0b" } },
        { name: "營益率%", type: "line", data: qs.map((q) => q.op_margin), symbolSize: 6, lineStyle: { color: "#38bdf8", width: 2.2 }, itemStyle: { color: "#38bdf8" } },
        { name: "淨利率%", type: "line", data: qs.map((q) => q.net_margin), symbolSize: 6, lineStyle: { color: "#ff5c77", width: 2.2 }, itemStyle: { color: "#ff5c77" } },
      ],
    });

    if (bands.length) {
      mountChart("ch-fv-bands")?.setOption({
        tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
        grid: { left: 54, right: 18, top: 18, bottom: 28 },
        xAxis: { type: "category", data: bands.map((b) => b.label.split(" ")[0]), axisLabel: { color: p.muted, fontSize: 11.5 }, axisLine: { lineStyle: { color: p.grid } } },
        yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        series: [{
          name: "推算價",
          type: "bar",
          barMaxWidth: 40,
          label: { show: true, position: "top", color: p.text, fontSize: 11.5, fontWeight: 700 },
          data: bands.map((b) => ({ value: b.price, itemStyle: { color: b.color, borderRadius: [5, 5, 0, 0] } })),
          markLine: { symbol: "none", data: [{ yAxis: DATA.kpi.close, lineStyle: { color: "#fff", type: "dashed", width: 1.6 }, label: { formatter: `現價 ${DATA.kpi.close}`, color: "#fff", fontSize: 11.5, position: "insideEndTop" } }] },
        }],
      });
    }
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 7: 籌碼風險（融資130%斷頭區間 / 當沖 / 借券 / 處置）
  // ═══════════════════════════════════════════════════════════
  function renderChipRisk() {
    const cr = DATA.chip_risk;
    const p = palette();
    const maintCls = (cr.est_maint_ratio_60 || 160) < 130 ? "down" : (cr.est_maint_ratio_60 || 160) < 145 ? "warn" : "up";

    document.getElementById("tab-chiprisk").innerHTML = `
      <div class="grid-2x2">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">28</span><span class="card-title">融資維持率與 130% 斷頭壓力測試</span></div>
            <span class="badge ${cr.disposal.in_disposal ? "badge-bull" : cr.latest_note !== "正常" ? "badge-warn" : "badge-info"}">${cr.disposal.level}</span>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span class="kv-k">最新融資餘額 / 使用率</span><span class="kv-v">${fmtInt(cr.latest_margin)} 張（${cr.margin_util}%）</span></div>
            <div class="kv-row"><span class="kv-k">最新融券餘額 / 資券備註</span><span class="kv-v">${fmtInt(cr.latest_short)} 張 ｜ 備註：${cr.latest_note}</span></div>
            <div class="kv-row"><span class="kv-k">推估剩餘融資均價</span><span class="kv-v">${cr.w_avg_cost ? fmtNum(cr.w_avg_cost) + " 元" : "--"}</span></div>
            <div class="kv-row"><span class="kv-k">均價對應 130% 追繳線（6成 / 5成）</span><span class="kv-v warn">${cr.call_price_from_avg_60 ?? "--"} 元 / ${cr.call_price_from_avg_50 ?? "--"} 元</span></div>
            <div class="kv-row"><span class="kv-k">現價推估整池維持率（6成基準）</span><span class="kv-v ${maintCls}">${cr.est_maint_ratio_60 ? cr.est_maint_ratio_60 + "%" : "--"}</span></div>
          </div>
          <div class="table-wrap" style="margin-top:4px;">
            <table class="data-tbl">
              <thead><tr><th>情境</th><th>模擬股價</th><th>6成 &lt;130%</th><th>占比</th><th>5成 &lt;130%</th><th>占比</th></tr></thead>
              <tbody>
                ${(cr.stress_rows || []).map((r) => `
                  <tr class="${r.label === "現價" ? "row-target" : ""}">
                    <td>${r.label}</td><td>${fmtNum(r.price, 1)}</td><td>${fmtInt(r.lots_60)} 張</td><td class="${r.pct_60 >= 70 ? "down" : ""}">${r.pct_60}%</td><td>${fmtInt(r.lots_50)} 張</td><td>${r.pct_50}%</td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">29</span><span class="card-title">剩餘融資成本區間分佈</span></div></div>
          <div id="ch-cr-buckets" class="chart-box-sm"></div>
          <div class="table-wrap">
            <table class="data-tbl">
              <thead><tr><th>成本價位</th><th>估計張數</th><th>占比</th><th>6成追繳</th><th>5成追繳</th></tr></thead>
              <tbody>
                ${(cr.cost_buckets || []).map((b) => `<tr><td>${b.range} 元</td><td>${fmtInt(b.lots)}</td><td>${b.pct}%</td><td>${b.call_60}</td><td>${b.call_50}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">30</span><span class="card-title">融資餘額與當沖比走勢</span><span class="card-sub">| 近5日均當沖 ${cr.avg_dt_ratio_5d ?? "--"}%</span></div></div>
          <div id="ch-cr-margin-dt" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">31</span><span class="card-title">近期借券成交明細</span><span class="card-sub">| 議借 / 競價費率</span></div></div>
          <div class="table-wrap" style="max-height:270px;overflow-y:auto;">
            <table class="data-tbl">
              <thead><tr><th>日期</th><th>類型</th><th>張數</th><th>年費率(%)</th></tr></thead>
              <tbody>
                ${(cr.sbl_recent || []).length ? cr.sbl_recent.slice().reverse().map((s) => `<tr><td>${s.date}</td><td>${s.type}</td><td>${fmtInt(s.lots)}</td><td class="${s.fee_rate >= 4 ? "warn" : ""}">${s.fee_rate.toFixed(2)}%</td></tr>`).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);">近期無借券成交紀錄</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="card-foot">提醒：借券費率 ≥ 4% 代表券源緊俏；實務斷頭依個人整戶維持率與 T+2 補繳為準。</div>
        </div>
      </div>`;

    const bks = cr.cost_buckets || [];
    mountChart("ch-cr-buckets")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      grid: { left: 52, right: 14, top: 14, bottom: 28 },
      xAxis: { type: "category", data: bks.map((b) => b.range), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
      series: [{ name: "估計張數", type: "bar", data: bks.map((b) => b.lots), itemStyle: { color: p.accent, borderRadius: [5, 5, 0, 0] } }],
    });

    const ms = cr.margin_series || [];
    const dtMap = Object.fromEntries((cr.day_trade_series || []).map((x) => [x.date, x.ratio]));
    mountChart("ch-cr-margin-dt")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11.5 } },
      grid: { left: 56, right: 48, top: 32, bottom: 28 },
      xAxis: { type: "category", data: ms.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "張", scale: true, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "value", name: "當沖%", max: 100, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      series: [
        { name: "融資餘額(張)", type: "line", data: ms.map((x) => x.margin_bal), showSymbol: false, lineStyle: { color: "#f59e0b", width: 2.2 }, areaStyle: { color: "rgba(245,158,11,0.14)" } },
        { name: "當沖比%", type: "bar", yAxisIndex: 1, data: ms.map((x) => dtMap[x.date] ?? null), itemStyle: { color: "rgba(56,189,248,0.55)" } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 8 (Phase 2): AI 研判 (Cards 36 ~ 38)
  // ═══════════════════════════════════════════════════════════
  function renderAIReview() {
    const ar = DATA.ai_review || {};
    const ap = ar.action_plan || {};
    const ov = DATA.overview || {};
    const db = DATA.ai_debate || null;

    let debateHtml = "";
    if (db && db.error) {
      debateHtml = `
        <div class="card" style="margin-bottom:14px;border-color:rgba(245,158,11,0.45);">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">AI</span><span class="card-title">Gemini 多空視角辯論</span></div><span class="badge badge-warn">未啟用 / 呼叫失敗</span></div>
          <div style="color:var(--amber);font-size:14.5px;">⚠️ ${db.error}</div>
        </div>`;
    } else if (db && db.bull_analyst && db.bear_risk_officer && db.director_verdict) {
      const bull = db.bull_analyst;
      const bear = db.bear_risk_officer;
      const dir = db.director_verdict;
      debateHtml = `
        <div class="card" style="margin-bottom:14px;border-color:var(--border-strong);">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">AI</span><span class="card-title">Gemini 多空三視角辯論</span><span class="card-sub">| 單次呼叫 · 4小時快取 · ${db.generated_at || ""}</span></div>
            <span class="badge ${String(dir.stance || "").includes("偏多") ? "badge-bull" : "badge-warn"}">🎯 總監裁決：${dir.stance || "--"}</span>
          </div>
          <div class="grid-2x2">
            <div style="background:var(--bg-card-inner);border:1px solid rgba(255,92,119,0.32);border-radius:14px;padding:14px;">
              <div style="font-size:16px;font-weight:900;color:var(--red);margin-bottom:8px;">🐂 多方分析師：${bull.headline || ""}</div>
              <ul class="check-list">${(bull.points || []).map((pt) => `<li class="check-item pro">${pt}</li>`).join("")}</ul>
            </div>
            <div style="background:var(--bg-card-inner);border:1px solid rgba(34,197,94,0.32);border-radius:14px;padding:14px;">
              <div style="font-size:16px;font-weight:900;color:var(--green);margin-bottom:8px;">🐻 空方風控官：${bear.headline || ""}</div>
              <ul class="check-list">${(bear.points || []).map((pt) => `<li class="check-item con">${pt}</li>`).join("")}</ul>
            </div>
          </div>
          <div style="background:var(--bg-card-inner);border:1px solid var(--border-strong);border-radius:14px;padding:14px;margin-top:4px;">
            <div style="font-size:16px;font-weight:900;color:var(--accent);margin-bottom:6px;">🎯 操盤總監綜合裁決</div>
            <p style="font-size:15px;line-height:1.75;margin-bottom:10px;">${dir.summary || ""}</p>
            <div style="font-weight:800;font-size:14px;color:var(--text-muted);margin-bottom:6px;">📌 接下來 3 個關鍵觀察點：</div>
            <ul class="check-list">${(dir.key_triggers || []).map((tg) => `<li class="check-item" style="border-left:4px solid var(--accent);">${tg}</li>`).join("")}</ul>
          </div>
        </div>`;
    } else {
      debateHtml = `
        <div class="card" style="margin-bottom:14px;border-style:dashed;border-color:var(--border-strong);">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">AI</span><span class="card-title">Gemini 多空三視角辯論（按需觸發）</span></div>
            <span class="badge badge-info">尚未呼叫 · 節省 API 額度</span>
          </div>
          <div style="font-size:14.5px;color:var(--text-muted);line-height:1.7;">
            點擊畫面最上方工具列的 <b style="color:var(--accent);">「✨ AI辯論」</b> 按鈕，系統會將本頁所有真實數據一次交給 Gemini，同時以 <b>🐂 多方分析師 / 🐻 空方風控官 / 🎯 操盤總監</b> 三視角產出白話裁決（單次 API 呼叫約 3～5 秒，並自動快取 4 小時）。
          </div>
        </div>`;
    }

    document.getElementById("tab-aireview").innerHTML = `
      ${debateHtml}
      <div class="grid-2x2" style="margin-bottom:14px;">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">36</span><span class="card-title">多空劇本與操作價位計畫</span></div>
            <span class="badge ${ar.stance && ar.stance.includes("偏多") ? "badge-bull" : "badge-warn"}">${ar.stance || "觀察"}</span>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span class="kv-k">關鍵支撐觀察區</span><span class="kv-v down">${ap.support_zone || "--"}</span></div>
            <div class="kv-row"><span class="kv-k">20日均價 (VWAP)</span><span class="kv-v">${ap.vwap_ref || "--"}</span></div>
            <div class="kv-row"><span class="kv-k">紀律防守停損（1.5x ATR）</span><span class="kv-v warn">${ap.atr_stop || "--"}</span></div>
            <div class="kv-row"><span class="kv-k">上檔壓力目標區</span><span class="kv-v up">${ap.target_zone || "--"}</span></div>
            <div class="kv-row"><span class="kv-k">現價風險報酬比（R/R）</span><span class="kv-v">${ap.rr_ratio != null ? ap.rr_ratio + " : 1" : "--"}</span></div>
            <div class="kv-row"><span class="kv-k">綜合評分 / 風險指數</span><span class="kv-v">${ov.overall_score} 分 (${ov.grade}級) / 風險 ${ov.risk_radar?.risk_index}%</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">37</span><span class="card-title">四大構面優勢與風險檢核</span></div></div>
          <div style="display:grid;grid-template-columns:1fr;gap:10px;">
            <div>
              <div style="font-weight:800;color:var(--red);margin-bottom:6px;">✅ 偏多優勢訊號</div>
              <ul class="check-list">${(ar.pros || []).map((x) => `<li class="check-item pro">${x}</li>`).join("")}</ul>
            </div>
            <div>
              <div style="font-weight:800;color:var(--green);margin-bottom:6px;">⚠️ 風險與壓力提醒</div>
              <ul class="check-list">${(ar.cons || []).map((x) => `<li class="check-item con">${x}</li>`).join("")}</ul>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><div class="card-title-wrap"><span class="card-num">38</span><span class="card-title">全方位量化深度研判報告</span></div><span class="badge badge-info">整合技術 · 籌碼 · 財報 · 估值</span></div>
        <div style="display:flex;flex-direction:column;gap:12px;font-size:15px;line-height:1.8;color:var(--text-main);">
          ${(ar.paragraphs || []).map((para) => `<p style="background:var(--bg-card-inner);padding:14px 16px;border-radius:12px;border:1px solid var(--border-card);">${para}</p>`).join("")}
        </div>
        <div class="card-foot">註：若需由 Gemini 大型語言模型撰寫文字操盤報告，可點上方「📊 經典版」進入 AI 深度評語分頁即時生成。</div>
      </div>`;
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 9 (Phase 2): 策略回測 (Cards 40 ~ 42，真實 260 日即時運算)
  // ═══════════════════════════════════════════════════════════
  function runStrategyBacktest() {
    const rows = DATA.kline?.daily || [];
    if (rows.length < 30) return null;

    const feeBuy = btState.includeFee ? 0.001425 * btState.feeDiscount : 0;
    const feeSell = btState.includeFee ? 0.001425 * btState.feeDiscount + 0.003 : 0;

    let pos = 0; // 0 or 1
    let entryPx = 0, entryDate = "", entryIdx = 0;
    let equity = 100.0;
    let peak = 100.0, maxDD = 0.0;
    const eqCurve = [];
    const bhCurve = [];
    const trades = [];
    const startClose = rows[20].c;

    for (let i = 20; i < rows.length; i++) {
      const r = rows[i];
      const prev = rows[i - 1];
      let buySig = false, sellSig = false;

      if (btState.strategy === "ma_cross") {
        buySig = prev.ma5 != null && prev.ma20 != null && r.ma5 != null && r.ma20 != null && prev.ma5 <= prev.ma20 && r.ma5 > r.ma20;
        sellSig = prev.ma5 != null && prev.ma20 != null && r.ma5 != null && r.ma20 != null && prev.ma5 >= prev.ma20 && r.ma5 < r.ma20;
      } else if (btState.strategy === "bollinger") {
        buySig = r.bbl != null && r.c <= r.bbl * 1.01;
        sellSig = r.bbu != null && r.c >= r.bbu * 0.99;
      } else if (btState.strategy === "rsi") {
        buySig = r.rsi != null && r.rsi < 35;
        sellSig = r.rsi != null && r.rsi > 70;
      } else if (btState.strategy === "inst_follow") {
        const s3 = (rows[i].inst || 0) + (rows[i - 1].inst || 0) + (rows[i - 2].inst || 0);
        buySig = (rows[i].inst || 0) > 0 && (rows[i - 1].inst || 0) > 0 && s3 > 0;
        sellSig = (rows[i].inst || 0) < 0 && (rows[i - 1].inst || 0) < 0;
      }

      if (pos === 0 && buySig) {
        pos = 1;
        entryPx = r.c * (1 + feeBuy);
        entryDate = r.date;
        entryIdx = i;
      } else if (pos === 1 && (sellSig || i === rows.length - 1)) {
        const exitPx = r.c * (1 - feeSell);
        const ret = (exitPx / entryPx - 1) * 100;
        equity = equity * (exitPx / entryPx);
        trades.push({
          entryDate,
          entryPx: Number(rows[entryIdx].c.toFixed(2)),
          exitDate: r.date,
          exitPx: Number(r.c.toFixed(2)),
          days: i - entryIdx,
          ret: Number(ret.toFixed(2)),
          closed: !(i === rows.length - 1 && !sellSig),
        });
        pos = 0;
      }

      const curEq = pos === 1 ? equity * ((r.c * (1 - feeSell)) / entryPx) : equity;
      if (curEq > peak) peak = curEq;
      const dd = ((curEq - peak) / peak) * 100;
      if (dd < maxDD) maxDD = dd;

      eqCurve.push({ date: r.date, val: Number(curEq.toFixed(2)) });
      bhCurve.push({ date: r.date, val: Number(((r.c / startClose) * 100).toFixed(2)) });
    }

    const totalRet = eqCurve.length ? Number((eqCurve[eqCurve.length - 1].val - 100).toFixed(2)) : 0;
    const bhRet = bhCurve.length ? Number((bhCurve[bhCurve.length - 1].val - 100).toFixed(2)) : 0;
    const wins = trades.filter((t) => t.ret > 0);
    const losses = trades.filter((t) => t.ret <= 0);
    const winRate = trades.length ? Number(((wins.length / trades.length) * 100).toFixed(1)) : 0;
    const avgWin = wins.length ? wins.reduce((a, b) => a + b.ret, 0) / wins.length : 0;
    const avgLoss = losses.length ? Math.abs(losses.reduce((a, b) => a + b.ret, 0) / losses.length) : 0;
    const pf = avgLoss > 0 ? Number((avgWin / avgLoss).toFixed(2)) : (avgWin > 0 ? 9.99 : 0);

    return { totalRet, bhRet, winRate, maxDD: Number(maxDD.toFixed(2)), tradesCount: trades.length, pf, eqCurve, bhCurve, trades };
  }

  function renderBacktest() {
    const res = runStrategyBacktest();
    const p = palette();
    const stratNames = {
      ma_cross: "均線黃金交叉（MA5 / MA20）",
      bollinger: "布林通道均值回歸（下軌買 / 上軌賣）",
      rsi: "RSI 超賣反彈（RSI<35 買 / >70 賣）",
      inst_follow: "三大法人順勢跟單（連2日買進 / 連2日賣出）",
    };

    document.getElementById("tab-backtest").innerHTML = `
      <div class="card" style="margin-bottom:14px;">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">40</span><span class="card-title">策略回測引擎（近一年真實日K）</span></div>
          <span class="badge badge-info">${stratNames[btState.strategy]}</span>
        </div>

        <div class="wb-controls">
          <div class="ctrl-group">
            <span class="ctrl-label">策略選擇</span>
            ${Object.entries(stratNames).map(([k, lb]) => `<button class="seg-btn ${btState.strategy === k ? "active" : ""}" data-bt-strat="${k}">${lb.split("（")[0]}</button>`).join("")}
          </div>
          <div class="ctrl-group">
            <span class="ctrl-label">交易成本</span>
            <button class="seg-btn ${btState.includeFee ? "active" : ""}" id="bt-fee">計入手續費(6折)+證交稅0.3%</button>
          </div>
        </div>

        ${res ? `
        <div class="bt-kpi-grid">
          <div class="kpi-box"><div class="kpi-label">策略總報酬</div><div class="kpi-val ${clsSign(res.totalRet)}">${fmtSign(res.totalRet, 2, "%")}</div></div>
          <div class="kpi-box"><div class="kpi-label">買進持有報酬</div><div class="kpi-val ${clsSign(res.bhRet)}">${fmtSign(res.bhRet, 2, "%")}</div></div>
          <div class="kpi-box"><div class="kpi-label">交易勝率</div><div class="kpi-val">${res.winRate}%</div></div>
          <div class="kpi-box"><div class="kpi-label">最大回撤 (MDD)</div><div class="kpi-val down">${res.maxDD}%</div></div>
          <div class="kpi-box"><div class="kpi-label">交易次數 / 盈虧比</div><div class="kpi-val">${res.tradesCount} 次 / ${res.pf}</div></div>
        </div>` : `<div style="padding:20px;color:var(--text-dim);">資料不足無法回測</div>`}
      </div>

      ${res ? `
      <div class="grid-2x2">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">41</span><span class="card-title">策略淨值曲線 vs 買進持有（基期=100）</span></div></div>
          <div id="ch-bt-eq" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">42</span><span class="card-title">歷史逐筆交易紀錄</span></div></div>
          <div class="table-wrap" style="max-height:290px;overflow-y:auto;">
            <table class="data-tbl">
              <thead><tr><th>進場日</th><th>進場價</th><th>出場日</th><th>出場價</th><th>天數</th><th>單筆報酬</th></tr></thead>
              <tbody>
                ${res.trades.length ? res.trades.slice().reverse().map((t) => `
                  <tr>
                    <td>${t.entryDate}</td><td>${fmtNum(t.entryPx, 1)}</td>
                    <td>${t.exitDate}${t.closed ? "" : " (未平)"}</td><td>${fmtNum(t.exitPx, 1)}</td>
                    <td>${t.days} 日</td>
                    <td class="${clsSign(t.ret)}"><b>${fmtSign(t.ret, 2, "%")}</b></td>
                  </tr>`).join("") : `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);">此期間未觸發買賣訊號</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="card-foot">回測以收盤價模擬進出，歷史績效不代表未來獲利保證。</div>
        </div>
      </div>` : ""}`;

    document.querySelectorAll("[data-bt-strat]").forEach((b) => b.addEventListener("click", () => { btState.strategy = b.dataset.btStrat; renderBacktest(); }));
    document.getElementById("bt-fee")?.addEventListener("click", () => { btState.includeFee = !btState.includeFee; renderBacktest(); });

    if (res) {
      mountChart("ch-bt-eq")?.setOption({
        tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 13 } },
        legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 } },
        grid: { left: 54, right: 18, top: 32, bottom: 28 },
        xAxis: { type: "category", data: res.eqCurve.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
        yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11.5 } },
        series: [
          { name: "策略淨值", type: "line", data: res.eqCurve.map((x) => x.val), showSymbol: false, lineStyle: { color: p.up, width: 2.4 }, areaStyle: { color: "rgba(255,92,119,0.12)" } },
          { name: "買進持有", type: "line", data: res.bhCurve.map((x) => x.val), showSymbol: false, lineStyle: { color: p.accent, width: 1.8, type: "dashed" } },
        ],
      });
    }
  }

  // ═══════════════════════════════════════════════════════════
  // TAB: 雙股對比 (Card 41)
  // ═══════════════════════════════════════════════════════════
  function renderCompare() {
    const cmp = DATA.compare || {};
    const p = palette();
    if (!cmp.a || !cmp.b || cmp.error) {
      document.getElementById("tab-compare").innerHTML = `<div class="card"><div class="card-head"><span class="card-num">41</span><span class="card-title">雙股對比</span></div><div style="padding:20px;color:var(--text-muted);">${cmp.error || "暫無對比資料，請於上方輸入第二檔股票代號進行對比。"}</div></div>`;
      return;
    }
    const A = cmp.a;
    const B = cmp.b;

    function _cmpUrl(newB) {
      const clean = String(newB || "").trim().split(/\s+/)[0].toUpperCase();
      if (!clean) return;
      if (EMBED_MODE === "streamlit") {
        try { window.open(`/?nav=v2&stock=${encodeURIComponent(A.code)}&cmp=${encodeURIComponent(clean)}`, "_blank"); return; } catch (e) {}
      }
      const u = new URL(window.location.href);
      u.searchParams.set("cmp", clean);
      window.location.href = u.toString();
    }

    document.getElementById("tab-compare").innerHTML = `
      <div class="card" style="margin-bottom:14px;">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">41</span><span class="card-title">雙股對比</span><span class="card-sub">| ${A.code} ${A.name} vs ${B.code} ${B.name} · K線 · 走勢 · 六維 · 指標對照</span></div>
          <div class="ctrl-group">
            <span class="ctrl-label">對比股票</span>
            <input id="cmp-code-inp" class="scr-input" value="${B.code}" placeholder="代號" />
            <button class="seg-btn active" id="btn-cmp-go">比較</button>
            <span class="ctrl-label" style="margin-left:6px;">區間</span>
            ${[60, 120, 250].map((n) => `<button class="seg-btn ${cmpPeriod === n ? "active" : ""}" data-cmp-p="${n}">${n} 日</button>`).join("")}
          </div>
        </div>
      </div>

      <div class="grid-cmp-top">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><b style="color:var(--accent);">${A.code} ${A.name}</b><b class="${clsSign(A.change)}">${fmtNum(A.close)}</b><span class="${clsSign(A.change)}">${fmtSign(A.change_pct, 2, "%")}</span></div>
            <span class="badge badge-info">評分 ${A.score} (${A.grade}級)</span>
          </div>
          <div id="ch-cmp-ka" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><b style="color:var(--amber);">${B.code} ${B.name}</b><b class="${clsSign(B.change)}">${fmtNum(B.close)}</b><span class="${clsSign(B.change)}">${fmtSign(B.change_pct, 2, "%")}</span></div>
            <span class="badge badge-warn">評分 ${B.score} (${B.grade}級)</span>
          </div>
          <div id="ch-cmp-kb" class="chart-box"></div>
        </div>
      </div>

      <div class="grid-cmp-bot">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-title">相對報酬走勢比較（基期=100）</span></div></div>
          <div id="ch-cmp-norm" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-title">六維雷達對照</span></div></div>
          <div id="ch-cmp-radar" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-title">關鍵指標左右對照</span></div></div>
          <div class="table-wrap">
            <table class="data-tbl">
              <thead><tr><th>項目</th><th style="color:var(--accent);">${A.code} ${A.name}</th><th style="color:var(--amber);">${B.code} ${B.name}</th></tr></thead>
              <tbody>
                <tr><td>收盤價</td><td class="${clsSign(A.change)}"><b>${fmtNum(A.close)}</b></td><td class="${clsSign(B.change)}"><b>${fmtNum(B.close)}</b></td></tr>
                <tr><td>今日漲跌</td><td class="${clsSign(A.change)}">${fmtSign(A.change_pct, 2, "%")}</td><td class="${clsSign(B.change)}">${fmtSign(B.change_pct, 2, "%")}</td></tr>
                <tr><td>綜合評分 / 等級</td><td><b>${A.score} (${A.grade})</b></td><td><b>${B.score} (${B.grade})</b></td></tr>
                <tr><td>主力燈號</td><td>${A.lamp === "green" ? "🟢 偏多" : A.lamp === "red" ? "🔴 警戒" : "🟡 中性"}</td><td>${B.lamp === "green" ? "🟢 偏多" : B.lamp === "red" ? "🔴 警戒" : "🟡 中性"}</td></tr>
                <tr><td>本益比 / 淨值比</td><td>${A.per ?? "--"} / ${A.pbr ?? "--"}</td><td>${B.per ?? "--"} / ${B.pbr ?? "--"}</td></tr>
                <tr><td>近5日三大法人</td><td class="${clsSign(A.inst_5d)}">${fmtInt(A.inst_5d)} 張</td><td class="${clsSign(B.inst_5d)}">${fmtInt(B.inst_5d)} 張</td></tr>
                <tr><td>融資使用率</td><td>${A.margin_util != null ? A.margin_util + "%" : "--"}</td><td>${B.margin_util != null ? B.margin_util + "%" : "--"}</td></tr>
                <tr><td>近5日均當沖</td><td>${A.avg_dt_5d != null ? A.avg_dt_5d + "%" : "--"}</td><td>${B.avg_dt_5d != null ? B.avg_dt_5d + "%" : "--"}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>`;

    document.querySelectorAll("[data-cmp-p]").forEach((b) => b.addEventListener("click", () => { cmpPeriod = Number(b.dataset.cmpP); renderCompare(); }));
    document.getElementById("btn-cmp-go")?.addEventListener("click", () => _cmpUrl(document.getElementById("cmp-code-inp")?.value));
    document.getElementById("cmp-code-inp")?.addEventListener("keydown", (e) => { if (e.key === "Enter") _cmpUrl(e.target.value); });

    const drawMiniK = (cid, st) => {
      const arr = (st.daily || []).slice(-cmpPeriod);
      mountChart(cid)?.setOption({
        tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
        grid: [{ left: 48, right: 14, top: 14, height: "60%" }, { left: 48, right: 14, top: "78%", height: "16%" }],
        xAxis: [
          { type: "category", data: arr.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 10 }, axisLine: { lineStyle: { color: p.grid } } },
          { type: "category", gridIndex: 1, data: arr.map((x) => x.date.slice(5)), axisLabel: { show: false }, axisLine: { lineStyle: { color: p.grid } } },
        ],
        yAxis: [
          { scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10.5 } },
          { gridIndex: 1, splitNumber: 2, splitLine: { show: false }, axisLabel: { show: false } },
        ],
        series: [
          { name: "K線", type: "candlestick", data: arr.map((r) => [r.o, r.c, r.l, r.h]), itemStyle: { color: p.up, color0: p.down, borderColor: p.up, borderColor0: p.down } },
          { name: "MA20", type: "line", data: arr.map((r) => r.ma20), showSymbol: false, lineStyle: { color: p.amber, width: 1.4 } },
          { name: "MA60", type: "line", data: arr.map((r) => r.ma60), showSymbol: false, lineStyle: { color: p.purple, width: 1.3, type: "dashed" } },
          { name: "量", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: arr.map((r) => ({ value: r.v, itemStyle: { color: r.c >= r.o ? "rgba(255,92,119,0.6)" : "rgba(34,197,94,0.6)" } })) },
        ],
      });
    };
    drawMiniK("ch-cmp-ka", A);
    drawMiniK("ch-cmp-kb", B);

    // Normalized return comparison
    const aArr = (A.daily || []).slice(-cmpPeriod);
    const bMap = Object.fromEntries((B.daily || []).map((x) => [x.date, x.c]));
    const aBase = aArr[0]?.c || 1;
    const bFirstDate = aArr.find((x) => bMap[x.date] != null)?.date;
    const bBase = bFirstDate ? bMap[bFirstDate] : 1;
    mountChart("ch-cmp-norm")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 } },
      grid: { left: 48, right: 16, top: 30, bottom: 26 },
      xAxis: { type: "category", data: aArr.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 10.5 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
      series: [
        { name: `${A.code} ${A.name}`, type: "line", data: aArr.map((x) => Number(((x.c / aBase) * 100).toFixed(1))), showSymbol: false, lineStyle: { color: p.accent, width: 2.2 } },
        { name: `${B.code} ${B.name}`, type: "line", data: aArr.map((x) => (bMap[x.date] != null ? Number(((bMap[x.date] / bBase) * 100).toFixed(1)) : null)), showSymbol: false, lineStyle: { color: p.amber, width: 2.2 } },
      ],
    });

    // Overlay Radar
    const rLabels = ["法人", "動能", "趨勢", "籌碼", "流動", "波動"];
    mountChart("ch-cmp-radar")?.setOption({
      tooltip: { backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 } },
      radar: {
        radius: "58%", center: ["50%", "55%"],
        indicator: rLabels.map((l) => ({ name: l, max: 100 })),
        axisName: { color: p.text, fontSize: 12, fontWeight: 700 },
        splitLine: { lineStyle: { color: p.grid } }, axisLine: { lineStyle: { color: p.grid } },
      },
      series: [{
        type: "radar",
        data: [
          { name: `${A.code} ${A.name}`, value: A.radar_values || [], areaStyle: { color: "rgba(139,149,255,0.22)" }, lineStyle: { color: p.accent, width: 2 }, itemStyle: { color: p.accent } },
          { name: `${B.code} ${B.name}`, value: B.radar_values || [], areaStyle: { color: "rgba(245,158,11,0.20)" }, lineStyle: { color: p.amber, width: 2 }, itemStyle: { color: p.amber } },
        ],
      }],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB: 新聞情緒 (Card 33)
  // ═══════════════════════════════════════════════════════════
  function renderNewsSentiment() {
    const ns = DATA.news_sentiment || { total: 0, bull: 0, bear: 0, neutral: 0, net_score: 0, overall_label: "中性", summary: "", daily_series: [], items: [] };
    const p = palette();

    document.getElementById("tab-news").innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">33</span><span class="card-title">新聞情緒分析</span><span class="card-sub">| 近期新聞 × 股價</span></div>
          <span class="badge ${ns.net_score >= 2 ? "badge-bull" : ns.net_score <= -2 ? "badge-bear" : "badge-info"}">整體情緒 ${ns.net_score > 0 ? "+" : ""}${ns.net_score}（${ns.overall_label}）</span>
        </div>

        <div class="grid-news">
          <div>
            <div id="ch-news-senti" class="chart-box-lg" style="height:400px;"></div>
          </div>

          <div style="display:flex;flex-direction:column;gap:10px;min-width:0;">
            <div style="background:var(--bg-card-inner);border:1px solid var(--border-card);border-radius:12px;padding:12px;font-size:14px;line-height:1.65;color:var(--text-main);">
              ${ns.summary || "暫無摘要"}
            </div>
            <div class="news-list">
              ${(ns.items || []).length ? ns.items.map((it) => {
                const bCls = it.sentiment === "利多" ? "badge-bull" : it.sentiment === "利空" ? "badge-bear" : "badge-info";
                return `
                  <a class="news-card" href="${it.link || "#"}" target="_blank" rel="noopener noreferrer">
                    <span class="badge ${bCls}" style="padding:2px 8px;font-size:11.5px;">${it.sentiment}</span>
                    <div class="news-title">${it.title}</div>
                    <div class="news-meta">${it.time_str} · ${it.source}</div>
                  </a>`;
              }).join("") : `<div style="padding:20px;text-align:center;color:var(--text-dim);">查無近期相關新聞</div>`}
            </div>
          </div>
        </div>

        <div class="card-foot">
          共 ${ns.total} 則新聞（Google News RSS 詞典判讀）｜ 利多 <b class="up">${ns.bull}</b> · 利空 <b class="down">${ns.bear}</b> · 中性 <b>${ns.neutral}</b> ｜ 新聞標題判讀可能誤判，請點擊卡片閱讀原文。
        </div>
      </div>`;

    const ds = ns.daily_series || [];
    mountChart("ch-news-senti")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12.5 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 12 } },
      grid: { left: 48, right: 52, top: 34, bottom: 28 },
      xAxis: { type: "category", data: ds.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 11 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "情緒", nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 11 } },
        { type: "value", name: "收盤", scale: true, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 11 } },
      ],
      series: [
        { name: "情緒分數", type: "bar", barMaxWidth: 26, data: ds.map((x) => ({ value: x.score, itemStyle: { color: x.score >= 0 ? "rgba(255,92,119,0.78)" : "rgba(34,197,94,0.78)", borderRadius: [4, 4, 0, 0] } })) },
        { name: "收盤價", type: "line", yAxisIndex: 1, data: ds.map((x) => x.close), symbolSize: 5, lineStyle: { color: "#facc15", width: 2.2 }, itemStyle: { color: "#facc15" } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB: 條件選股 (Card 42)
  // ═══════════════════════════════════════════════════════════
  function renderScreener() {
    const scr = DATA.screener || { updated_at: "", total_market: 0, rows: [] };
    const allRows = scr.rows || [];

    const minY = parseFloat(scrState.minYield);
    const maxPE = parseFloat(scrState.maxPE);
    const maxPB = parseFloat(scrState.maxPB);
    const minT = parseFloat(scrState.minTurnover);
    const minTech = parseFloat(scrState.minTech);

    const filtered = allRows.filter((r) => {
      if (scrState.market !== "all" && r.market !== scrState.market) return false;
      if (!Number.isNaN(minY) && (r.yield == null || r.yield < minY)) return false;
      if (!Number.isNaN(maxPE) && (r.pe == null || r.pe > maxPE)) return false;
      if (!Number.isNaN(maxPB) && (r.pb == null || r.pb > maxPB)) return false;
      if (!Number.isNaN(minT) && (r.turnover_b == null || r.turnover_b < minT)) return false;
      if (scrState.instOnly && (r.inst_net == null || r.inst_net <= 0)) return false;
      if (scrState.kdGolden && !r.kd_golden) return false;
      if (!Number.isNaN(minTech) && (r.tech_score == null || r.tech_score < minTech)) return false;
      return true;
    }).sort((a, b) => (b.tech_score ?? -1) - (a.tech_score ?? -1) || (b.turnover_b - a.turnover_b));

    const shown = filtered.slice(0, scrState.limit);

    document.getElementById("tab-screener").innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">42</span><span class="card-title">條件選股</span><span class="card-sub">| 全市場快篩（殖利率 · 本益比 · 淨值比 · 法人）＋ 前50熱門股深度篩（技術評分 · KD金叉）</span></div>
          <span class="badge badge-info">符合 ${filtered.length} 檔（顯示 ${shown.length}）</span>
        </div>

        <div class="scr-bar">
          <label class="scr-field">市場
            <select id="scr-mkt" class="scr-select">
              <option value="all" ${scrState.market === "all" ? "selected" : ""}>上市+上櫃</option>
              <option value="上市" ${scrState.market === "上市" ? "selected" : ""}>上市</option>
              <option value="上櫃" ${scrState.market === "上櫃" ? "selected" : ""}>上櫃</option>
            </select>
          </label>
          <label class="scr-field">殖利率 ≥ <input id="scr-y" class="scr-input" value="${scrState.minYield}" placeholder="不限" /> %</label>
          <label class="scr-field">本益比 ≤ <input id="scr-pe" class="scr-input" value="${scrState.maxPE}" placeholder="不限" /></label>
          <label class="scr-field">淨值比 ≤ <input id="scr-pb" class="scr-input" value="${scrState.maxPB}" placeholder="不限" /></label>
          <label class="scr-field">成交值 ≥ <input id="scr-tv" class="scr-input" value="${scrState.minTurnover}" placeholder="1" /> 億</label>
          <label class="scr-field">評分 ≥ <input id="scr-ts" class="scr-input" value="${scrState.minTech}" placeholder="不限" /></label>
          <label class="scr-field" style="cursor:pointer;"><input type="checkbox" id="scr-inst" ${scrState.instOnly ? "checked" : ""} /> 三大法人買超</label>
          <label class="scr-field" style="cursor:pointer;"><input type="checkbox" id="scr-kd" ${scrState.kdGolden ? "checked" : ""} /> KD 金叉 (近3日)</label>
          <label class="scr-field">取前
            <select id="scr-lim" class="scr-select">
              ${[20, 30, 50, 100].map((n) => `<option value="${n}" ${scrState.limit === n ? "selected" : ""}>${n}</option>`).join("")}
            </select> 檔
          </label>
          <button class="seg-btn active" id="scr-apply">套用篩選</button>
          <button class="seg-btn" id="scr-reset">重設</button>
          <button class="seg-btn" id="scr-csv">匯出 CSV</button>
        </div>

        <div class="table-wrap" style="max-height:480px;overflow-y:auto;">
          <table class="data-tbl">
            <thead>
              <tr><th>代號</th><th>名稱</th><th>市場</th><th>收盤</th><th>漲跌%</th><th>成交值(億)</th><th>殖利率%</th><th>本益比</th><th>淨值比</th><th>法人(張)</th><th>技術評分</th><th>KD(9)</th><th>操作</th></tr>
            </thead>
            <tbody>
              ${shown.length ? shown.map((r) => `
                <tr>
                  <td><b>${r.code}</b></td>
                  <td><b>${r.name}</b></td>
                  <td>${r.market}</td>
                  <td class="${clsSign(r.chg_pct)}"><b>${fmtNum(r.close)}</b></td>
                  <td class="${clsSign(r.chg_pct)}"><b>${fmtSign(r.chg_pct, 2, "%")}</b></td>
                  <td>${fmtNum(r.turnover_b, 1)}</td>
                  <td>${r.yield != null ? r.yield.toFixed(2) : "--"}</td>
                  <td>${r.pe != null ? r.pe.toFixed(1) : "--"}</td>
                  <td>${r.pb != null ? r.pb.toFixed(2) : "--"}</td>
                  <td class="${clsSign(r.inst_net)}">${r.inst_net != null ? (r.inst_net > 0 ? "+" : "") + fmtInt(r.inst_net) : "--"}</td>
                  <td><b>${r.tech_score != null ? r.tech_score : "--"}</b></td>
                  <td>${r.kd_k != null ? `${r.kd_golden ? '<span class="up">金叉 </span>' : ""}K${r.kd_k}/D${r.kd_d}` : "--"}</td>
                  <td>
                    <button class="seg-btn" data-scr-go="${r.code}">分析</button>
                    <button class="seg-btn" data-scr-cmp="${r.code}">對比</button>
                  </td>
                </tr>`).join("") : `<tr><td colspan="13" style="text-align:center;color:var(--text-dim);padding:24px;">沒有符合條件的個股，請放寬篩選條件</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="card-foot">
          全市場掃描 ${scr.total_market} 檔（精選成交值前 ${allRows.length} 檔快篩，前 50 大熱門股含即時 KD 與技術評分）｜ 快照更新：${scr.updated_at}
        </div>
      </div>`;

    const applyScr = () => {
      scrState.market = document.getElementById("scr-mkt")?.value || "all";
      scrState.minYield = document.getElementById("scr-y")?.value.trim() || "";
      scrState.maxPE = document.getElementById("scr-pe")?.value.trim() || "";
      scrState.maxPB = document.getElementById("scr-pb")?.value.trim() || "";
      scrState.minTurnover = document.getElementById("scr-tv")?.value.trim() || "";
      scrState.minTech = document.getElementById("scr-ts")?.value.trim() || "";
      scrState.instOnly = !!document.getElementById("scr-inst")?.checked;
      scrState.kdGolden = !!document.getElementById("scr-kd")?.checked;
      scrState.limit = Number(document.getElementById("scr-lim")?.value || 30);
      renderScreener();
    };
    document.getElementById("scr-apply")?.addEventListener("click", applyScr);
    document.getElementById("scr-mkt")?.addEventListener("change", applyScr);
    document.getElementById("scr-inst")?.addEventListener("change", applyScr);
    document.getElementById("scr-kd")?.addEventListener("change", applyScr);
    document.getElementById("scr-lim")?.addEventListener("change", applyScr);
    document.getElementById("scr-reset")?.addEventListener("click", () => {
      scrState = { market: "all", minYield: "", maxPE: "", maxPB: "", minTurnover: "1", instOnly: false, kdGolden: false, minTech: "", limit: 30 };
      renderScreener();
    });
    document.getElementById("scr-csv")?.addEventListener("click", () => {
      const hdr = ["代號", "名稱", "市場", "收盤", "漲跌%", "成交值(億)", "殖利率%", "本益比", "淨值比", "法人(張)", "技術評分", "K9", "D9", "KD金叉"];
      const lines = [hdr.join(",")].concat(filtered.map((r) => [r.code, r.name, r.market, r.close, r.chg_pct, r.turnover_b, r.yield ?? "", r.pe ?? "", r.pb ?? "", r.inst_net ?? "", r.tech_score ?? "", r.kd_k ?? "", r.kd_d ?? "", r.kd_golden ? "Y" : "N"].join(",")));
      const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `台股條件選股_${scr.updated_at.slice(0, 10)}.csv`;
      a.click();
    });
    document.querySelectorAll("[data-scr-go]").forEach((b) => b.addEventListener("click", () => navigateStock(b.dataset.scrGo)));
    document.querySelectorAll("[data-scr-cmp]").forEach((b) => b.addEventListener("click", () => {
      const c = b.dataset.scrCmp;
      if (EMBED_MODE === "streamlit") {
        try { window.open(`/?nav=v2&stock=${encodeURIComponent(DATA.meta.code)}&cmp=${encodeURIComponent(c)}`, "_blank"); return; } catch (e) {}
      }
      const u = new URL(window.location.href);
      u.searchParams.set("cmp", c);
      window.location.href = u.toString();
    }));
  }

  window.addEventListener("resize", () => {
    Object.values(charts).forEach((c) => { try { c && c.resize(); } catch (e) {} });
  });

  document.body.className = theme === "light" ? "theme-light" : "theme-dark";
  buildShell();
})();
