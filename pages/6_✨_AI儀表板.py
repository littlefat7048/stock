"""
台股 AI 儀表板（V2 靛夜獨立版）
- 與經典版 (V1) 透過頂部/側欄一鍵無縫切換，自動帶入當前股票代號
- 100% 相容本機電腦、手機 PWA 與 Streamlit Community Cloud（不需第二個 Port）
"""
import os
import sys
import streamlit as st
import streamlit.components.v1 as components

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from utils.helpers import (
    resolve_stock_query,
    get_searchable_stock_options,
    inject_pwa_and_ux_enhancements,
)
from v2_radar.analytics import build_v2_payload
from v2_radar.builder import render_v2_dashboard_html

st.set_page_config(
    page_title="台股 AI 儀表板 (V2)",
    page_icon="✨",
    layout="wide",
    initial_sidebar_state="collapsed",
)

# 注入全螢幕無邊距樣式（讓 V2 儀表板完整撐滿桌機與手機視窗，消除雙捲軸）
st.markdown(
    """
    <style>
    header[data-testid="stHeader"],
    section[data-testid="stSidebar"],
    [data-testid="collapsedControl"],
    #MainMenu, footer {
        display: none !important;
    }
    .stApp, .main, .block-container {
        padding: 0 !important;
        margin: 0 !important;
        max-width: 100% !important;
        background: #0a0f24 !important;
    }
    /* 讓主儀表板 iframe 撐滿 100% 視窗無雙捲軸，0px 橋接 iframe 保持隱藏 */
    iframe[height="0"] {
        height: 0 !important;
        width: 0 !important;
        display: none !important;
    }
    iframe[height="960"] {
        width: 100vw !important;
        height: 100vh !important;
        height: 100dvh !important;
        border: none !important;
        display: block !important;
    }
    </style>
    """,
    unsafe_allow_html=True,
)

inject_pwa_and_ux_enhancements()

# 注入跨 iframe 切換股票 / 切回 V1 的父視窗監聽器
components.html(
    """
    <script>
    (function() {
        try {
            var p = window.parent || window.top;
            if (p && !p._v2RadarBridgeReady) {
                p._v2RadarBridgeReady = true;
                p.addEventListener('message', function(e) {
                    if (!e.data) return;
                    var origin = p.location.origin || '';
                    if (e.data.type === 'navigate_v2_stock' && e.data.stock) {
                        p.location.href = origin + '/?nav=v2&stock=' + encodeURIComponent(e.data.stock);
                    } else if (e.data.type === 'navigate_v1_stock') {
                        var c = e.data.stock || '';
                        p.location.href = c ? (origin + '/?stock=' + encodeURIComponent(c)) : origin + '/';
                    }
                });
            }
        } catch (err) {
            console.error('V2 bridge error:', err);
        }
    })();
    </script>
    """,
    height=0,
    width=0,
)

# 解析目標股票代號（優先順序：session_state -> query_params -> 上次在 V1 看的股票 -> 預設 2330）
if st.session_state.get("target_stock"):
    raw_target = str(st.session_state["target_stock"]).strip()
    st.session_state["target_stock"] = ""
    current_code = resolve_stock_query(raw_target)
elif st.query_params.get("stock"):
    current_code = resolve_stock_query(str(st.query_params.get("stock")))
elif st.session_state.get("last_viewed_stock"):
    current_code = resolve_stock_query(str(st.session_state["last_viewed_stock"]))
else:
    current_code = "2330"

st.session_state["last_viewed_stock"] = current_code


@st.cache_data(ttl=1800, show_spinner=False)
def _cached_v2_payload(stock_code: str):
    return build_v2_payload(stock_code, force_refresh=False)


with st.spinner(f"✨ 正在載入 {current_code} 的 AI 儀表板數據（日K / 法人 / 融資券 / 星鏈 / 河流圖）..."):
    payload = _cached_v2_payload(current_code)

options_list, _, _ = get_searchable_stock_options()
html_doc = render_v2_dashboard_html(payload, stock_options=options_list, embed_mode="streamlit")

components.html(html_doc, height=960, scrolling=True)
