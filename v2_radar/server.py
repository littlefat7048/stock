"""
v2_radar/server.py
可選用之獨立 FastAPI 伺服器入口：
  uvicorn v2_radar.server:app --host 0.0.0.0 --port 8502
可在不經由 Streamlit 時直接瀏覽與 API 測試 V2 儀表板。
"""
import os
import sys
from fastapi import FastAPI, Query
from fastapi.responses import HTMLResponse, JSONResponse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from utils.helpers import resolve_stock_query, get_searchable_stock_options
from v2_radar.analytics import build_v2_payload
from v2_radar.builder import render_v2_dashboard_html

app = FastAPI(title="台股 AI 儀表板 V2")


@app.get("/", response_class=HTMLResponse)
def index(stock: str = Query("2330"), refresh: bool = Query(False)):
    code = resolve_stock_query(stock)
    payload = build_v2_payload(code, force_refresh=refresh)
    options_list, _, _ = get_searchable_stock_options()
    return HTMLResponse(render_v2_dashboard_html(payload, stock_options=options_list, embed_mode="standalone"))


@app.get("/api/stock/{code}", response_class=JSONResponse)
def api_stock(code: str, refresh: bool = Query(False)):
    resolved = resolve_stock_query(code)
    return JSONResponse(build_v2_payload(resolved, force_refresh=refresh))
