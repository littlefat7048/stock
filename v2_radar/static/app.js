(function () {
  const DATA = window.__V2_DATA__ || {};
  const OPTIONS = window.__V2_OPTIONS__ || [];
  const EMBED_MODE = window.__V2_EMBED_MODE__ || "streamlit";

  const charts = {};
  let activeTab = "overview";
  let theme = localStorage.getItem("v2_theme") || "dark";
  let wbState = {
    tf: "daily",
    count: 120,
    showMA: true,
    showBB: true,
    showPattern: true,
    subInd: "atr",
    drawTool: null, // 'trend' | 'hline' | 'fib'
    pendingPt: null,
  };
  let starPeriod = "20d"; // '1d' | '20d' | '60d'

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
      text: isLight ? "#1e293b" : "#dce4ff",
      muted: isLight ? "#64748b" : "#8b98be",
      grid: isLight ? "rgba(15,23,42,0.08)" : "rgba(139,149,255,0.10)",
      bgTip: isLight ? "rgba(255,255,255,0.96)" : "rgba(15,21,46,0.96)",
      borderTip: isLight ? "#cbd5e1" : "rgba(139,149,255,0.35)",
      up: "#ff5c77",
      down: "#22c55e",
      accent: isLight ? "#4f46e5" : "#8b95ff",
      amber: "#f59e0b",
      cyan: "#38bdf8",
      purple: "#a78bfa",
    };
  }

  function svgRing(pct, color, size = 66) {
    const val = Math.max(0, Math.min(100, Number(pct) || 0));
    const r = (size - 10) / 2;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - val / 100);
    return `
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(148,163,200,0.16)" stroke-width="6"/>
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="6"
          stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
          transform="rotate(-90 ${size / 2} ${size / 2})"/>
        <text x="50%" y="54%" text-anchor="middle" fill="currentColor" font-size="14" font-weight="800">${Math.round(val)}%</text>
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
    try {
      return JSON.parse(localStorage.getItem(getDrawKey()) || "[]");
    } catch (e) {
      return [];
    }
  }
  function saveDrawings(arr) {
    try {
      localStorage.setItem(getDrawKey(), JSON.stringify(arr));
    } catch (e) {}
  }

  function mountChart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    if (charts[id]) {
      charts[id].dispose();
    }
    const inst = echarts.init(el, null, { renderer: "canvas" });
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
      { id: "constellation", icon: "☆", label: "產業星鏈", tag: "產業" },
      { id: "fundamentals", icon: "💲", label: "基本面", tag: "基本面" },
      { id: "chiprisk", icon: "🛡", label: "籌碼風險", tag: "籌碼" },
    ];
    const phase2Items = [
      { icon: "📊", label: "財報估值", tag: "Phase 2" },
      { icon: "🤖", label: "AI 研判", tag: "Phase 2" },
      { icon: "🧪", label: "策略回測", tag: "Phase 2" },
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
            <div style="height:6px;"></div>
            ${phase2Items.map((it) => `
              <button class="nav-btn phase2" title="第二階段擴充功能">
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
                  ? `<div class="search-pill" style="padding:6px 14px;"><span style="font-size:15px;font-weight:900;color:var(--accent);">${m.code}</span><span class="search-stock-name" style="color:var(--text-main);font-size:14px;">${m.name}</span><span style="font-size:11px;color:var(--text-dim);">· ${m.market}</span></div>`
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
              <span>主題：${theme === "dark" ? "靛夜" : "亮白"} ｜ 更新：${m.generated_at}</span>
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
              <span style="font-size:11px;color:var(--text-dim);flex-shrink:0;">⭐ 快選：</span>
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
              <div class="kpi-box"><div class="kpi-label">最新交易日</div><div class="kpi-val" style="font-size:13px;">${k.latest_date}</div></div>
              <div class="kpi-box"><div class="kpi-label">資料筆數</div><div class="kpi-val">${k.data_count} 日</div></div>
            </div>
          </section>

          <div id="tab-overview" class="tab-pane ${activeTab === "overview" ? "active" : ""}"></div>
          <div id="tab-momentum" class="tab-pane ${activeTab === "momentum" ? "active" : ""}"></div>
          <div id="tab-workbench" class="tab-pane ${activeTab === "workbench" ? "active" : ""}"></div>
          <div id="tab-constellation" class="tab-pane ${activeTab === "constellation" ? "active" : ""}"></div>
          <div id="tab-fundamentals" class="tab-pane ${activeTab === "fundamentals" ? "active" : ""}"></div>
          <div id="tab-chiprisk" class="tab-pane ${activeTab === "chiprisk" ? "active" : ""}"></div>

          <div class="global-footer">
            台股 AI 儀表板 V2 · FinMind 官方日資料優先、Yahoo Finance 備援 ｜ 分數為規則指標，機率圖為歷史報酬常態統計情境，僅供技術與籌碼研究參考，不構成投資建議。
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
        document.querySelectorAll("[data-tab]").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-tab") === activeTab);
        });
        document.querySelectorAll(".tab-pane").forEach((p) => {
          p.classList.toggle("active", p.id === `tab-${activeTab}`);
        });
        renderActiveTab();
      });
    });

    const doSearch = () => {
      const inp = document.getElementById("stock-input");
      if (inp && inp.value.trim()) navigateStock(inp.value);
    };
    document.getElementById("btn-analyze")?.addEventListener("click", doSearch);
    document.getElementById("stock-input")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doSearch();
    });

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

    // Export handlers
    document.getElementById("exp-dash-png")?.addEventListener("click", async () => {
      if (typeof html2canvas === "undefined") return alert("載入截圖元件中，請稍候再試");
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
      const header = ["日期", "開盤", "最高", "最低", "收盤", "成交量(張)", "MA5", "MA10", "MA20", "MA60", "RSI14", "ATR14", "BIAS20"];
      const lines = [header.join(",")].concat(
        rows.map((r) => [r.date, r.o, r.h, r.l, r.c, r.v, r.ma5 ?? "", r.ma10 ?? "", r.ma20 ?? "", r.ma60 ?? "", r.rsi ?? "", r.atr ?? "", r.bias ?? ""].join(","))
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
    else if (activeTab === "constellation") renderConstellation();
    else if (activeTab === "fundamentals") renderFundamentals();
    else if (activeTab === "chiprisk") renderChipRisk();
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 1: 總覽 (Cards 01 ~ 09)
  // ═══════════════════════════════════════════════════════════
  function renderOverview() {
    const ov = DATA.overview;
    const kl = DATA.kline;
    const p = palette();
    const badgeCls = ov.badge === "AI BULLISH" ? "badge-bull" : ov.badge === "AI CAUTION" ? "badge-warn" : "badge-info";

    document.getElementById("tab-overview").innerHTML = `
      <div class="grid-ov-top">
        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">01</span><span class="card-title">主K線圖</span><span class="card-sub">| AI 主力行為判讀系統</span></div>
            <span class="card-sub">20日VWAP ${fmtNum(kl.vwap20)}</span>
          </div>
          <div id="ch-ov-kline" class="chart-box"></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">02</span><span class="card-title">AI 決策核心</span></div></div>
          <div><span class="badge ${badgeCls}">⚠ ${ov.badge}</span></div>
          ${(ov.risk_flags || []).length ? `<div style="display:flex;flex-wrap:wrap;gap:4px;">${ov.risk_flags.map((fl) => `<span style="font-size:10.5px;padding:2px 7px;border-radius:999px;background:var(--amber-bg);color:var(--amber);font-weight:700;">${fl}</span>`).join("")}</div>` : ""}
          <div class="kv-list">
            <div class="kv-row"><span class="kv-k">趨勢判斷</span><span class="kv-v">${ov.trend_text}</span></div>
            <div class="kv-row"><span class="kv-k">短線狀態</span><span class="kv-v">${ov.short_state}</span></div>
            <div class="kv-row"><span class="kv-k">主力行為</span><span class="kv-v ${ov.inst_5d < 0 ? "down" : "up"}">${ov.main_phrase}</span></div>
            <div class="kv-row"><span class="kv-k">籌碼結構</span><span class="kv-v">${ov.chip_structure}</span></div>
            <div class="kv-row"><span class="kv-k">近5日當沖</span><span class="kv-v warn">${ov.day_trade_risk}%</span></div>
            <div class="kv-row"><span class="kv-k">ATR 防守參考</span><span class="kv-v">${ov.atr_stop ? fmtNum(ov.atr_stop, 1) : "--"}</span></div>
            <div class="kv-row"><span class="kv-k">支撐 / 壓力</span><span class="kv-v">${fmtNum(kl.support, 1)} / ${fmtNum(kl.resistance, 1)}</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">03</span><span class="card-title">多維度判讀</span></div></div>
          <div style="text-align:center;font-weight:800;font-size:13px;">綜合評分：${ov.overall_score} / 100</div>
          <div id="ch-ov-radar" class="chart-box-sm"></div>
          <div class="card-foot" style="display:flex;justify-content:space-between;">
            <span>總評等級：<b>${ov.grade} 級</b></span>
            <span>分數：<b>${ov.overall_score}</b></span>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">04</span><span class="card-title">AI 籌碼熱區</span></div></div>
          <div style="display:flex;flex-direction:column;gap:8px;flex:1;justify-content:center;">
            ${(ov.heat_zones || []).map((z) => `
              <div class="bar-row" style="margin:0;">
                <div class="bar-head">
                  <span style="color:${z.color};font-weight:700;">${z.label}</span>
                  <span><b>${z.pct}%</b></span>
                </div>
                <div style="font-size:10.5px;color:var(--text-dim);margin-bottom:2px;">價位 ${z.range}（${fmtInt(z.lots)}張）</div>
                <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, z.pct * 1.8)}%;background:${z.color};"></div></div>
              </div>`).join("")}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">05</span><span class="card-title">風險雷達圖</span></div></div>
          <div id="ch-ov-risk-radar" class="chart-box-sm"></div>
          <div class="card-foot" style="display:flex;justify-content:space-between;">
            <span>短線風險：<b>${ov.risk_radar.risk_level}</b></span>
            <span>指數：<b>${ov.risk_radar.risk_index}%</b></span>
          </div>
        </div>
      </div>

      <div class="grid-ov-bot">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">06</span><span class="card-title">累積型 AI 預測路徑</span></div></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11px;">
            <span style="color:var(--red);">● 上漲機率 ${ov.projection.p_up}%</span>
            <span style="color:var(--amber);">● 震盪機率 ${ov.projection.p_flat}%</span>
            <span style="color:var(--green);">● 下跌機率 ${ov.projection.p_down}%</span>
          </div>
          <div id="ch-ov-proj" class="chart-box-sm"></div>
          <div class="card-foot">60日歷史報酬常態情境：<b>${ov.projection.bias_label}</b>（年化漂移 ${fmtSign(ov.projection.ann_drift, 1, "%")}）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">07</span><span class="card-title">成交價格結構分布</span></div></div>
          <div id="ch-ov-struct" class="chart-box-sm"></div>
          <div class="card-foot">20日VWAP：<b>${fmtNum(kl.vwap20)}</b> ｜ 相對強弱：<b class="${clsSign(kl.vwap_diff_pct)}">${fmtSign(kl.vwap_diff_pct, 1, "%")}</b></div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">08</span><span class="card-title">法人行為計量</span><span class="card-sub">| 三大法人(張)</span></div></div>
          <div class="inst-split">
            <div id="ch-ov-inst" class="chart-box-sm"></div>
            <div class="table-wrap">
              <table class="data-tbl">
                <thead><tr><th>日期</th><th>外資</th><th>投信</th></tr></thead>
                <tbody>
                  ${(ov.inst_series || []).slice(-5).reverse().map((r) => `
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

    // Chart 01: Main K-line
    const recent = (kl.daily || []).slice(-70);
    const chK = mountChart("ch-ov-kline");
    chK?.setOption({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 10, itemHeight: 6, data: ["K線", "MA5", "MA20", "MA60"] },
      grid: [
        { left: 48, right: 16, top: 28, height: "58%" },
        { left: 48, right: 16, top: "74%", height: "18%" },
      ],
      xAxis: [
        { type: "category", data: recent.map((r) => r.date.slice(5)), axisLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { type: "category", gridIndex: 1, data: recent.map((r) => r.date.slice(5)), axisLabel: { show: false }, axisLine: { lineStyle: { color: p.grid } } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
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
            label: { fontSize: 10, position: "insideEndTop" },
            data: [
              { yAxis: kl.resistance, name: "壓力", lineStyle: { color: p.up, type: "dashed", width: 1 }, label: { formatter: `壓力 ${kl.resistance}`, color: p.up } },
              { yAxis: kl.vwap20, name: "VWAP", lineStyle: { color: p.cyan, type: "dotted", width: 1.2 }, label: { formatter: `均價 ${kl.vwap20}`, color: p.cyan } },
              { yAxis: kl.support, name: "支撐", lineStyle: { color: p.down, type: "dashed", width: 1 }, label: { formatter: `支撐 ${kl.support}`, color: p.down } },
            ],
          },
        },
        { name: "MA5", type: "line", data: recent.map((r) => r.ma5), showSymbol: false, lineStyle: { width: 1.2, color: "#60a5fa" } },
        { name: "MA20", type: "line", data: recent.map((r) => r.ma20), showSymbol: false, lineStyle: { width: 1.2, color: "#f59e0b" } },
        { name: "MA60", type: "line", data: recent.map((r) => r.ma60), showSymbol: false, lineStyle: { width: 1.2, color: "#a78bfa" } },
        {
          name: "成交量",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: recent.map((r) => ({ value: r.v, itemStyle: { color: r.c >= r.o ? "rgba(255,92,119,0.65)" : "rgba(34,197,94,0.65)" } })),
        },
      ],
    });

    // Chart 03: 6-axis Radar
    const chR = mountChart("ch-ov-radar");
    chR?.setOption({
      radar: {
        radius: "66%",
        indicator: ov.radar_5d.labels.map((l) => ({ name: l, max: 100 })),
        axisName: { color: p.muted, fontSize: 10 },
        splitArea: { areaStyle: { color: ["rgba(139,149,255,0.03)", "rgba(139,149,255,0.07)"] } },
        splitLine: { lineStyle: { color: p.grid } },
        axisLine: { lineStyle: { color: p.grid } },
      },
      series: [{
        type: "radar",
        data: [{ value: ov.radar_5d.values, areaStyle: { color: "rgba(255,92,119,0.28)" }, lineStyle: { color: p.up, width: 2 }, itemStyle: { color: p.up } }],
      }],
    });

    // Chart 05: Risk Radar
    const chRR = mountChart("ch-ov-risk-radar");
    chRR?.setOption({
      radar: {
        radius: "64%",
        indicator: ov.risk_radar.labels.map((l) => ({ name: l, max: 100 })),
        axisName: { color: p.muted, fontSize: 10 },
        splitLine: { lineStyle: { color: p.grid } },
        axisLine: { lineStyle: { color: p.grid } },
      },
      series: [{
        type: "radar",
        data: [{ value: ov.risk_radar.values, areaStyle: { color: "rgba(56,189,248,0.26)" }, lineStyle: { color: p.cyan, width: 2 }, itemStyle: { color: p.cyan } }],
      }],
    });

    // Chart 06: Projection
    const chP = mountChart("ch-ov-proj");
    const pdays = ov.projection.days || [];
    chP?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      grid: { left: 46, right: 12, top: 12, bottom: 22 },
      xAxis: { type: "category", data: pdays.map((d) => d.day), axisLabel: { color: p.muted, fontSize: 10, interval: 2 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
      series: [
        { name: "樂觀上緣", type: "line", data: pdays.map((d) => d.up), showSymbol: false, lineStyle: { color: p.up, width: 1.8 } },
        { name: "中性路徑", type: "line", data: pdays.map((d) => d.mid), showSymbol: false, lineStyle: { color: p.amber, width: 1.5, type: "dashed" } },
        { name: "保守下緣", type: "line", data: pdays.map((d) => d.down), showSymbol: false, lineStyle: { color: p.down, width: 1.8 } },
      ],
    });

    // Chart 07: Price structure stacked area
    const chS = mountChart("ch-ov-struct");
    const ps = ov.price_struct || [];
    chS?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 10, itemHeight: 6 },
      grid: { left: 42, right: 10, top: 24, bottom: 22 },
      xAxis: { type: "category", data: ps.map((x) => x.date), axisLabel: { color: p.muted, fontSize: 10 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
      series: [
        { name: "獲利區", type: "bar", stack: "s", data: ps.map((x) => x.profit), itemStyle: { color: "#3b82f6" } },
        { name: "平盤區", type: "bar", stack: "s", data: ps.map((x) => x.mid), itemStyle: { color: "#f59e0b" } },
        { name: "套牢區", type: "bar", stack: "s", data: ps.map((x) => x.trap), itemStyle: { color: "#22c55e" } },
      ],
    });

    // Chart 08: Inst bars
    const chI = mountChart("ch-ov-inst");
    const iser = (ov.inst_series || []).slice(-10);
    chI?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 8, itemHeight: 6 },
      grid: { left: 42, right: 8, top: 24, bottom: 22 },
      xAxis: { type: "category", data: iser.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 9 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 9 } },
      series: [
        { name: "外資", type: "bar", data: iser.map((x) => x.foreign), itemStyle: { color: p.accent } },
        { name: "投信", type: "bar", data: iser.map((x) => x.trust), itemStyle: { color: p.up } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 2: 主力動能 (Cards 10 ~ 18)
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
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:10px;">
            <div class="bar-row"><div class="bar-head"><span>多方能量</span><b class="up">${mom.bull_energy}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.bull_energy}%;background:${p.up};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>空方能量</span><b class="down">${mom.bear_energy}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.bear_energy}%;background:${p.down};"></div></div></div>
          </div>
          <div class="card-foot">多空比：<b>${mom.energy_ratio}x</b>（20日紅K量/黑K量）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">11</span><span class="card-title">健康度綜合評估</span></div></div>
          <div class="ring-grid-2x2">
            ${mom.health_rings.map((r) => `<div class="ring-item">${svgRing(r.val, r.color, 60)}<div class="ring-label">${r.label}</div></div>`).join("")}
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
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:8px;">
            <div class="bar-row"><div class="bar-head"><span>散戶情緒（資+當沖）</span><b>${mom.sentiment.retail}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.retail}%;background:${p.amber};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>法人情緒（買賣超）</span><b>${mom.sentiment.inst}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.inst}%;background:${p.cyan};"></div></div></div>
            <div class="bar-row"><div class="bar-head"><span>主力綜合情緒</span><b>${mom.sentiment.main}%</b></div><div class="bar-track"><div class="bar-fill" style="width:${mom.sentiment.main}%;background:${p.accent};"></div></div></div>
          </div>
          <div class="card-foot">全規則實算（無缺漏 NaN）</div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">14</span><span class="card-title">AI 信心維度</span></div></div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <span style="font-size:11px;color:var(--text-dim);">CONFIDENCE</span>
            <span style="font-size:18px;font-weight:800;color:var(--accent);">${mom.confidence.overall}%</span>
          </div>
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
          <div id="ch-mom-cum" style="width:100%;height:90px;"></div>
        </div>
      </div>

      <div class="grid-mom-bot">
        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">16</span><span class="card-title">買賣力分布圖</span><span class="card-sub">| 法人 vs 非法人（近20日平均）</span></div></div>
          <div class="ring-grid-2x2">
            <div class="ring-item">${svgRing(mom.inst_buy_pct, "#f59e0b", 66)}<div class="ring-label">法人買進占比</div></div>
            <div class="ring-item">${svgRing(mom.non_inst_buy_pct, "#60a5fa", 66)}<div class="ring-label">非法人買進占比</div></div>
            <div class="ring-item">${svgRing(mom.inst_sell_pct, "#ff5c77", 66)}<div class="ring-label">法人賣出占比</div></div>
            <div class="ring-item">${svgRing(mom.non_inst_sell_pct, "#22c55e", 66)}<div class="ring-label">非法人賣出占比</div></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">17</span><span class="card-title">多空強度分布</span></div></div>
          <div class="ring-grid-3" style="flex:1;align-items:center;">
            <div class="ring-item">${svgRing(mom.strength_rings.bull, "#ff5c77", 74)}<div class="ring-label">多方強度</div></div>
            <div class="ring-item">${svgRing(mom.strength_rings.bear, "#22c55e", 74)}<div class="ring-label">空方強度</div></div>
            <div class="ring-item">${svgRing(mom.strength_rings.vol, "#8b95ff", 74)}<div class="ring-label">量能強度</div></div>
          </div>
          <div class="card-foot" style="text-align:center;">信號等級：<b>${mom.strength_rings.rank} 級區</b>（1 級最強 ～ 5 級最弱，綜合評分 ${mom.strength_rings.score}）</div>
        </div>

        <div class="card">
          <div class="card-head">
            <div class="card-title-wrap"><span class="card-num">18</span><span class="card-title">主力追蹤總評</span></div>
            <span class="badge badge-info">規則語意判讀</span>
          </div>
          <div style="padding:12px 0;font-size:20px;font-weight:900;">
            主力語意：<span style="color:${mom.lamp === "green" ? p.up : mom.lamp === "red" ? p.down : p.amber};">${ov.main_phrase}</span>
          </div>
          <div style="font-size:13px;color:var(--text-muted);line-height:1.7;flex:1;">${mom.summary_text}</div>
        </div>
      </div>`;

    const chCum = mountChart("ch-mom-cum");
    const iser = ov.inst_series || [];
    chCum?.setOption({
      grid: { left: 4, right: 4, top: 6, bottom: 6 },
      xAxis: { type: "category", show: false, data: iser.map((x) => x.date) },
      yAxis: { type: "value", show: false, scale: true },
      series: [{ type: "line", data: iser.map((x) => x.cum_total), showSymbol: false, lineStyle: { color: p.accent, width: 2 }, areaStyle: { color: "rgba(139,149,255,0.18)" } }],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 3: K線工作台 (Card 39 + Interactive Drawing)
  // ═══════════════════════════════════════════════════════════
  function renderWorkbench() {
    const pats = DATA.kline.patterns || [];
    document.getElementById("tab-workbench").innerHTML = `
      <div class="card">
        <div class="card-head">
          <div class="card-title-wrap"><span class="card-num">39</span><span class="card-title">K 線工作台</span><span class="card-sub">| 日/週/月K · 布林通道 · ATR/OBV/DMI/乖離率 · 互動畫線 · 型態辨識</span></div>
          <button class="seg-btn" id="btn-mob-draw" style="display:none;">✎ 畫線工具</button>
        </div>

        <div class="wb-controls">
          <div class="ctrl-group">
            <span class="ctrl-label">週期</span>
            ${["daily:日K", "weekly:週K", "monthly:月K"].map((s) => {
              const [k, lb] = s.split(":");
              return `<button class="seg-btn ${wbState.tf === k ? "active" : ""}" data-wb-tf="${k}">${lb}</button>`;
            }).join("")}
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
            ${["atr:ATR", "obv:OBV", "dmi:DMI", "bias:乖離率"].map((s) => {
              const [k, lb] = s.split(":");
              return `<button class="seg-btn ${wbState.subInd === k ? "active" : ""}" data-wb-sub="${k}">${lb}</button>`;
            }).join("")}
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

        <div id="wb-hint" style="font-size:11.5px;color:var(--accent);display:${wbState.drawTool ? "block" : "none"};">
          ✎ 畫線模式已啟用（${wbState.drawTool === "hline" ? "點選圖上 1 個點即可畫水平線" : "依序點選圖上 2 個點建立線段，再次點擊按鈕可取消"}），畫線會自動儲存於本機瀏覽器。
        </div>

        <div id="ch-wb-main" class="chart-box-xl"></div>

        <div class="card-foot">
          <div><b>近期辨識型態：</b>${pats.length ? pats.slice(0, 8).map((x) => `<span style="margin-right:10px;color:${x.bias === "bull" ? "var(--red)" : x.bias === "bear" ? "var(--green)" : "var(--amber)"};">${x.date.slice(5)} ${x.short_name || x.name}</span>`).join("") : "近期無明顯規則型態"}</div>
          <div style="margin-top:4px;color:var(--text-dim);">型態為規則式演算法辨識（紅=偏多、綠=偏空、黃=轉折十字星），僅供參考；畫線依股票代號與週期存於本機瀏覽器。</div>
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
    document.getElementById("wb-undo")?.addEventListener("click", () => {
      const arr = loadDrawings();
      arr.pop();
      saveDrawings(arr);
      drawWorkbenchChart();
    });
    document.getElementById("wb-clear")?.addEventListener("click", () => {
      saveDrawings([]);
      drawWorkbenchChart();
    });

    drawWorkbenchChart();
  }

  function drawWorkbenchChart() {
    const p = palette();
    const raw = (DATA.kline[wbState.tf] || []).slice(-wbState.count);
    if (!raw.length) return;

    const dates = raw.map((r) => r.date);
    const dateSet = new Set(dates);
    const drawings = loadDrawings();

    // Build markLine & markPoint from patterns + user drawings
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
          symbolSize: pt.kind === "chart" ? 34 : 10,
          itemStyle: { color: col },
          label: { show: pt.kind === "chart", color: "#fff", fontSize: 10, formatter: () => pt.short_name || pt.name },
        });
        if (pt.kind === "chart" && pt.neck) {
          markLines.push({
            yAxis: pt.neck,
            lineStyle: { color: col, type: "dashed", width: 1 },
            label: { formatter: `${pt.name} (頸線 ${pt.neck})`, color: col, fontSize: 10, position: "insideEndTop" },
          });
        }
      });
    }

    drawings.forEach((d) => {
      if (d.type === "hline") {
        markLines.push({
          yAxis: d.y1,
          lineStyle: { color: "#38bdf8", width: 1.5, type: "solid" },
          label: { formatter: `水平線 ${d.y1.toFixed(1)}`, color: "#38bdf8", fontSize: 10 },
        });
      } else if (d.type === "trend" && dateSet.has(d.x1) && dateSet.has(d.x2)) {
        markLines.push([
          { coord: [d.x1, d.y1], lineStyle: { color: "#facc15", width: 2 } },
          { coord: [d.x2, d.y2] },
        ]);
      } else if (d.type === "fib") {
        const hi = Math.max(d.y1, d.y2);
        const lo = Math.min(d.y1, d.y2);
        [0, 0.236, 0.382, 0.5, 0.618, 1].forEach((lv) => {
          const yv = lo + (hi - lo) * lv;
          markLines.push({
            yAxis: Number(yv.toFixed(2)),
            lineStyle: { color: "#c084fc", type: "dotted", width: 1 },
            label: { formatter: `Fib ${(lv * 100).toFixed(1)}% (${yv.toFixed(1)})`, color: "#c084fc", fontSize: 9, position: "insideEndTop" },
          });
        });
      }
    });

    const series = [
      {
        name: "K線",
        type: "candlestick",
        data: raw.map((r) => [r.o, r.c, r.l, r.h]),
        itemStyle: { color: p.up, color0: p.down, borderColor: p.up, borderColor0: p.down },
        markLine: { symbol: "none", data: markLines },
        markPoint: { data: markPoints },
      },
    ];

    if (wbState.showMA) {
      series.push(
        { name: "MA5", type: "line", data: raw.map((r) => r.ma5), showSymbol: false, lineStyle: { width: 1.2, color: "#60a5fa" } },
        { name: "MA10", type: "line", data: raw.map((r) => r.ma10), showSymbol: false, lineStyle: { width: 1.2, color: "#34d399" } },
        { name: "MA20", type: "line", data: raw.map((r) => r.ma20), showSymbol: false, lineStyle: { width: 1.3, color: "#f59e0b" } },
        { name: "MA60", type: "line", data: raw.map((r) => r.ma60), showSymbol: false, lineStyle: { width: 1.2, color: "#c084fc", type: "dashed" } }
      );
    }
    if (wbState.showBB) {
      series.push(
        { name: "布林上軌", type: "line", data: raw.map((r) => r.bbu), showSymbol: false, lineStyle: { width: 1, color: "rgba(251,146,60,0.7)", type: "dashed" } },
        { name: "布林下軌", type: "line", data: raw.map((r) => r.bbl), showSymbol: false, lineStyle: { width: 1, color: "rgba(251,146,60,0.7)", type: "dashed" } }
      );
    }

    // Volume subplot (index 1)
    series.push({
      name: "成交量(張)",
      type: "bar",
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: raw.map((r) => ({ value: r.v, itemStyle: { color: r.c >= r.o ? "rgba(255,92,119,0.6)" : "rgba(34,197,94,0.6)" } })),
    });

    // Sub-indicator subplot (index 2)
    let subTitle = "ATR(14)";
    if (wbState.subInd === "atr") {
      series.push({ name: "ATR(14)", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.atr), showSymbol: false, lineStyle: { color: "#fb923c", width: 1.6 } });
    } else if (wbState.subInd === "obv") {
      subTitle = "OBV(張)";
      series.push({ name: "OBV", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.obv), showSymbol: false, lineStyle: { color: "#38bdf8", width: 1.6 } });
    } else if (wbState.subInd === "dmi") {
      subTitle = "DMI (+DI/-DI/ADX)";
      series.push(
        { name: "+DI", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.pdi), showSymbol: false, lineStyle: { color: p.up, width: 1.3 } },
        { name: "-DI", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.mdi), showSymbol: false, lineStyle: { color: p.down, width: 1.3 } },
        { name: "ADX", type: "line", xAxisIndex: 2, yAxisIndex: 2, data: raw.map((r) => r.adx), showSymbol: false, lineStyle: { color: p.amber, width: 1.5 } }
      );
    } else {
      subTitle = "20日乖離率 (%)";
      series.push({
        name: "乖離率%",
        type: "bar",
        xAxisIndex: 2,
        yAxisIndex: 2,
        data: raw.map((r) => ({ value: r.bias, itemStyle: { color: (r.bias || 0) >= 0 ? p.up : p.down } })),
      });
    }

    const ch = mountChart("ch-wb-main");
    ch?.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "cross" }, backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 12 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 11 }, itemWidth: 12, itemHeight: 6 },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      dataZoom: [
        { type: "inside", xAxisIndex: [0, 1, 2], start: 0, end: 100 },
        { type: "slider", xAxisIndex: [0, 1, 2], bottom: 4, height: 18, borderColor: p.grid, textStyle: { color: p.muted } },
      ],
      grid: [
        { left: 54, right: 20, top: 32, height: "49%" },
        { left: 54, right: 20, top: "61%", height: "12%" },
        { left: 54, right: 20, top: "76%", height: "15%" },
      ],
      xAxis: [
        { type: "category", data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { show: false } },
        { type: "category", gridIndex: 1, data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { show: false } },
        { type: "category", gridIndex: 2, data: dates, axisLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { gridIndex: 1, splitNumber: 2, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 9 } },
        { gridIndex: 2, name: subTitle, nameTextStyle: { color: p.muted, fontSize: 10 }, splitNumber: 3, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 9 } },
      ],
      series,
    });

    // Click handler for drawing tools on chart canvas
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
            ${["1d:今日", "20d:20日", "60d:60日"].map((s) => {
              const [k, lb] = s.split(":");
              return `<button class="seg-btn ${starPeriod === k ? "active" : ""}" data-star-p="${k}">${lb}</button>`;
            }).join("")}
          </div>
        </div>

        <div class="grid-constellation">
          <div style="background:radial-gradient(circle at center, rgba(56,70,130,0.28), rgba(7,11,26,0.92));border:1px solid var(--border-card);border-radius:14px;padding:10px;">
            <div style="font-size:13px;font-weight:800;margin-bottom:4px;">✦ ${cs.industry} <span style="font-size:11px;font-weight:500;color:var(--text-dim);">同業 ${cs.total_peers} 檔，依成交值取前 ${cs.sampled_peers} 檔｜顏色：${periodLabel}漲跌｜點擊節點可跳轉分析</span></div>
            <div id="ch-star" class="chart-box-lg"></div>
          </div>

          <div style="display:flex;flex-direction:column;gap:10px;min-width:0;">
            <div style="background:var(--bg-card-inner);border:1px solid var(--border-card);border-radius:14px;padding:12px;">
              <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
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

            <div class="table-wrap" style="max-height:275px;overflow-y:auto;">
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

        <div class="card-foot">
          節點大小＝近20日均成交值；與中心距離＝日報酬相關係數（越近越同步）；紅漲綠跌；紫線＝同業間相關 ≥ 0.72。${cs.failed_count ? `（${cs.failed_count} 檔資料不足未繪入）` : ""}
        </div>
      </div>`;

    document.querySelectorAll("[data-star-p]").forEach((b) => b.addEventListener("click", () => { starPeriod = b.dataset.starP; renderConstellation(); }));
    document.querySelectorAll("[data-jump-code]").forEach((tr) => tr.addEventListener("click", () => {
      const c = tr.getAttribute("data-jump-code");
      if (c && c !== DATA.meta.code) navigateStock(c);
    }));

    // Build radial graph positions
    const nodes = cs.nodes || [];
    const peers = nodes.filter((n) => !n.is_target);
    const maxVal = Math.max(...nodes.map((n) => n.avg_val_20d || 1), 1);
    const gNodes = [];
    const gLinks = [];

    const target = nodes.find((n) => n.is_target);
    if (target) {
      gNodes.push({
        id: target.code,
        name: `${target.code} ${target.name}\n${fmtSign(target[field], 1, "%")}`,
        x: 0,
        y: 0,
        symbolSize: 48,
        itemStyle: { color: "#eab308", borderColor: "#fef08a", borderWidth: 3, shadowBlur: 22, shadowColor: "rgba(234,179,8,0.65)" },
        label: { show: true, position: "bottom", color: "#fef08a", fontWeight: 800, fontSize: 12 },
        raw: target,
      });
    }

    peers.forEach((n, idx) => {
      const angle = (2 * Math.PI * idx) / Math.max(peers.length, 1) - Math.PI / 2;
      const dist = 120 + (1 - Math.max(-0.2, Math.min(1, n.corr))) * 190;
      const sz = 18 + Math.sqrt((n.avg_val_20d || 0.2) / maxVal) * 24;
      const ret = n[field] || 0;
      const col = ret > 0 ? p.up : ret < 0 ? p.down : "#94a3b8";
      gNodes.push({
        id: n.code,
        name: `${n.name}\n${fmtSign(ret, 1, "%")}`,
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        symbolSize: Math.round(sz),
        itemStyle: { color: col, borderColor: "rgba(255,255,255,0.45)", borderWidth: 1.5, shadowBlur: 12, shadowColor: col },
        label: { show: true, position: "bottom", color: "#e2e8f0", fontSize: 11, fontWeight: 700 },
        raw: n,
      });
      if (target) {
        gLinks.push({
          source: target.code,
          target: n.code,
          lineStyle: {
            color: n.corr >= 0 ? "rgba(96,165,250,0.45)" : "rgba(251,146,60,0.45)",
            width: Math.max(1, Math.abs(n.corr) * 3),
            type: n.corr >= 0 ? "solid" : "dashed",
          },
        });
      }
    });

    (cs.peer_links || []).forEach((lk) => {
      gLinks.push({
        source: lk.source,
        target: lk.target,
        lineStyle: { color: "rgba(167,139,250,0.35)", width: 1.2 },
      });
    });

    const ch = mountChart("ch-star");
    ch?.setOption({
      tooltip: {
        backgroundColor: p.bgTip,
        borderColor: p.borderTip,
        textStyle: { color: p.text, fontSize: 12 },
        formatter: (params) => {
          const r = params.data?.raw;
          if (!r) return "";
          return `<b>${r.code} ${r.name}</b><br/>今日：${fmtSign(r.ret_1d, 2, "%")}<br/>20日：${fmtSign(r.ret_20d, 2, "%")}<br/>60日：${fmtSign(r.ret_60d, 2, "%")}<br/>相關係數：${r.corr}<br/>20日均成交值：${r.avg_val_20d} 億`;
        },
      },
      series: [{
        type: "graph",
        layout: "none",
        roam: true,
        data: gNodes,
        links: gLinks,
        emphasis: { focus: "adjacency" },
      }],
    });
    ch?.on("click", (params) => {
      const r = params.data?.raw;
      if (r && !r.is_target) navigateStock(r.code);
    });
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
          <div class="card-foot">
            最新 ${rs.latest_ym || "--"}：<b>${fmtNum(rs.latest_rev)} 億</b> ｜ 年增 <b class="${clsSign(rs.latest_yoy)}">${fmtSign(rs.latest_yoy, 1, "%")}</b> ｜ 月增 <b class="${clsSign(rs.latest_mom)}">${fmtSign(rs.latest_mom, 1, "%")}</b> ｜ 今年累計年增 <b class="${clsSign(rs.ytd_yoy)}">${fmtSign(rs.ytd_yoy, 1, "%")}</b>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">25</span><span class="card-title">本益比／淨值比河流圖</span><span class="card-sub">| 近5年評價位階</span></div></div>
          <div id="ch-fund-river" class="chart-box"></div>
          <div class="card-foot">
            近 5 年｜本益比 <b>${rv.per ?? "--"} 倍</b>（百分位 ${rv.per_pct ?? "--"}%，<b>${rv.per_zone || "--"}</b>）｜淨值比 <b>${rv.pbr ?? "--"} 倍</b>（百分位 ${rv.pbr_pct ?? "--"}%，<b>${rv.pbr_zone || "--"}</b>）
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">26</span><span class="card-title">股利與殖利率</span><span class="card-sub">| 歷年配發</span></div></div>
          <div id="ch-fund-div" class="chart-box"></div>
          <div class="card-foot">
            最近 ${ds.latest_year || "--"} 年度：現金 <b>${fmtNum(ds.latest_cash)} 元</b>、股票 <b>${fmtNum(ds.latest_stock)} 元</b> ｜ 目前殖利率 <b>${ds.current_yield != null ? ds.current_yield + "%" : "--"}</b> ｜ 連續配發現金 <b>${ds.consecutive_years ?? "--"} 年</b>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">27</span><span class="card-title">外資持股比率</span><span class="card-sub">| 近一年 vs 股價</span></div></div>
          <div id="ch-fund-sh" class="chart-box"></div>
          <div class="card-foot">
            目前外資持股 <b>${sh.current != null ? sh.current + "%" : "--"}</b> ｜ 近20日 <b class="${clsSign(sh.chg_20d)}">${fmtSign(sh.chg_20d, 2, " 個百分點")}</b> ｜ 近一年 <b class="${clsSign(sh.chg_1y)}">${fmtSign(sh.chg_1y, 2, " 個百分點")}</b> ｜ 尚可投資比率 <b>${sh.remain != null ? sh.remain + "%" : "--"}</b>
          </div>
        </div>
      </div>`;

    // 24 Revenue
    const rev = f.revenue || [];
    mountChart("ch-fund-rev")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 10, itemHeight: 6 },
      grid: { left: 48, right: 44, top: 28, bottom: 38 },
      xAxis: { type: "category", data: rev.map((r) => r.ym), axisLabel: { color: p.muted, fontSize: 9, rotate: 40 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "億元", nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { type: "value", name: "%", nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 10 } },
      ],
      series: [
        { name: "營收(億)", type: "bar", data: rev.map((r) => ({ value: r.rev, itemStyle: { color: (r.yoy ?? 0) >= 0 ? "rgba(255,92,119,0.75)" : "rgba(34,197,94,0.75)" } })) },
        { name: "年增率%", type: "line", yAxisIndex: 1, data: rev.map((r) => r.yoy), symbolSize: 4, lineStyle: { color: "#facc15", width: 1.8 }, itemStyle: { color: "#facc15" } },
        { name: "月增率%", type: "line", yAxisIndex: 1, data: rev.map((r) => r.mom), showSymbol: false, lineStyle: { color: "#94a3b8", width: 1.2, type: "dashed" } },
      ],
    });

    // 25 PE/PB River
    const river = f.river || { dates: [], per: [], pbr: [], per_q: {}, pbr_q: {} };
    const perMarks = Object.entries(river.per_q || {}).map(([q, v]) => ({ yAxis: v, lineStyle: { color: "rgba(250,204,21,0.28)", type: "dashed", width: 1 }, label: { show: q === "50" || q === "90" || q === "10", formatter: `P${q}:${v}`, color: p.muted, fontSize: 9, position: "insideEndTop" } }));
    const pbrMarks = Object.entries(river.pbr_q || {}).map(([q, v]) => ({ yAxis: v, lineStyle: { color: "rgba(56,189,248,0.28)", type: "dashed", width: 1 }, label: { show: q === "50" || q === "90" || q === "10", formatter: `P${q}:${v}`, color: p.muted, fontSize: 9, position: "insideEndTop" } }));
    mountChart("ch-fund-river")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { left: 42, right: 16, top: 14, height: "38%" },
        { left: 42, right: 16, top: "58%", height: "32%" },
      ],
      xAxis: [
        { type: "category", data: river.dates, axisLabel: { show: false }, axisLine: { lineStyle: { color: p.grid } } },
        { type: "category", gridIndex: 1, data: river.dates, axisLabel: { color: p.muted, fontSize: 10, formatter: (v) => v.slice(0, 4) }, axisLine: { lineStyle: { color: p.grid } } },
      ],
      yAxis: [
        { type: "value", name: "本益比", nameTextStyle: { color: p.muted, fontSize: 10 }, scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 9 } },
        { type: "value", gridIndex: 1, name: "淨值比", nameTextStyle: { color: p.muted, fontSize: 10 }, scale: true, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 9 } },
      ],
      series: [
        { name: "本益比", type: "line", data: river.per, showSymbol: false, lineStyle: { color: "#facc15", width: 1.8 }, markLine: { symbol: "none", silent: true, data: perMarks } },
        { name: "淨值比", type: "line", xAxisIndex: 1, yAxisIndex: 1, data: river.pbr, showSymbol: false, lineStyle: { color: "#38bdf8", width: 1.8 }, markLine: { symbol: "none", silent: true, data: pbrMarks } },
      ],
    });

    // 26 Dividends
    const divs = f.dividends || [];
    mountChart("ch-fund-div")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 10, itemHeight: 6 },
      grid: { left: 42, right: 42, top: 28, bottom: 26 },
      xAxis: { type: "category", data: divs.map((d) => d.year), axisLabel: { color: p.muted, fontSize: 10 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "元", nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { type: "value", name: "%", nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 10 } },
      ],
      series: [
        { name: "現金股利", type: "bar", stack: "d", data: divs.map((d) => d.cash), itemStyle: { color: "#eab308", borderRadius: [3, 3, 0, 0] } },
        { name: "股票股利", type: "bar", stack: "d", data: divs.map((d) => d.stock), itemStyle: { color: "#a78bfa" } },
        { name: "平均殖利率%", type: "line", yAxisIndex: 1, data: divs.map((d) => d.yield), symbolSize: 5, lineStyle: { color: "#fb7185", width: 1.8 }, itemStyle: { color: "#fb7185" } },
      ],
    });

    // 27 Foreign Shareholding
    const shs = f.shareholding || [];
    mountChart("ch-fund-sh")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 }, itemWidth: 10, itemHeight: 6 },
      grid: { left: 46, right: 48, top: 28, bottom: 26 },
      xAxis: { type: "category", data: shs.map((x) => x.date.slice(0, 7)), axisLabel: { color: p.muted, fontSize: 10, interval: Math.max(1, Math.floor(shs.length / 6)) }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "%", scale: true, nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { type: "value", name: "元", scale: true, nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 10 } },
      ],
      series: [
        { name: "外資持股比率%", type: "line", data: shs.map((x) => x.ratio), showSymbol: false, lineStyle: { color: "#818cf8", width: 2 }, areaStyle: { color: "rgba(129,140,248,0.14)" } },
        { name: "收盤價", type: "line", yAxisIndex: 1, data: shs.map((x) => x.close), showSymbol: false, lineStyle: { color: "#facc15", width: 1.6 } },
      ],
    });
  }

  // ═══════════════════════════════════════════════════════════
  // TAB 6: 籌碼風險（融資130%斷頭區間 / 當沖 / 借券 / 處置）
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
            <div class="kv-row"><span class="kv-k">推估剩餘融資均價（等比例模型）</span><span class="kv-v">${cr.w_avg_cost ? fmtNum(cr.w_avg_cost) + " 元" : "--"}</span></div>
            <div class="kv-row"><span class="kv-k">均價對應 130% 追繳線（6成 / 5成）</span><span class="kv-v warn">${cr.call_price_from_avg_60 ?? "--"} 元 / ${cr.call_price_from_avg_50 ?? "--"} 元</span></div>
            <div class="kv-row"><span class="kv-k">現價推估整池維持率（6成基準）</span><span class="kv-v ${maintCls}">${cr.est_maint_ratio_60 ? cr.est_maint_ratio_60 + "%" : "--"}</span></div>
          </div>
          <div class="table-wrap" style="margin-top:4px;">
            <table class="data-tbl">
              <thead><tr><th>情境</th><th>模擬股價</th><th>6成 &lt;130%</th><th>占比</th><th>5成 &lt;130%</th><th>占比</th></tr></thead>
              <tbody>
                ${(cr.stress_rows || []).map((r) => `
                  <tr class="${r.label === "現價" ? "row-target" : ""}">
                    <td>${r.label}</td>
                    <td>${fmtNum(r.price, 1)}</td>
                    <td>${fmtInt(r.lots_60)} 張</td>
                    <td class="${r.pct_60 >= 70 ? "down" : ""}">${r.pct_60}%</td>
                    <td>${fmtInt(r.lots_50)} 張</td>
                    <td>${r.pct_50}%</td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div class="card-title-wrap"><span class="card-num">29</span><span class="card-title">剩餘融資成本區間分佈</span><span class="card-sub">| 對應追繳價</span></div></div>
          <div id="ch-cr-buckets" class="chart-box-sm"></div>
          <div class="table-wrap">
            <table class="data-tbl">
              <thead><tr><th>成本價位</th><th>估計張數</th><th>占比</th><th>6成追繳價</th><th>5成追繳價</th></tr></thead>
              <tbody>
                ${(cr.cost_buckets || []).map((b) => `
                  <tr><td>${b.range} 元</td><td>${fmtInt(b.lots)}</td><td>${b.pct}%</td><td>${b.call_60}</td><td>${b.call_50}</td></tr>`).join("")}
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
          <div class="table-wrap" style="max-height:245px;overflow-y:auto;">
            <table class="data-tbl">
              <thead><tr><th>日期</th><th>類型</th><th>張數</th><th>年費率(%)</th></tr></thead>
              <tbody>
                ${(cr.sbl_recent || []).length ? cr.sbl_recent.slice().reverse().map((s) => `
                  <tr><td>${s.date}</td><td>${s.type}</td><td>${fmtInt(s.lots)}</td><td class="${s.fee_rate >= 4 ? "warn" : ""}">${s.fee_rate.toFixed(2)}%</td></tr>`).join("") : `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);">近期無借券成交紀錄</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="card-foot">提醒：借券費率偏高（≥ 4%）通常代表空方需求升溫或券源緊俏；實務斷頭依「整戶維持率」與 T+2 補繳為準。</div>
        </div>
      </div>`;

    // 29 Cost Buckets bar
    const bks = cr.cost_buckets || [];
    mountChart("ch-cr-buckets")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      grid: { left: 46, right: 12, top: 14, bottom: 26 },
      xAxis: { type: "category", data: bks.map((b) => b.range), axisLabel: { color: p.muted, fontSize: 10 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
      series: [{ name: "估計張數", type: "bar", data: bks.map((b) => b.lots), itemStyle: { color: p.accent, borderRadius: [4, 4, 0, 0] } }],
    });

    // 30 Margin & Day Trading
    const ms = cr.margin_series || [];
    const dtMap = Object.fromEntries((cr.day_trade_series || []).map((x) => [x.date, x.ratio]));
    mountChart("ch-cr-margin-dt")?.setOption({
      tooltip: { trigger: "axis", backgroundColor: p.bgTip, borderColor: p.borderTip, textStyle: { color: p.text, fontSize: 11 } },
      legend: { top: 0, textStyle: { color: p.muted, fontSize: 10 } },
      grid: { left: 52, right: 44, top: 28, bottom: 26 },
      xAxis: { type: "category", data: ms.map((x) => x.date.slice(5)), axisLabel: { color: p.muted, fontSize: 10 }, axisLine: { lineStyle: { color: p.grid } } },
      yAxis: [
        { type: "value", name: "張", scale: true, nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.muted, fontSize: 10 } },
        { type: "value", name: "當沖%", max: 100, nameTextStyle: { color: p.muted, fontSize: 10 }, splitLine: { show: false }, axisLabel: { color: p.muted, fontSize: 10 } },
      ],
      series: [
        { name: "融資餘額(張)", type: "line", data: ms.map((x) => x.margin_bal), showSymbol: false, lineStyle: { color: "#f59e0b", width: 2 }, areaStyle: { color: "rgba(245,158,11,0.14)" } },
        { name: "當沖比%", type: "bar", yAxisIndex: 1, data: ms.map((x) => dtMap[x.date] ?? null), itemStyle: { color: "rgba(56,189,248,0.55)" } },
      ],
    });
  }

  // Responsive resize
  window.addEventListener("resize", () => {
    Object.values(charts).forEach((c) => {
      try { c && c.resize(); } catch (e) {}
    });
  });

  // Init
  document.body.className = theme === "light" ? "theme-light" : "theme-dark";
  buildShell();
})();
