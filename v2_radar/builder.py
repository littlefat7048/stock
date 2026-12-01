"""
v2_radar/builder.py
將 Python 產出的真實股票分析 JSON 注入單頁現代網頁模板（含內嵌 CSS / JS + ECharts + html2canvas），
產出 100% 相容 Streamlit Community Cloud、手機 PWA 與離線單檔 HTML 匯出的 V2 AI 儀表板。
"""
import os
import json

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")


def _read_static(filename: str) -> str:
    path = os.path.join(STATIC_DIR, filename)
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def render_v2_dashboard_html(payload: dict, stock_options: list = None, embed_mode: str = "streamlit", initial_tab: str = "overview") -> str:
    """
    回傳完整可獨立執行的 HTML 字串。
    embed_mode: 'streamlit' 或 'standalone'
    initial_tab: 預設開啟的分頁 id（如 'overview' / 'aireview'）
    """
    css = _read_static("style.css")
    js = _read_static("app.js")
    # 防止 JSON 字串內出現 </script> 破壞 HTML
    safe_json = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    safe_opts = json.dumps(stock_options or [], ensure_ascii=False).replace("</", "<\\/")

    code = payload.get("meta", {}).get("code", "")
    name = payload.get("meta", {}).get("name", code)

    return f"""<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0" />
  <title>台股 AI 儀表板 · {code} {name}</title>
  <script src="https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js"></script>
  <style>{css}</style>
</head>
<body class="theme-dark">
  <div id="app"></div>
  <script>
    window.__V2_DATA__ = {safe_json};
    window.__V2_OPTIONS__ = {safe_opts};
    window.__V2_EMBED_MODE__ = "{embed_mode}";
    window.__V2_INIT_TAB__ = "{initial_tab}";
  </script>
  <script>{js}</script>
</body>
</html>
"""
