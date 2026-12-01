"""
台股 AI 儀表板（V2 靛夜全版獨立頁）
- 頂部單行緊湊型靛夜工具列（精簡搜尋框 + 分析 + 自選股快選膠囊 + 切回經典版全部同列）
- 滿版寬螢幕自適應（左右僅留細緻邊距，不再浪費大面積留白）
- 100% 原生 Streamlit 控制元件，本機電腦、安卓手機與 Streamlit Cloud 皆穩定運行
"""
import os
import sys
import json
import streamlit as st
import streamlit.components.v1 as components

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from utils.helpers import (
    resolve_stock_query,
    get_searchable_stock_options,
    get_tw_stock_chinese_info,
    inject_pwa_and_ux_enhancements,
)
import importlib
import v2_radar.analytics as _v2_analytics
import v2_radar.builder as _v2_builder

if not all(hasattr(_v2_analytics, fn) for fn in (
    "build_v2_payload", "build_compare_payload",
    "build_market_screener_snapshot", "generate_v2_debate", "load_cached_v2_debate"
)):
    try:
        _v2_analytics = importlib.reload(_v2_analytics)
    except Exception:
        pass

if "initial_tab" not in _v2_builder.render_v2_dashboard_html.__code__.co_varnames:
    try:
        _v2_builder = importlib.reload(_v2_builder)
    except Exception:
        pass

build_v2_payload = _v2_analytics.build_v2_payload
build_compare_payload = getattr(_v2_analytics, "build_compare_payload", lambda base, cmp_code="": {})
build_market_screener_snapshot = getattr(_v2_analytics, "build_market_screener_snapshot", lambda force_refresh=False: {"updated_at": "", "total_market": 0, "rows": []})
generate_v2_debate = getattr(_v2_analytics, "generate_v2_debate", lambda payload, force_refresh=False: {"error": "請重新整理或重啟 App"})
load_cached_v2_debate = getattr(_v2_analytics, "load_cached_v2_debate", lambda code: None)
render_v2_dashboard_html = _v2_builder.render_v2_dashboard_html

st.set_page_config(
    page_title="台股 AI 儀表板 (V2)",
    page_icon="✨",
    layout="wide",
    initial_sidebar_state="collapsed",
)

# ── 全版靛夜樣式 + 單行緊湊工具列美化 ────────────────────────
st.markdown(
    """
    <style>
    header[data-testid="stHeader"],
    section[data-testid="stSidebar"],
    [data-testid="collapsedControl"],
    #MainMenu, footer {
        display: none !important;
    }
    html, body, .stApp, .main, [data-testid="stAppViewContainer"] {
        background: #0a0f24 !important;
        color: #eef2ff !important;
    }
    /* 解除窄版限制，實現真正全版寬螢幕（左右僅留 18px 俐落邊距） */
    .block-container,
    [data-testid="stMainBlockContainer"] {
        padding: 8px 18px 0 18px !important;
        margin: 0 !important;
        max-width: 100% !important;
        width: 100% !important;
        background: #0a0f24 !important;
    }
    div[data-testid="stVerticalBlock"] {
        gap: 0.35rem !important;
    }
    /* 頂部單行靛夜工具列容器 */
    [data-testid="stHorizontalBlock"]:first-of-type {
        background: #131a36;
        border: 1px solid rgba(139, 149, 255, 0.22);
        border-radius: 14px;
        padding: 6px 12px;
        align-items: center !important;
        gap: 8px !important;
        box-shadow: 0 6px 18px rgba(3, 6, 20, 0.35);
    }
    /* 精簡輸入框（不再拉成超長一條） */
    .stTextInput > div > div {
        background: #0b1024 !important;
        border: 1px solid rgba(139, 149, 255, 0.35) !important;
        border-radius: 999px !important;
        min-height: 34px !important;
    }
    .stTextInput input {
        background: transparent !important;
        color: #f1f5ff !important;
        padding: 5px 14px !important;
        font-size: 15px !important;
        font-weight: 700 !important;
    }
    .stTextInput div[data-testid="InputInstructions"] {
        display: none !important;
    }
    /* 統一靛夜按鈕配色（徹底覆寫全域綠色 primaryColor） */
    .stButton > button,
    button[data-testid="stBaseButton-secondary"] {
        background: #1b2449 !important;
        color: #e2e8ff !important;
        border: 1px solid rgba(139, 149, 255, 0.30) !important;
        border-radius: 999px !important;
        font-weight: 700 !important;
        font-size: 14.5px !important;
        padding: 5px 15px !important;
        min-height: 36px !important;
        height: 36px !important;
        line-height: 1 !important;
        white-space: nowrap !important;
    }
    .stButton > button[kind="primary"],
    button[data-testid="stBaseButton-primary"] {
        background: #8b95ff !important;
        color: #0b1024 !important;
        border-color: transparent !important;
        font-weight: 800 !important;
    }
    .stButton > button:hover {
        border-color: #8b95ff !important;
        filter: brightness(1.08);
    }
    /* 單行快選膠囊微調 */
    [data-testid="stButtonGroup"] {
        display: flex !important;
        flex-wrap: wrap !important;
        gap: 7px !important;
        align-items: center !important;
    }
    [data-testid="stButtonGroup"] button {
        background: #0e142d !important;
        color: #c2d0ee !important;
        border: 1px solid rgba(139, 149, 255, 0.24) !important;
        border-radius: 999px !important;
        font-size: 14px !important;
        font-weight: 700 !important;
        padding: 5px 13px !important;
        min-height: 33px !important;
    }
    [data-testid="stButtonGroup"] button[aria-pressed="true"],
    [data-testid="stButtonGroup"] button[kind="pillsActive"] {
        background: #8b95ff !important;
        color: #0b1024 !important;
        border-color: transparent !important;
        font-weight: 800 !important;
    }
    /* 主儀表板全版滿屏高度 */
    iframe[height="960"] {
        width: 100% !important;
        height: calc(100vh - 68px) !important;
        height: calc(100dvh - 68px) !important;
        min-height: 660px !important;
        border: none !important;
        display: block !important;
    }
    @media (max-width: 900px) {
        .block-container,
        [data-testid="stMainBlockContainer"] {
            padding: 6px 6px 0 6px !important;
        }
        [data-testid="stHorizontalBlock"]:first-of-type {
            padding: 8px !important;
            gap: 6px !important;
        }
        iframe[height="960"] {
            height: calc(100dvh - 150px) !important;
            min-height: 560px !important;
        }
    }
    </style>
    """,
    unsafe_allow_html=True,
)

inject_pwa_and_ux_enhancements()

# ── 解析目前目標股票代號 ────────────────────────────────────
if st.session_state.get("target_stock"):
    raw_target = str(st.session_state["target_stock"]).strip()
    st.session_state["target_stock"] = ""
    current_code = resolve_stock_query(raw_target)
elif st.session_state.get("v2_current_code") and not st.query_params.get("stock"):
    current_code = resolve_stock_query(str(st.session_state["v2_current_code"]))
elif st.query_params.get("stock"):
    current_code = resolve_stock_query(str(st.query_params.get("stock")))
elif st.session_state.get("last_viewed_stock"):
    current_code = resolve_stock_query(str(st.session_state["last_viewed_stock"]))
else:
    current_code = "2330"

st.session_state["v2_current_code"] = current_code
st.session_state["last_viewed_stock"] = current_code

cinfo = get_tw_stock_chinese_info(current_code)
cur_name = cinfo.get("name", current_code)

# 讀取自選股＋常用股快選清單
quick_list = []
try:
    wl_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "watchlist.json")
    if os.path.exists(wl_path):
        with open(wl_path, "r", encoding="utf-8") as f:
            for it in json.load(f):
                c = str(it.get("code", "")).strip()
                n = str(it.get("name", c)).strip()
                if c:
                    quick_list.append((c, n))
except Exception:
    pass

seen_q = {c for c, _ in quick_list}
for dc, dn in [("8358", "金居"), ("2330", "台積電"), ("2317", "鴻海"), ("2454", "聯發科")]:
    if dc not in seen_q:
        quick_list.append((dc, dn))
        seen_q.add(dc)
quick_list = quick_list[:6]
pill_labels = [f"{qc} {qn}" for qc, qn in quick_list]
pill_map = {f"{qc} {qn}": qc for qc, qn in quick_list}
default_pill = f"{current_code} {cur_name}" if f"{current_code} {cur_name}" in pill_map else None


def _on_search_enter():
    q = str(st.session_state.get("v2_search_box", "")).strip()
    if q:
        nc = resolve_stock_query(q)
        if nc and nc != st.session_state.get("v2_current_code"):
            st.session_state["v2_current_code"] = nc
            st.session_state["last_viewed_stock"] = nc
            st.query_params["stock"] = nc


# ── 頂部單行緊湊工具列（搜尋 + 分析 + 快選膠囊 + AI辯論 + 經典版 全部並排同列）──
col_inp, col_go, col_pills, col_ai, col_v1 = st.columns([1.3, 0.62, 5.25, 0.88, 0.85], vertical_alignment="center")

with col_inp:
    user_query = st.text_input(
        "搜尋股票",
        value=current_code,
        key="v2_search_box",
        placeholder="代號或中文名（如 金居）",
        label_visibility="collapsed",
        on_change=_on_search_enter,
    )

with col_go:
    go_clicked = st.button("🔍 分析", type="primary", use_container_width=True)

with col_pills:
    if hasattr(st, "pills"):
        chosen = st.pills(
            "快選",
            options=pill_labels,
            default=default_pill,
            label_visibility="collapsed",
            key=f"v2_pills_{current_code}",
        )
        if chosen and pill_map.get(chosen) and pill_map[chosen] != current_code:
            qc = pill_map[chosen]
            st.session_state["v2_current_code"] = qc
            st.session_state["last_viewed_stock"] = qc
            st.query_params["stock"] = qc
            st.rerun()

with col_ai:
    run_debate = st.button("✨ AI辯論", use_container_width=True, help="單次呼叫 Gemini 進行多方/空方/總監三視角辯論（4小時快取）")

with col_v1:
    back_v1 = st.button("📊 經典版", use_container_width=True)

if back_v1:
    st.session_state["target_stock"] = current_code
    st.session_state["last_viewed_stock"] = current_code
    st.switch_page("pages/1_📊_股票分析.py")

if go_clicked and user_query.strip():
    new_code = resolve_stock_query(user_query.strip())
    if new_code and new_code != current_code:
        st.session_state["v2_current_code"] = new_code
        st.session_state["last_viewed_stock"] = new_code
        st.query_params["stock"] = new_code
        st.rerun()


@st.cache_data(ttl=1800, show_spinner=False)
def _cached_v2_payload(stock_code: str):
    return build_v2_payload(stock_code, force_refresh=False)


@st.cache_data(ttl=1800, show_spinner=False)
def _cached_v2_compare(primary_code: str, cmp_code: str):
    base = _cached_v2_payload(primary_code)
    return build_compare_payload(base, cmp_code)


@st.cache_data(ttl=1800, show_spinner=False)
def _cached_v2_screener():
    return build_market_screener_snapshot(force_refresh=False)


cmp_param = str(st.query_params.get("cmp", "") or st.session_state.get("v2_cmp_code", "")).strip()
if cmp_param:
    cmp_code = resolve_stock_query(cmp_param)
    st.session_state["v2_cmp_code"] = cmp_code
else:
    cmp_code = ""

with st.spinner(f"✨ 正在載入 {current_code} {cur_name} 的 AI 儀表板數據（含型態回測 / 新聞情緒 / 選股掃描）..."):
    payload = dict(_cached_v2_payload(current_code))
    payload["compare"] = _cached_v2_compare(current_code, cmp_code)
    payload["screener"] = _cached_v2_screener()

init_tab = "compare" if st.query_params.get("cmp") else "overview"
if run_debate:
    init_tab = "aireview"
    with st.spinner(f"🤖 正在呼叫 Gemini 針對 {current_code} {cur_name} 進行多空三視角辯論..."):
        payload["ai_debate"] = generate_v2_debate(payload, force_refresh=False)
else:
    cached_db = load_cached_v2_debate(current_code)
    if cached_db:
        payload["ai_debate"] = cached_db

options_list, _, _ = get_searchable_stock_options()
html_doc = render_v2_dashboard_html(payload, stock_options=options_list, embed_mode="streamlit", initial_tab=init_tab)

components.html(html_doc, height=960, scrolling=True)
