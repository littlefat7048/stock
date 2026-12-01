"""
v2_radar/analytics.py
台股 AI 儀表板 (V2) 真實數據擷取與量化計算引擎

資料原則：
1. 優先採用 FinMind 官方盤後日資料（日K、成交筆數、三大法人買賣股數、融資融券、當沖、PE/PB、月營收、股利、外資持股）。
2. Yahoo Finance (yfinance) 作為日K與同業星鏈批次價格備援。
3. 所有評分、情緒、風險、機率路徑皆由真實歷史數據規則計算，不產生 NaN 或假資料。
4. 內建本機 JSON 快取（預設 1 小時），確保同檔切換與重載極速回應。
"""

import os
import re
import json
import time
import math
from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np
import pandas as pd
import requests
import yfinance as yf

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(BASE_DIR, "data", "cache", "v2_radar")
os.makedirs(CACHE_DIR, exist_ok=True)

FINMIND_URL = "https://api.finmindtrade.com/api/v4/data"
CACHE_TTL_SEC = 3600  # 1 小時


def _safe_float(val, default=None):
    try:
        if val is None:
            return default
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return default
        return f
    except Exception:
        return default


def _clamp(val, lo=0.0, hi=100.0):
    v = _safe_float(val, (lo + hi) / 2.0)
    return max(lo, min(hi, v))


def _load_json_cache(key: str, ttl: int = CACHE_TTL_SEC):
    path = os.path.join(CACHE_DIR, f"{key}.json")
    if os.path.exists(path) and (time.time() - os.path.getmtime(path) < ttl):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return None
    return None


def _save_json_cache(key: str, payload):
    path = os.path.join(CACHE_DIR, f"{key}.json")
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
    except Exception:
        pass


def _finmind_get(dataset: str, data_id: str, start_date: str, timeout: int = 12) -> list:
    try:
        r = requests.get(
            FINMIND_URL,
            params={"dataset": dataset, "data_id": str(data_id), "start_date": start_date},
            timeout=timeout,
        )
        if r.status_code == 200:
            j = r.json()
            if j.get("status") == 200 and isinstance(j.get("data"), list):
                return j["data"]
    except Exception:
        pass
    return []


def _load_tw_stocks_info() -> dict:
    path = os.path.join(BASE_DIR, "data", "tw_stocks_info.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f).get("stocks", {})
    except Exception:
        return {}


def _get_market_value_snapshot() -> dict:
    """一次取得全市場近期成交值快照（TWSE + TPEx OpenAPI），用於篩選產業星鏈前 14 大活躍同業"""
    cached = _load_json_cache("market_turnover_snapshot", ttl=7200)
    if cached:
        return cached

    val_map = {}
    # TWSE 每日收盤行情
    try:
        r = requests.get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=10)
        if r.status_code == 200:
            for row in r.json():
                c = str(row.get("Code", "")).strip()
                tv = _safe_float(str(row.get("TradeValue", "0")).replace(",", ""), 0.0)
                if len(c) == 4 and c.isdigit() and tv > 0:
                    val_map[c] = tv
    except Exception:
        pass

    # TPEx 上櫃每日收盤行情
    try:
        r = requests.get("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", timeout=10)
        if r.status_code == 200:
            for row in r.json():
                c = str(row.get("SecuritiesCompanyCode", "")).strip()
                tv = _safe_float(str(row.get("TransactionAmount", "0")).replace(",", ""), 0.0)
                if len(c) == 4 and c.isdigit() and tv > 0:
                    val_map[c] = tv
    except Exception:
        pass

    if val_map:
        _save_json_cache("market_turnover_snapshot", val_map)
    return val_map


def _fetch_price_df(code: str, stock_meta: dict) -> tuple:
    """
    優先抓取 FinMind TaiwanStockPrice（保留真實未還原價＋真實成交筆數 Trading_turnover），
    若 FinMind 無資料則改以 yfinance 備援。
    回傳 (df, source_name)
    """
    start_d = (datetime.now() - timedelta(days=560)).strftime("%Y-%m-%d")
    rows = _finmind_get("TaiwanStockPrice", code, start_d, timeout=14)
    if rows and len(rows) >= 30:
        df = pd.DataFrame(rows)
        df = df.rename(columns={
            "open": "Open",
            "max": "High",
            "min": "Low",
            "close": "Close",
            "Trading_Volume": "Volume",
            "Trading_money": "Money",
            "Trading_turnover": "Turnover",
            "spread": "Spread",
        })
        df["Date"] = pd.to_datetime(df["date"])
        for col in ["Open", "High", "Low", "Close", "Volume", "Money", "Turnover", "Spread"]:
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors="coerce")
        df = df.dropna(subset=["Open", "High", "Low", "Close"]).sort_values("Date").drop_duplicates("Date")
        df = df[df["Close"] > 0].reset_index(drop=True)
        if len(df) >= 30:
            return df, "FinMind"

    # Yahoo 備援
    suffixes = [".TWO", ".TW"] if stock_meta.get("type") == "tpex" else [".TW", ".TWO"]
    for sfx in suffixes:
        try:
            hist = yf.Ticker(f"{code}{sfx}").history(period="2y")
            if hist is not None and len(hist) >= 30:
                df = hist.reset_index()
                df["Date"] = pd.to_datetime(df["Date"]).dt.tz_localize(None)
                df["date"] = df["Date"].dt.strftime("%Y-%m-%d")
                df["Money"] = df["Close"] * df["Volume"]
                df["Turnover"] = np.nan
                df["Spread"] = df["Close"].diff()
                df = df[["date", "Date", "Open", "High", "Low", "Close", "Volume", "Money", "Turnover", "Spread"]]
                df = df.dropna(subset=["Open", "High", "Low", "Close"]).reset_index(drop=True)
                return df, "Yahoo"
        except Exception:
            continue

    return pd.DataFrame(), "None"


def _compute_technical_frame(df: pd.DataFrame) -> pd.DataFrame:
    """計算均線、布林通道、ATR(14)、OBV、DMI/ADX(14)、乖離率(20)、RSI(14)"""
    out = df.copy()
    c = out["Close"]
    h = out["High"]
    l = out["Low"]
    v = out["Volume"].fillna(0)

    out["MA5"] = c.rolling(5).mean()
    out["MA10"] = c.rolling(10).mean()
    out["MA20"] = c.rolling(20).mean()
    out["MA60"] = c.rolling(60).mean()

    std20 = c.rolling(20).std()
    out["BB_Mid"] = out["MA20"]
    out["BB_Upper"] = out["MA20"] + 2.0 * std20
    out["BB_Lower"] = out["MA20"] - 2.0 * std20

    # ATR(14)
    prev_c = c.shift(1)
    tr = pd.concat([(h - l), (h - prev_c).abs(), (l - prev_c).abs()], axis=1).max(axis=1)
    out["ATR14"] = tr.ewm(alpha=1 / 14, adjust=False).mean()

    # OBV (單位：張)
    direction = np.sign(c.diff().fillna(0))
    out["OBV"] = (direction * (v / 1000.0)).cumsum()

    # DMI (+DI, -DI, ADX)
    up_move = h.diff()
    down_move = -l.diff()
    plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)
    atr_s = tr.ewm(alpha=1 / 14, adjust=False).mean().replace(0, np.nan)
    plus_di = 100.0 * pd.Series(plus_dm, index=out.index).ewm(alpha=1 / 14, adjust=False).mean() / atr_s
    minus_di = 100.0 * pd.Series(minus_dm, index=out.index).ewm(alpha=1 / 14, adjust=False).mean() / atr_s
    dx = 100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0, np.nan)
    out["PDI"] = plus_di
    out["MDI"] = minus_di
    out["ADX"] = dx.ewm(alpha=1 / 14, adjust=False).mean()

    # 乖離率 BIAS(20)
    out["BIAS20"] = ((c - out["MA20"]) / out["MA20"].replace(0, np.nan)) * 100.0

    # RSI(14)
    delta = c.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean().replace(0, np.nan)
    rs = gain / loss
    out["RSI14"] = 100.0 - (100.0 / (1.0 + rs))

    return out


def _resample_kline(df: pd.DataFrame, freq: str) -> pd.DataFrame:
    """日K轉週K ('W-FRI') 或月K ('ME')"""
    tmp = df.set_index("Date")
    agg = tmp.resample(freq).agg({
        "Open": "first",
        "High": "max",
        "Low": "min",
        "Close": "last",
        "Volume": "sum",
        "Money": "sum",
    }).dropna(subset=["Open", "High", "Low", "Close"])
    agg = agg.reset_index()
    agg["date"] = agg["Date"].dt.strftime("%Y-%m-%d")
    return _compute_technical_frame(agg)


def _df_to_kline_records(df: pd.DataFrame, max_rows: int = 260) -> list:
    sub = df.tail(max_rows)
    recs = []
    for _, r in sub.iterrows():
        recs.append({
            "date": r["date"],
            "o": round(_safe_float(r["Open"], 0.0), 2),
            "h": round(_safe_float(r["High"], 0.0), 2),
            "l": round(_safe_float(r["Low"], 0.0), 2),
            "c": round(_safe_float(r["Close"], 0.0), 2),
            "v": round(_safe_float(r["Volume"], 0.0) / 1000.0, 1),  # 張
            "ma5": round(r["MA5"], 2) if pd.notna(r["MA5"]) else None,
            "ma10": round(r["MA10"], 2) if pd.notna(r["MA10"]) else None,
            "ma20": round(r["MA20"], 2) if pd.notna(r["MA20"]) else None,
            "ma60": round(r["MA60"], 2) if pd.notna(r["MA60"]) else None,
            "bbu": round(r["BB_Upper"], 2) if pd.notna(r["BB_Upper"]) else None,
            "bbm": round(r["BB_Mid"], 2) if pd.notna(r["BB_Mid"]) else None,
            "bbl": round(r["BB_Lower"], 2) if pd.notna(r["BB_Lower"]) else None,
            "atr": round(r["ATR14"], 2) if pd.notna(r["ATR14"]) else None,
            "obv": round(r["OBV"], 1) if pd.notna(r["OBV"]) else None,
            "pdi": round(r["PDI"], 1) if pd.notna(r["PDI"]) else None,
            "mdi": round(r["MDI"], 1) if pd.notna(r["MDI"]) else None,
            "adx": round(r["ADX"], 1) if pd.notna(r["ADX"]) else None,
            "bias": round(r["BIAS20"], 2) if pd.notna(r["BIAS20"]) else None,
            "rsi": round(r["RSI14"], 1) if pd.notna(r["RSI14"]) else None,
        })
    return recs


def _detect_patterns(df: pd.DataFrame) -> list:
    """規則式 K 線與波段型態辨識（吞噬、十字星、W底、頭肩底、M頭）"""
    sub = df.tail(140).reset_index(drop=True)
    n = len(sub)
    if n < 20:
        return []

    patterns = []
    # 1. 單K與雙K型態
    for i in range(1, n):
        o1, h1, l1, c1 = sub.loc[i - 1, ["Open", "High", "Low", "Close"]]
        o2, h2, l2, c2 = sub.loc[i, ["Open", "High", "Low", "Close"]]
        dt = sub.loc[i, "date"]
        rng = max(h2 - l2, 1e-6)
        body = abs(c2 - o2)

        # 多頭吞噬
        if c1 < o1 and c2 > o2 and o2 <= c1 and c2 >= o1 and body / rng >= 0.55:
            patterns.append({"date": dt, "price": round(float(l2), 2), "name": "多頭吞噬", "bias": "bull", "kind": "candle"})
        # 空頭吞噬
        elif c1 > o1 and c2 < o2 and o2 >= c1 and c2 <= o1 and body / rng >= 0.55:
            patterns.append({"date": dt, "price": round(float(h2), 2), "name": "空頭吞噬", "bias": "bear", "kind": "candle"})
        # 十字星（振幅大於前20日平均一半且實體極小）
        elif body / rng <= 0.08 and rng >= float(sub["ATR14"].iloc[i] or 0) * 0.65:
            patterns.append({"date": dt, "price": round(float(h2), 2), "name": "十字星", "bias": "neutral", "kind": "candle"})

    # 2. 波段極值找 W 底 / M 頭 / 頭肩底
    win = 4
    lows, highs = [], []
    for i in range(win, n - win):
        if sub.loc[i, "Low"] == sub.loc[i - win:i + win, "Low"].min():
            lows.append((i, float(sub.loc[i, "Low"]), sub.loc[i, "date"]))
        if sub.loc[i, "High"] == sub.loc[i - win:i + win, "High"].max():
            highs.append((i, float(sub.loc[i, "High"]), sub.loc[i, "date"]))

    # 檢測最近一組 W 底
    if len(lows) >= 2:
        for k in range(len(lows) - 1, 0, -1):
            i2, p2, d2 = lows[k]
            i1, p1, d1 = lows[k - 1]
            if 6 <= (i2 - i1) <= 45 and abs(p2 - p1) / max(p1, 1) <= 0.06:
                neck = float(sub.loc[i1:i2, "High"].max())
                if (neck - min(p1, p2)) / max(min(p1, p2), 1) >= 0.06:
                    latest_c = float(sub.loc[n - 1, "Close"])
                    broken = latest_c > neck
                    patterns.append({
                        "date": d2,
                        "price": round(p2, 2),
                        "neck": round(neck, 2),
                        "name": "W底，已突破頸線" if broken else "W底，成形中",
                        "short_name": "W底✓" if broken else "W底..",
                        "bias": "bull",
                        "kind": "chart",
                        "points": [[d1, round(p1, 2)], [sub.loc[int((i1 + i2) / 2), "date"], round(neck, 2)], [d2, round(p2, 2)]],
                    })
                    break

    # 檢測頭肩底
    if len(lows) >= 3:
        for k in range(len(lows) - 1, 1, -1):
            i3, p3, d3 = lows[k]
            i2, p2, d2 = lows[k - 1]
            i1, p1, d1 = lows[k - 2]
            if (i3 - i1) <= 75 and p2 < p1 * 0.97 and p2 < p3 * 0.97 and abs(p1 - p3) / max(p1, 1) <= 0.07:
                neck = float(sub.loc[i1:i3, "High"].max())
                latest_c = float(sub.loc[n - 1, "Close"])
                broken = latest_c > neck
                patterns.append({
                    "date": d2,
                    "price": round(p2, 2),
                    "neck": round(neck, 2),
                    "name": "頭肩底，已突破頸線" if broken else "頭肩底，成形中",
                    "short_name": "頭肩底✓" if broken else "頭肩底..",
                    "bias": "bull",
                    "kind": "chart",
                    "points": [[d1, round(p1, 2)], [d2, round(p2, 2)], [d3, round(p3, 2)]],
                })
                break

    # 檢測 M 頭
    if len(highs) >= 2:
        for k in range(len(highs) - 1, 0, -1):
            i2, p2, d2 = highs[k]
            i1, p1, d1 = highs[k - 1]
            if 6 <= (i2 - i1) <= 45 and abs(p2 - p1) / max(p1, 1) <= 0.06:
                neck = float(sub.loc[i1:i2, "Low"].min())
                if (max(p1, p2) - neck) / max(neck, 1) >= 0.06:
                    latest_c = float(sub.loc[n - 1, "Close"])
                    broken = latest_c < neck
                    patterns.append({
                        "date": d2,
                        "price": round(p2, 2),
                        "neck": round(neck, 2),
                        "name": "M頭，已跌破頸線" if broken else "M頭，成形中",
                        "short_name": "M頭✓" if broken else "M頭..",
                        "bias": "bear",
                        "kind": "chart",
                        "points": [[d1, round(p1, 2)], [d2, round(p2, 2)]],
                    })
                    break

    # 依日期倒序保留最多 12 個近期型態（優先留波段型態）
    chart_pats = [p for p in patterns if p["kind"] == "chart"]
    candle_pats = sorted([p for p in patterns if p["kind"] == "candle"], key=lambda x: x["date"], reverse=True)[:10]
    return chart_pats + candle_pats


def _build_constellation(code: str, stock_meta: dict, df_target: pd.DataFrame, stocks_info: dict) -> dict:
    """建立 19 產業星鏈圖：同產業成交值前 14 檔 + 日報酬相關係數 + 20日/60日相對強弱"""
    inds = stock_meta.get("industries", [])
    primary_ind = inds[0] if inds else "其他"
    sub_ind = inds[1] if len(inds) > 1 else ""

    # 篩出同產業台股 4 碼普通股
    peers_all = [
        c for c, v in stocks_info.items()
        if c != code and len(c) == 4 and c.isdigit() and primary_ind in v.get("industries", [])
    ]
    total_peers = len(peers_all) + 1

    # 依全市場近期成交值排序，取前 14 檔（若快照缺資料則優先取概念股/前14）
    val_map = _get_market_value_snapshot()
    peers_ranked = sorted(peers_all, key=lambda c: val_map.get(c, 0.0), reverse=True)
    selected_peers = peers_ranked[:14]

    # 若選不到足夠同業，從 sector_map 補齊
    if len(selected_peers) < 6:
        try:
            with open(os.path.join(BASE_DIR, "data", "sector_map.json"), "r", encoding="utf-8") as f:
                smap = json.load(f).get("tw_industry_map", {})
            for k, arr in smap.items():
                if code in arr or any(k in ind for ind in inds):
                    for c in arr:
                        if c != code and c not in selected_peers:
                            selected_peers.append(c)
        except Exception:
            pass
        selected_peers = selected_peers[:14]

    # 批次用 yfinance 抓 4 個月日K計算報酬率與相關係數
    tickers = []
    code_to_yf = {}
    for c in selected_peers:
        mtype = stocks_info.get(c, {}).get("type", "twse")
        ytk = f"{c}.TWO" if mtype == "tpex" else f"{c}.TW"
        tickers.append(ytk)
        code_to_yf[c] = ytk

    target_close = df_target.set_index("Date")["Close"].tail(90)
    target_ret = target_close.pct_change().dropna()

    def _ret_n(series: pd.Series, n: int):
        if len(series) > n and series.iloc[-n - 1] > 0:
            return round((float(series.iloc[-1]) / float(series.iloc[-n - 1]) - 1.0) * 100.0, 2)
        return None

    target_node = {
        "code": code,
        "name": stock_meta.get("name", code),
        "is_target": True,
        "ret_1d": _ret_n(target_close, 1) or 0.0,
        "ret_20d": _ret_n(target_close, 20) or 0.0,
        "ret_60d": _ret_n(target_close, 60) or 0.0,
        "corr": 1.0,
        "avg_val_20d": round(float(df_target["Money"].tail(20).mean()) / 1e8, 2) if "Money" in df_target else 1.0,
    }

    nodes = [target_node]
    peer_returns_map = {code: target_ret}
    failed_count = 0

    if tickers:
        try:
            dl = yf.download(tickers, period="4mo", progress=False, group_by="ticker", auto_adjust=False, threads=True)
            for c in selected_peers:
                ytk = code_to_yf[c]
                try:
                    sub = dl[ytk] if len(tickers) > 1 else dl
                    sub = sub.dropna(subset=["Close"])
                    if len(sub) < 22:
                        failed_count += 1
                        continue
                    s_close = sub["Close"].copy()
                    s_close.index = pd.to_datetime(s_close.index).tz_localize(None)
                    s_vol = sub["Volume"].copy()
                    s_ret = s_close.pct_change().dropna()
                    aligned = pd.concat([target_ret.rename("t"), s_ret.rename("p")], axis=1).dropna().tail(60)
                    corr_val = float(aligned["t"].corr(aligned["p"])) if len(aligned) >= 15 else 0.0
                    if math.isnan(corr_val):
                        corr_val = 0.0
                    avg_val = float((s_close * s_vol).tail(20).mean()) / 1e8
                    nodes.append({
                        "code": c,
                        "name": stocks_info.get(c, {}).get("name", c),
                        "is_target": False,
                        "ret_1d": _ret_n(s_close, 1) or 0.0,
                        "ret_20d": _ret_n(s_close, 20) or 0.0,
                        "ret_60d": _ret_n(s_close, 60) or 0.0,
                        "corr": round(corr_val, 2),
                        "avg_val_20d": round(max(avg_val, 0.05), 2),
                    })
                    peer_returns_map[c] = s_ret
                except Exception:
                    failed_count += 1
        except Exception:
            failed_count = len(selected_peers)

    # 計算同業間高相關連線 (corr >= 0.72)
    peer_links = []
    peer_codes = [n["code"] for n in nodes if not n["is_target"]]
    for i in range(len(peer_codes)):
        for j in range(i + 1, len(peer_codes)):
            c1, c2 = peer_codes[i], peer_codes[j]
            if c1 in peer_returns_map and c2 in peer_returns_map:
                al = pd.concat([peer_returns_map[c1], peer_returns_map[c2]], axis=1).dropna().tail(60)
                if len(al) >= 15:
                    cv = _safe_float(al.iloc[:, 0].corr(al.iloc[:, 1]), 0.0)
                    if cv >= 0.72:
                        peer_links.append({"source": c1, "target": c2, "corr": round(cv, 2)})

    # 統計摘要
    peer_only = [n for n in nodes if not n["is_target"]]
    rets_20 = [n["ret_20d"] for n in nodes]
    median_20d = round(float(np.median(rets_20)), 2) if rets_20 else 0.0
    sorted_by_20d = sorted(nodes, key=lambda x: x["ret_20d"], reverse=True)
    rank_20d = next((idx + 1 for idx, x in enumerate(sorted_by_20d) if x["code"] == code), 1)
    avg_corr = round(float(np.mean([n["corr"] for n in peer_only])), 2) if peer_only else 0.0
    top_sync = sorted(peer_only, key=lambda x: x["corr"], reverse=True)[:3]

    return {
        "industry": primary_ind,
        "sub_industry": sub_ind,
        "total_peers": total_peers,
        "sampled_peers": len(peer_only),
        "failed_count": failed_count,
        "target_ret_20d": target_node["ret_20d"],
        "median_20d": median_20d,
        "rel_strength_20d": round(target_node["ret_20d"] - median_20d, 2),
        "rank_20d": rank_20d,
        "rank_total": len(nodes),
        "avg_corr": avg_corr,
        "top_sync": [{"name": x["name"], "code": x["code"], "corr": x["corr"]} for x in top_sync],
        "nodes": nodes,
        "peer_links": peer_links[:25],
    }


def _build_margin_risk(df_price: pd.DataFrame, margin_rows: list, dt_rows: list, sbl_rows: list, code: str) -> dict:
    """建立籌碼風險分頁：真實融資維持率成本分佈、130% 斷頭壓力測試、當沖比、借券與處置狀態"""
    latest_close = float(df_price["Close"].iloc[-1])

    # 1. 融資融券歷史
    m_series = []
    cost_buckets = []
    stress_rows = []
    w_avg_cost = None
    latest_margin = 0
    latest_short = 0
    margin_util = 0.0
    latest_note = ""

    if margin_rows:
        mdf = pd.DataFrame(margin_rows)
        mdf["date"] = mdf["date"].astype(str)
        mdf = mdf.drop_duplicates("date").sort_values("date")
        p_idx = df_price.set_index("date")[["Open", "High", "Low", "Close"]]
        joined = mdf.set_index("date").join(p_idx, how="left")
        joined[["Open", "High", "Low", "Close"]] = joined[["Open", "High", "Low", "Close"]].ffill().bfill()
        joined["Typical"] = (joined["High"] + joined["Low"] + joined["Close"]) / 3.0

        last_r = joined.iloc[-1]
        latest_margin = int(_safe_float(last_r.get("MarginPurchaseTodayBalance"), 0))
        latest_short = int(_safe_float(last_r.get("ShortSaleTodayBalance"), 0))
        limit_q = _safe_float(last_r.get("MarginPurchaseLimit"), 0)
        margin_util = round((latest_margin / limit_q * 100.0), 2) if limit_q > 0 else 0.0
        latest_note = str(last_r.get("Note", "")).strip()

        for dt, r in joined.tail(40).iterrows():
            mb = int(_safe_float(r.get("MarginPurchaseTodayBalance"), 0))
            my = int(_safe_float(r.get("MarginPurchaseYesterdayBalance"), 0))
            sb = int(_safe_float(r.get("ShortSaleTodayBalance"), 0))
            m_series.append({
                "date": dt,
                "margin_bal": mb,
                "margin_chg": mb - my,
                "short_bal": sb,
                "close": round(_safe_float(r["Close"], latest_close), 2),
                "note": str(r.get("Note", "")).strip(),
            })

        # 等比例換手模型估算剩餘融資成本池
        init_bal = _safe_float(joined["MarginPurchaseYesterdayBalance"].iloc[0], 0.0)
        init_px = _safe_float(joined["Close"].iloc[0], latest_close)
        pool = {"_init_": [init_bal, init_px]}
        prev_bal = init_bal

        for dt, r in joined.iterrows():
            yest = _safe_float(r.get("MarginPurchaseYesterdayBalance"), prev_bal)
            buy = _safe_float(r.get("MarginPurchaseBuy"), 0.0)
            sell = _safe_float(r.get("MarginPurchaseSell"), 0.0) + _safe_float(r.get("MarginPurchaseCashRepayment"), 0.0)
            today_b = _safe_float(r.get("MarginPurchaseTodayBalance"), prev_bal)
            px = _safe_float(r["Typical"], latest_close)

            gap = yest - prev_bal
            if abs(gap) > 0.5:
                if gap > 0:
                    pool[f"{dt}_g"] = [gap, px]
                else:
                    tot_p = sum(v[0] for v in pool.values())
                    if tot_p > 0:
                        kr = max(0.0, (tot_p + gap) / tot_p)
                        for k in list(pool.keys()):
                            pool[k][0] *= kr

            tot_p = sum(v[0] for v in pool.values())
            if tot_p > 0 and sell > 0:
                kr = max(0.0, (tot_p - sell) / tot_p)
                for k in list(pool.keys()):
                    pool[k][0] *= kr
                    if pool[k][0] < 0.01:
                        del pool[k]
            if buy > 0:
                pool[dt] = [buy, px]
            prev_bal = today_b

        tot_q = sum(v[0] for v in pool.values())
        if tot_q > 0:
            w_avg_cost = round(sum(v[0] * v[1] for v in pool.values()) / tot_q, 2)
            # 動態切 6 個價格成本帶
            prices = [v[1] for v in pool.values() if v[0] > 0.5]
            p_min, p_max = min(prices), max(prices)
            step = max(5.0, round((p_max - p_min) / 6.0 / 5.0) * 5.0) if p_max > p_min else 10.0
            start_b = math.floor(p_min / step) * step
            for i in range(7):
                lo = start_b + i * step
                hi = lo + step
                q = sum(v[0] for v in pool.values() if lo <= v[1] < hi)
                if q >= 1:
                    cost_buckets.append({
                        "range": f"{int(lo)}-{int(hi)}",
                        "lots": int(round(q)),
                        "pct": round(q / tot_q * 100.0, 1),
                        "call_60": f"{round(lo * 0.78, 1)}-{round(hi * 0.78, 1)}",
                        "call_50": f"{round(lo * 0.65, 1)}-{round(hi * 0.65, 1)}",
                    })

            # 壓力測試表（現價 +5%, 現價, -5%, -10%, -15%, -20%）
            for mult, label in [(1.05, "+5%"), (1.0, "現價"), (0.95, "-5%"), (0.90, "跌停 -10%"), (0.85, "-15%"), (0.80, "-20%")]:
                tpx = round(latest_close * mult, 1)
                q6 = sum(v[0] for v in pool.values() if tpx < v[1] * 0.78)
                q5 = sum(v[0] for v in pool.values() if tpx < v[1] * 0.65)
                stress_rows.append({
                    "label": label,
                    "price": tpx,
                    "lots_60": int(round(q6)),
                    "pct_60": round(q6 / tot_q * 100.0, 1),
                    "lots_50": int(round(q5)),
                    "pct_50": round(q5 / tot_q * 100.0, 1),
                })

    # 2. 當沖比歷史
    dt_series = []
    if dt_rows:
        vol_map = dict(zip(df_price["date"], df_price["Volume"]))
        for r in dt_rows[-30:]:
            d = str(r.get("date"))
            dt_vol = _safe_float(r.get("Volume"), 0.0)
            tot_vol = _safe_float(vol_map.get(d), 0.0)
            ratio = round((dt_vol / tot_vol) * 100.0, 1) if tot_vol > 0 else 0.0
            dt_series.append({
                "date": d,
                "dt_lots": int(round(dt_vol / 1000.0)),
                "ratio": min(ratio, 100.0),
            })

    # 3. 近期借券明細摘要
    sbl_recent = []
    if sbl_rows:
        for r in sbl_rows[-12:]:
            sbl_recent.append({
                "date": str(r.get("date", "")),
                "type": str(r.get("transaction_type", "")),
                "lots": int(_safe_float(r.get("volume"), 0)),
                "fee_rate": round(_safe_float(r.get("fee_rate"), 0.0), 2),
            })

    # 4. 處置雷達狀態（複用現有 modules/disposal_radar.py）
    disposal_status = {"in_disposal": False, "near_disposal": False, "has_short_squeeze": False, "level": "正常交易"}
    try:
        from modules.disposal_radar import get_stock_disposal_status
        ds = get_stock_disposal_status(code)
        if isinstance(ds, dict):
            disposal_status["in_disposal"] = bool(ds.get("in_disposal"))
            disposal_status["near_disposal"] = bool(ds.get("near_disposal"))
            disposal_status["has_short_squeeze"] = bool(ds.get("has_short_squeeze"))
            if ds.get("in_disposal"):
                disposal_status["level"] = "處置中（分盤撮合）"
            elif ds.get("near_disposal"):
                disposal_status["level"] = str((ds.get("near_disposal_info") or {}).get("level", "注意警戒"))
            elif "11" in latest_note or "A" in latest_note:
                disposal_status["level"] = f"信用管制注意（{latest_note}）"
    except Exception:
        pass

    return {
        "latest_margin": latest_margin,
        "latest_short": latest_short,
        "margin_util": margin_util,
        "latest_note": latest_note or "正常",
        "w_avg_cost": w_avg_cost,
        "call_price_from_avg_60": round(w_avg_cost * 0.78, 1) if w_avg_cost else None,
        "call_price_from_avg_50": round(w_avg_cost * 0.65, 1) if w_avg_cost else None,
        "est_maint_ratio_60": round((latest_close / (w_avg_cost * 0.60)) * 100.0, 1) if w_avg_cost else None,
        "margin_series": m_series,
        "cost_buckets": cost_buckets,
        "stress_rows": stress_rows,
        "day_trade_series": dt_series,
        "avg_dt_ratio_5d": round(float(np.mean([x["ratio"] for x in dt_series[-5:]])), 1) if dt_series else None,
        "sbl_recent": sbl_recent,
        "disposal": disposal_status,
    }


def build_v2_payload(code: str, force_refresh: bool = False) -> dict:
    """建立單檔股票的完整 V2 AI 儀表板 JSON 資料包（含型態回測 / 新聞情緒 / 財報估值 / AI 研判 / 策略回測）"""
    code = str(code).strip().upper()
    if not force_refresh:
        cached = _load_json_cache(f"stock_v2_p3_{code}", ttl=CACHE_TTL_SEC)
        if cached:
            return cached

    stocks_info = _load_tw_stocks_info()
    stock_meta = stocks_info.get(code, {"code": code, "name": code, "industries": ["其他"], "market": "上市", "type": "twse"})

    # 1. 平行向 FinMind 抓所有必要資料集
    now = datetime.now()
    d_price = (now - timedelta(days=560)).strftime("%Y-%m-%d")
    d_inst = (now - timedelta(days=400)).strftime("%Y-%m-%d")
    d_margin = (now - timedelta(days=365)).strftime("%Y-%m-%d")
    d_dt = (now - timedelta(days=60)).strftime("%Y-%m-%d")
    d_per = (now - timedelta(days=365 * 5 + 30)).strftime("%Y-%m-%d")
    d_rev = (now - timedelta(days=365 * 3 + 45)).strftime("%Y-%m-%d")
    d_div = (now - timedelta(days=365 * 11)).strftime("%Y-%m-%d")
    d_sh = (now - timedelta(days=380)).strftime("%Y-%m-%d")
    d_sbl = (now - timedelta(days=35)).strftime("%Y-%m-%d")
    d_fs = (now - timedelta(days=950)).strftime("%Y-%m-%d")

    tasks = {
        "inst": ("TaiwanStockInstitutionalInvestorsBuySell", d_inst),
        "margin": ("TaiwanStockMarginPurchaseShortSale", d_margin),
        "daytrade": ("TaiwanStockDayTrading", d_dt),
        "per": ("TaiwanStockPER", d_per),
        "rev": ("TaiwanStockMonthRevenue", d_rev),
        "div": ("TaiwanStockDividend", d_div),
        "shareholding": ("TaiwanStockShareholding", d_sh),
        "sbl": ("TaiwanStockSecuritiesLending", d_sbl),
        "fs": ("TaiwanStockFinancialStatements", d_fs),
    }

    fetched = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        fut_price = ex.submit(_fetch_price_df, code, stock_meta)
        futs = {ex.submit(_finmind_get, ds, code, sd, 14): k for k, (ds, sd) in tasks.items()}
        df_raw, price_src = fut_price.result()
        for f in as_completed(futs):
            k = futs[f]
            try:
                fetched[k] = f.result()
            except Exception:
                fetched[k] = []

    if df_raw.empty:
        return {"error": f"無法取得 {code} 的股價資料，請確認股票代號是否正確。"}

    df = _compute_technical_frame(df_raw)
    df_260 = df.tail(260).reset_index(drop=True)
    last = df_260.iloc[-1]
    prev = df_260.iloc[-2] if len(df_260) >= 2 else last

    latest_close = round(float(last["Close"]), 2)
    prev_close = round(float(prev["Close"]), 2)
    spread = _safe_float(last.get("Spread"), latest_close - prev_close)
    if spread is None:
        spread = latest_close - prev_close
    chg_pct = round((spread / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
    vol_lots = int(round(_safe_float(last["Volume"], 0.0) / 1000.0))
    turnover_cnt = int(_safe_float(last.get("Turnover"), 0)) if pd.notna(last.get("Turnover")) else None

    # ── 2. 整理三大法人（區分買進股數、賣出股數與淨買賣張數）──
    inst_daily = {}
    for row in fetched.get("inst", []):
        dt = str(row.get("date"))
        nm = str(row.get("name", ""))
        b_sh = _safe_float(row.get("buy"), 0.0)
        s_sh = _safe_float(row.get("sell"), 0.0)
        if dt not in inst_daily:
            inst_daily[dt] = {"f": 0.0, "t": 0.0, "d": 0.0, "buy_sh": 0.0, "sell_sh": 0.0}
        inst_daily[dt]["buy_sh"] += b_sh
        inst_daily[dt]["sell_sh"] += s_sh
        net_lots = (b_sh - s_sh) / 1000.0
        if "Foreign" in nm:
            inst_daily[dt]["f"] += net_lots
        elif "Investment_Trust" in nm:
            inst_daily[dt]["t"] += net_lots
        elif "Dealer" in nm:
            inst_daily[dt]["d"] += net_lots

    inst_dates = sorted(inst_daily.keys())
    inst_series = []
    cum_f, cum_t, cum_d = 0.0, 0.0, 0.0
    for dt in inst_dates[-60:]:
        rec = inst_daily[dt]
        f_v = round(rec["f"], 0)
        t_v = round(rec["t"], 0)
        d_v = round(rec["d"], 0)
        tot = round(f_v + t_v + d_v, 0)
        cum_f += f_v
        cum_t += t_v
        cum_d += d_v
        inst_series.append({
            "date": dt,
            "foreign": int(f_v),
            "trust": int(t_v),
            "dealer": int(d_v),
            "total": int(tot),
            "cum_total": int(cum_f + cum_t + cum_d),
            "buy_sh": rec["buy_sh"],
            "sell_sh": rec["sell_sh"],
        })

    inst_5d = sum(x["total"] for x in inst_series[-5:]) if inst_series else 0
    inst_20d = sum(x["total"] for x in inst_series[-20:]) if inst_series else 0

    # 法人 vs 非法人買賣力占比（近 20 日平均，以真實法人買賣股數 / 總成交股數）
    vol_lookup = dict(zip(df_260["date"], df_260["Volume"]))
    inst_buy_ratios, inst_sell_ratios = [], []
    for x in inst_series[-20:]:
        tv = _safe_float(vol_lookup.get(x["date"]), 0.0)
        if tv > 0:
            inst_buy_ratios.append(min(100.0, (x["buy_sh"] / tv) * 100.0))
            inst_sell_ratios.append(min(100.0, (x["sell_sh"] / tv) * 100.0))
    inst_buy_pct = round(float(np.mean(inst_buy_ratios)), 0) if inst_buy_ratios else 35.0
    inst_sell_pct = round(float(np.mean(inst_sell_ratios)), 0) if inst_sell_ratios else 35.0

    # ── 3. K線、VWAP、支撐壓力、成交價量結構 ──
    last20 = df_260.tail(20)
    last60 = df_260.tail(60)
    typ20 = (last20["High"] + last20["Low"] + last20["Close"]) / 3.0
    vwap20 = round(float((typ20 * last20["Volume"]).sum() / max(float(last20["Volume"].sum()), 1.0)), 2)
    vwap_diff_pct = round(((latest_close - vwap20) / vwap20) * 100.0, 2) if vwap20 > 0 else 0.0

    support_px = round(float(last60["Low"].quantile(0.10)), 2)
    resist_px = round(float(last60["High"].quantile(0.92)), 2)
    fair_px = round(float(df_260["Close"].tail(120).median()), 2)

    # 04 AI 籌碼熱區（60日分價量能五區）
    h60_min, h60_max = float(last60["Low"].min()), float(last60["High"].max())
    zones = []
    tot_v60 = max(float(last60["Volume"].sum()), 1.0)
    if h60_max > h60_min:
        edges = np.linspace(h60_max, h60_min, 6)  # 由高到低 5 帶
        labels = ["高檔壓力區", "次高套牢區", "中軸密集區", "成本均價區", "低檔支撐區"]
        colors = ["#ef4444", "#f97316", "#eab308", "#38bdf8", "#22c55e"]
        typ60 = (last60["High"] + last60["Low"] + last60["Close"]) / 3.0
        for idx in range(5):
            hi_e, lo_e = edges[idx], edges[idx + 1]
            mask = (typ60 <= hi_e + 1e-6) & (typ60 >= lo_e - 1e-6)
            v_z = float(last60.loc[mask, "Volume"].sum())
            zones.append({
                "label": labels[idx],
                "range": f"{round(lo_e, 1)}-{round(hi_e, 1)}",
                "pct": round(v_z / tot_v60 * 100.0, 1),
                "lots": int(round(v_z / 1000.0)),
                "color": colors[idx],
            })

    # 07 成交價格結構分布（近 30 個交易日滾動 20 日套牢/平盤/獲利占比）
    price_struct = []
    tail50 = df_260.tail(50).reset_index(drop=True)
    for i in range(20, len(tail50)):
        win_df = tail50.iloc[i - 20:i + 1]
        cur_c = float(tail50.loc[i, "Close"])
        typ_w = (win_df["High"] + win_df["Low"] + win_df["Close"]) / 3.0
        v_w = win_df["Volume"] / 1000.0
        trap = float(v_w[typ_w > cur_c * 1.02].sum())
        mid = float(v_w[(typ_w >= cur_c * 0.98) & (typ_w <= cur_c * 1.02)].sum())
        prof = float(v_w[typ_w < cur_c * 0.98].sum())
        price_struct.append({
            "date": tail50.loc[i, "date"][5:],
            "trap": round(trap, 0),
            "mid": round(mid, 0),
            "profit": round(prof, 0),
        })

    # ── 4. 籌碼風險（含融資維持率、當沖比、借券、處置）──
    chip_risk = _build_margin_risk(df_260, fetched.get("margin", []), fetched.get("daytrade", []), fetched.get("sbl", []), code)

    # ── 5. 多維評分與動能指標（全規則實算，無 NaN）──
    ma5 = _safe_float(last["MA5"], latest_close)
    ma10 = _safe_float(last["MA10"], latest_close)
    ma20 = _safe_float(last["MA20"], latest_close)
    ma60 = _safe_float(last["MA60"], latest_close)
    rsi14 = _safe_float(last["RSI14"], 50.0)
    atr14 = _safe_float(last["ATR14"], latest_close * 0.025)
    atr_pct = round((atr14 / latest_close) * 100.0, 2) if latest_close > 0 else 2.5
    bias20 = _safe_float(last["BIAS20"], 0.0)

    # 趨勢分 (0-100)
    trend_score = 50.0
    trend_score += 12 if latest_close > ma5 else -12
    trend_score += 12 if latest_close > ma20 else -12
    trend_score += 14 if latest_close > ma60 else -14
    trend_score += 10 if ma5 > ma20 else -10
    trend_score = round(_clamp(trend_score), 0)

    # 動能分 (20日紅K量 vs 黑K量 + RSI)
    red_vol = float(last20.loc[last20["Close"] >= last20["Open"], "Volume"].sum())
    blk_vol = float(last20.loc[last20["Close"] < last20["Open"], "Volume"].sum())
    bull_energy = round(_clamp((red_vol / max(red_vol + blk_vol, 1.0)) * 100.0, 5, 95), 0)
    bear_energy = round(100.0 - bull_energy, 0)
    energy_ratio = round(red_vol / max(blk_vol, 1.0), 2)
    momentum_score = round(_clamp(0.55 * bull_energy + 0.45 * rsi14), 0)

    # 法人分 & 籌碼健康分
    avg_vol20_lots = max(float(last20["Volume"].mean()) / 1000.0, 1.0)
    inst_5d_ratio = inst_5d / (avg_vol20_lots * 5.0)  # 近5日法人淨買賣佔5日均量比
    inst_score = round(_clamp(50.0 + inst_5d_ratio * 180.0), 0)

    dt_avg = chip_risk["avg_dt_ratio_5d"] if chip_risk["avg_dt_ratio_5d"] is not None else 35.0
    m_util = chip_risk["margin_util"]
    chip_health = round(_clamp(65.0 + (inst_score - 50.0) * 0.45 - max(0.0, dt_avg - 40.0) * 0.6 - max(0.0, m_util - 30.0) * 0.5), 0)

    # 流動性分與波動安全分
    avg_money20 = float(last20["Money"].mean()) / 1e8  # 億
    liq_score = round(_clamp(40.0 + math.log10(max(avg_money20, 0.1) + 1.0) * 38.0), 0)
    vol_risk = round(_clamp(atr_pct * 13.0), 0)
    vol_safety = round(100.0 - vol_risk, 0)

    overall_score = round(0.24 * trend_score + 0.22 * inst_score + 0.20 * chip_health + 0.18 * momentum_score + 0.16 * liq_score, 0)
    grade = "A" if overall_score >= 80 else ("B" if overall_score >= 65 else ("C" if overall_score >= 50 else ("D" if overall_score >= 35 else "E")))
    signal_rank = 1 if overall_score >= 80 else (2 if overall_score >= 65 else (3 if overall_score >= 50 else (4 if overall_score >= 35 else 5)))

    # 06 累積型 AI 預測路徑（以近 60 日真實對數報酬率 μ, σ 建立 1~10 日常態模型情境）
    log_rets = np.log(last60["Close"] / last60["Close"].shift(1)).dropna()
    mu_d = float(log_rets.mean()) if len(log_rets) >= 10 else 0.0
    sig_d = float(log_rets.std()) if len(log_rets) >= 10 else 0.02
    ann_drift = round(mu_d * 252 * 100.0, 1)
    # 10 日累積上漲/震盪/下跌機率（以 ±1.5% 為震盪帶）
    mu_10 = mu_d * 10.0
    sig_10 = max(sig_d * math.sqrt(10.0), 0.01)

    def _norm_cdf(x):
        return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))

    p_down = _norm_cdf((math.log(0.985) - mu_10) / sig_10)
    p_up = 1.0 - _norm_cdf((math.log(1.015) - mu_10) / sig_10)
    p_flat = max(0.0, 1.0 - p_up - p_down)

    proj_days = []
    for d in range(0, 11):
        mid_p = latest_close * math.exp(mu_d * d)
        up_p = latest_close * math.exp(mu_d * d + 0.85 * sig_d * math.sqrt(d))
        dn_p = latest_close * math.exp(mu_d * d - 0.85 * sig_d * math.sqrt(d))
        proj_days.append({
            "day": "今日" if d == 0 else f"{d}日後",
            "up": round(up_p, 1),
            "mid": round(mid_p, 1),
            "down": round(dn_p, 1),
        })

    # 13 情緒評分（全規則、無 NaN）
    m_chg_5d = sum(x["margin_chg"] for x in chip_risk["margin_series"][-5:]) if chip_risk["margin_series"] else 0
    retail_sent = round(_clamp(50.0 + (m_chg_5d / max(avg_vol20_lots, 10.0)) * 20.0 + (dt_avg - 35.0) * 0.4), 0)
    inst_sent = inst_score
    main_sent = round(_clamp(0.5 * inst_score + 0.3 * momentum_score + 0.2 * (50.0 + vwap_diff_pct * 3.0)), 0)

    # 14 AI 信心維度（歷史 260 日簡單趨勢規則 5 日勝率回測）
    df_bt = df_260.dropna(subset=["MA5", "MA20"]).copy()
    df_bt["fwd5"] = df_bt["Close"].shift(-5) / df_bt["Close"] - 1.0
    df_bt = df_bt.dropna(subset=["fwd5"])
    if len(df_bt) >= 20:
        sig_bull = df_bt["MA5"] > df_bt["MA20"]
        hits = ((sig_bull & (df_bt["fwd5"] > 0)) | (~sig_bull & (df_bt["fwd5"] <= 0))).mean()
        hit_rate = round(float(hits) * 100.0, 0)
    else:
        hit_rate = 50.0

    avail_cnt = sum([
        1,  # price
        1 if inst_series else 0,
        1 if chip_risk["margin_series"] else 0,
        1 if fetched.get("per") else 0,
        1 if fetched.get("rev") else 0,
    ])
    data_completeness = int(round(avail_cnt / 5.0 * 100))
    sig_stability = round(_clamp(100.0 - abs(bias20) * 3.0 - atr_pct * 5.0), 0)
    ai_confidence = round(0.4 * hit_rate + 0.3 * data_completeness + 0.3 * sig_stability, 0)

    # 短線風險評分細項（09）
    inst_sell_anom = round(_clamp(50.0 - inst_5d_ratio * 200.0), 0)
    turnover_rate_20d = round(_clamp((avg_vol20_lots / max(float(df_260["Volume"].mean()) / 1000.0, 1.0)) * 45.0), 0)
    pullback_risk = round(_clamp(35.0 + max(0.0, bias20) * 3.2 + (rsi14 - 50.0) * 0.5), 0)
    intraday_amp = float(((last20["High"] - last20["Low"]) / last20["Close"]).mean() * 100.0)
    intraday_vol_score = round(_clamp(intraday_amp * 11.0), 0)
    short_risk_idx = round(0.25 * inst_sell_anom + 0.20 * min(dt_avg, 100.0) + 0.30 * pullback_risk + 0.25 * intraday_vol_score, 0)

    # 決策語意
    if overall_score >= 68 and inst_5d > 0:
        badge, main_phrase, lamp = "AI BULLISH", "法人積極進場", "green"
    elif overall_score <= 42 or (inst_5d < 0 and latest_close < ma20):
        badge, main_phrase, lamp = "AI CAUTION", "高檔法人賣超" if latest_close >= ma60 * 0.95 else "弱勢籌碼鬆動", "red"
    else:
        badge, main_phrase, lamp = "AI CAUTION" if inst_5d < 0 else "AI NEUTRAL", "法人震盪換手" if inst_5d >= 0 else "高檔法人賣超", "yellow"

    trend_text = "多頭排列" if (latest_close > ma20 and ma5 > ma20) else ("空頭弱勢" if latest_close < ma20 and latest_close < ma60 else "中性偏多" if latest_close >= ma20 else "震盪偏弱")
    short_state = "強勢上攻" if chg_pct >= 3 and latest_close > ma5 else ("弱勢回測" if chg_pct <= -3 else "區間震盪")

    # ── 6. 基本面 4 圖表（月營收、5年PE/PB河流圖、股利殖利率、外資持股比率）──
    # 24 月營收
    rev_rows = fetched.get("rev", [])
    rev_series = []
    rev_summary = {}
    if rev_rows:
        rdf = pd.DataFrame(rev_rows).drop_duplicates(["revenue_year", "revenue_month"]).sort_values(["revenue_year", "revenue_month"]).reset_index(drop=True)
        rdf["ym"] = rdf.apply(lambda r: f"{int(r['revenue_year'])}/{int(r['revenue_month']):02d}", axis=1)
        rdf["rev_b"] = pd.to_numeric(rdf["revenue"], errors="coerce") / 1e8
        ym_map = dict(zip(rdf["ym"], rdf["rev_b"]))
        yoy_list, mom_list = [], []
        for idx, r in rdf.iterrows():
            y, m, val = int(r["revenue_year"]), int(r["revenue_month"]), float(r["rev_b"])
            prev_y = ym_map.get(f"{y - 1}/{m:02d}")
            yoy = round((val / prev_y - 1.0) * 100.0, 1) if prev_y and prev_y > 0 else None
            prev_m_val = float(rdf.loc[idx - 1, "rev_b"]) if idx > 0 else None
            mom = round((val / prev_m_val - 1.0) * 100.0, 1) if prev_m_val and prev_m_val > 0 else None
            yoy_list.append(yoy)
            mom_list.append(mom)
        rdf["yoy"] = yoy_list
        rdf["mom"] = mom_list
        for _, r in rdf.tail(24).iterrows():
            rev_series.append({
                "ym": r["ym"],
                "rev": round(float(r["rev_b"]), 2),
                "yoy": _safe_float(r["yoy"], None),
                "mom": _safe_float(r["mom"], None),
            })
        # 今年累計年增
        cur_y = int(rdf.iloc[-1]["revenue_year"])
        cur_m = int(rdf.iloc[-1]["revenue_month"])
        ytd_cur = rdf[(rdf["revenue_year"] == cur_y) & (rdf["revenue_month"] <= cur_m)]["rev_b"].sum()
        ytd_prev = rdf[(rdf["revenue_year"] == cur_y - 1) & (rdf["revenue_month"] <= cur_m)]["rev_b"].sum()
        ytd_yoy = round(float(ytd_cur / ytd_prev - 1.0) * 100.0, 1) if ytd_prev > 0 else None
        rev_summary = {
            "latest_ym": rdf.iloc[-1]["ym"],
            "latest_rev": round(float(rdf.iloc[-1]["rev_b"]), 2),
            "latest_yoy": _safe_float(rdf.iloc[-1]["yoy"], None),
            "latest_mom": _safe_float(rdf.iloc[-1]["mom"], None),
            "ytd_yoy": ytd_yoy,
        }

    # 25 近 5 年本益比／淨值比河流圖
    per_rows = fetched.get("per", [])
    river_data = {"dates": [], "per": [], "pbr": [], "per_q": {}, "pbr_q": {}, "summary": {}}
    if per_rows:
        pdf = pd.DataFrame(per_rows).drop_duplicates("date").sort_values("date")
        pdf["PER"] = pd.to_numeric(pdf["PER"], errors="coerce")
        pdf["PBR"] = pd.to_numeric(pdf["PBR"], errors="coerce")
        pdf["dividend_yield"] = pd.to_numeric(pdf["dividend_yield"], errors="coerce")
        valid_per = pdf["PER"].dropna()
        valid_per = valid_per[(valid_per > 0) & (valid_per < 300)]
        valid_pbr = pdf["PBR"].dropna()
        valid_pbr = valid_pbr[(valid_pbr > 0) & (valid_pbr < 50)]

        # 每週採樣（最多 ~260 點，繪圖滑順又保留 5 年完整度）
        sampled = pdf.iloc[::5].copy()
        if sampled.iloc[-1]["date"] != pdf.iloc[-1]["date"]:
            sampled = pd.concat([sampled, pdf.tail(1)])

        cur_per = _safe_float(pdf["PER"].dropna().iloc[-1], None) if not pdf["PER"].dropna().empty else None
        cur_pbr = _safe_float(pdf["PBR"].dropna().iloc[-1], None) if not pdf["PBR"].dropna().empty else None
        cur_dy = _safe_float(pdf["dividend_yield"].dropna().iloc[-1], None) if not pdf["dividend_yield"].dropna().empty else None

        per_pct = round(float((valid_per <= cur_per).mean() * 100.0), 0) if (cur_per and len(valid_per) > 10) else None
        pbr_pct = round(float((valid_pbr <= cur_pbr).mean() * 100.0), 0) if (cur_pbr and len(valid_pbr) > 10) else None

        def _val_zone(p):
            if p is None:
                return "資料不足"
            return "偏低" if p < 25 else ("合理區間" if p <= 75 else "偏高")

        river_data = {
            "dates": sampled["date"].tolist(),
            "per": [round(float(x), 2) if pd.notna(x) and 0 < x < 300 else None for x in sampled["PER"]],
            "pbr": [round(float(x), 2) if pd.notna(x) and 0 < x < 50 else None for x in sampled["PBR"]],
            "per_q": {str(q): round(float(valid_per.quantile(q / 100.0)), 2) for q in [10, 25, 50, 75, 90]} if len(valid_per) > 10 else {},
            "pbr_q": {str(q): round(float(valid_pbr.quantile(q / 100.0)), 2) for q in [10, 25, 50, 75, 90]} if len(valid_pbr) > 10 else {},
            "summary": {
                "per": round(cur_per, 2) if cur_per else None,
                "per_pct": int(per_pct) if per_pct is not None else None,
                "per_zone": _val_zone(per_pct),
                "pbr": round(cur_pbr, 2) if cur_pbr else None,
                "pbr_pct": int(pbr_pct) if pbr_pct is not None else None,
                "pbr_zone": _val_zone(pbr_pct),
                "dividend_yield": round(cur_dy, 2) if cur_dy is not None else None,
            },
        }

    # 26 股利與殖利率（按所屬西元年度彙總，解決台積電季配重複問題）
    div_rows = fetched.get("div", [])
    div_series = []
    div_summary = {}
    if div_rows:
        by_year = {}
        for r in div_rows:
            yr_str = str(r.get("year", ""))
            m = re.search(r"(\d{2,4})", yr_str)
            if m:
                ynum = int(m.group(1))
                ad_year = ynum + 1911 if ynum < 1911 else ynum
            else:
                dt_s = str(r.get("date", ""))
                ad_year = int(dt_s[:4]) if len(dt_s) >= 4 and dt_s[:4].isdigit() else None
            if not ad_year:
                continue
            cash = _safe_float(r.get("CashEarningsDistribution"), 0.0) + _safe_float(r.get("CashStatutorySurplus"), 0.0)
            stock_d = _safe_float(r.get("StockEarningsDistribution"), 0.0) + _safe_float(r.get("StockStatutorySurplus"), 0.0)
            if ad_year not in by_year:
                by_year[ad_year] = {"cash": 0.0, "stock": 0.0}
            by_year[ad_year]["cash"] += cash
            by_year[ad_year]["stock"] += stock_d

        # 配對各年度平均殖利率（由 per_rows 計算）
        yr_dy = {}
        if per_rows:
            pdf_dy = pd.DataFrame(per_rows)
            pdf_dy["yr"] = pdf_dy["date"].astype(str).str.slice(0, 4).astype(int)
            pdf_dy["dy"] = pd.to_numeric(pdf_dy["dividend_yield"], errors="coerce")
            yr_dy = pdf_dy.groupby("yr")["dy"].mean().round(2).to_dict()

        years_sorted = sorted(by_year.keys())[-11:]
        consec = 0
        for y in reversed(years_sorted):
            if by_year[y]["cash"] > 0:
                consec += 1
            else:
                break
        for y in years_sorted:
            div_series.append({
                "year": str(y),
                "cash": round(by_year[y]["cash"], 2),
                "stock": round(by_year[y]["stock"], 2),
                "yield": _safe_float(yr_dy.get(y), None),
            })
        if div_series:
            div_summary = {
                "latest_year": div_series[-1]["year"],
                "latest_cash": div_series[-1]["cash"],
                "latest_stock": div_series[-1]["stock"],
                "current_yield": river_data["summary"].get("dividend_yield"),
                "consecutive_years": consec,
            }

    # 27 外資持股比率（近一年 vs 股價）
    sh_rows = fetched.get("shareholding", [])
    sh_series = []
    sh_summary = {}
    if sh_rows:
        sdf = pd.DataFrame(sh_rows).drop_duplicates("date").sort_values("date")
        p_map = dict(zip(df["date"], df["Close"]))
        for _, r in sdf.tail(260).iterrows():
            dt = str(r.get("date"))
            ratio = _safe_float(r.get("ForeignInvestmentSharesRatio"), None)
            rem = _safe_float(r.get("ForeignInvestmentRemainRatio"), None)
            px = _safe_float(p_map.get(dt), None)
            if ratio is not None:
                sh_series.append({
                    "date": dt,
                    "ratio": round(ratio, 2),
                    "remain": round(rem, 2) if rem is not None else None,
                    "close": round(px, 2) if px is not None else None,
                })
        if sh_series:
            cur_sh = sh_series[-1]["ratio"]
            sh_20 = sh_series[-21]["ratio"] if len(sh_series) > 20 else sh_series[0]["ratio"]
            sh_1y = sh_series[0]["ratio"]
            sh_summary = {
                "current": cur_sh,
                "chg_20d": round(cur_sh - sh_20, 2),
                "chg_1y": round(cur_sh - sh_1y, 2),
                "remain": sh_series[-1]["remain"],
            }

    # ── 7. 產業星鏈（Card 19）──
    constellation = _build_constellation(code, stock_meta, df_260, stocks_info)

    # ── 8. 週K / 月K、型態辨識、型態回測、新聞情緒、財報估值、AI 研判與策略回測資料 ──
    df_weekly = _resample_kline(df, "W-FRI")
    df_monthly = _resample_kline(df, "ME")
    patterns = _detect_patterns(df_260)
    pattern_backtest = _compute_pattern_backtest(df)
    news_sentiment = _fetch_news_sentiment(code, stock_meta.get("name", code), df_260)

    # 8A. 季度財報與三率估值（Phase 2: 財報估值）
    fs_rows = fetched.get("fs", [])
    quarters = []
    if fs_rows:
        q_map = {}
        for r in fs_rows:
            dt = str(r.get("date", ""))
            tp = str(r.get("type", ""))
            val = _safe_float(r.get("value"), None)
            if not dt or val is None:
                continue
            if dt not in q_map:
                q_map[dt] = {}
            q_map[dt][tp] = val
        for dt in sorted(q_map.keys())[-10:]:
            qm = q_map[dt]
            rev_v = qm.get("Revenue")
            gp_v = qm.get("GrossProfit")
            op_v = qm.get("OperatingIncome")
            ni_v = qm.get("IncomeAfterTaxes") or qm.get("EquityAttributableToOwnersOfParent")
            eps_v = qm.get("EPS")
            if rev_v is None and eps_v is None:
                continue
            yr_s, mo_s = dt[:4], dt[5:7]
            q_num = {"03": "Q1", "06": "Q2", "09": "Q3", "12": "Q4"}.get(mo_s, mo_s)
            gm = round((gp_v / rev_v) * 100.0, 2) if (gp_v is not None and rev_v and rev_v > 0) else None
            om = round((op_v / rev_v) * 100.0, 2) if (op_v is not None and rev_v and rev_v > 0) else None
            nm = round((ni_v / rev_v) * 100.0, 2) if (ni_v is not None and rev_v and rev_v > 0) else None
            quarters.append({
                "date": dt,
                "quarter": f"{yr_s} {q_num}",
                "revenue_b": round(rev_v / 1e8, 2) if rev_v is not None else None,
                "gross_b": round(gp_v / 1e8, 2) if gp_v is not None else None,
                "op_b": round(op_v / 1e8, 2) if op_v is not None else None,
                "net_b": round(ni_v / 1e8, 2) if ni_v is not None else None,
                "eps": round(eps_v, 2) if eps_v is not None else None,
                "gross_margin": gm,
                "op_margin": om,
                "net_margin": nm,
            })

    valid_eps_q = [q["eps"] for q in quarters if q["eps"] is not None]
    ttm_eps = round(sum(valid_eps_q[-4:]), 2) if len(valid_eps_q) >= 4 else (round(valid_eps_q[-1] * 4, 2) if valid_eps_q else None)
    ann_eps = round(valid_eps_q[-1] * 4, 2) if valid_eps_q else None

    per_q = river_data.get("per_q", {})
    val_bands = []
    fair_pe_price = None
    fair_gap_pct = None
    if ttm_eps and ttm_eps > 0:
        band_defs = [
            ("便宜價 (P10)", _safe_float(per_q.get("10"), 12.0), "#22c55e"),
            ("偏低價 (P25)", _safe_float(per_q.get("25"), 16.0), "#38bdf8"),
            ("合理價 (P50)", _safe_float(per_q.get("50"), 20.0), "#8b95ff"),
            ("偏高價 (P75)", _safe_float(per_q.get("75"), 26.0), "#f59e0b"),
            ("昂貴價 (P90)", _safe_float(per_q.get("90"), 34.0), "#ff5c77"),
        ]
        for lb, mult, col in band_defs:
            px_val = round(ttm_eps * mult, 1)
            gap = round((px_val / latest_close - 1.0) * 100.0, 1) if latest_close > 0 else 0.0
            val_bands.append({"label": lb, "mult": round(mult, 1), "price": px_val, "gap_pct": gap, "color": col})
            if "P50" in lb:
                fair_pe_price = px_val
                fair_gap_pct = gap

    latest_q = quarters[-1] if quarters else {}
    financials_val = {
        "quarters": quarters[-8:],
        "ttm_eps": ttm_eps,
        "ann_eps": ann_eps,
        "latest_quarter": latest_q.get("quarter", "--"),
        "latest_gm": latest_q.get("gross_margin"),
        "latest_om": latest_q.get("op_margin"),
        "latest_nm": latest_q.get("net_margin"),
        "fair_pe_price": fair_pe_price,
        "fair_gap_pct": fair_gap_pct,
        "val_bands": val_bands,
    }

    # ATR 紀律防守參考價（近1.5倍真實波幅）與風險警示標籤
    atr_stop = round(max(0.1, latest_close - 1.5 * atr14), 1)
    risk_flags = []
    if chip_risk.get("disposal", {}).get("in_disposal"):
        risk_flags.append("🚨 處置分盤中")
    elif chip_risk.get("latest_note") and chip_risk["latest_note"] != "正常":
        risk_flags.append(f"⚠️ 信用管制({chip_risk['latest_note']})")
    if chip_risk.get("est_maint_ratio_60") is not None and chip_risk["est_maint_ratio_60"] < 135:
        risk_flags.append(f"⚠️ 融資均池維持率 {chip_risk['est_maint_ratio_60']}%")
    if chip_risk.get("avg_dt_ratio_5d") is not None and chip_risk["avg_dt_ratio_5d"] >= 50:
        risk_flags.append(f"⚡ 高當沖 {chip_risk['avg_dt_ratio_5d']}%")

    # 8B. AI 研判（多空劇本 + 四大構面檢核清單 + 結構化總評）
    risk_dist = max(latest_close - atr_stop, 0.5)
    reward_dist = max(resist_px - latest_close, 0.0)
    rr_ratio = round(reward_dist / risk_dist, 2)

    pros_list, cons_list = [], []
    if latest_close > ma20:
        pros_list.append(f"技術面：收盤 {latest_close} 站上月線 MA20（{round(ma20, 1)}）")
    else:
        cons_list.append(f"技術面：收盤 {latest_close} 仍在月線 MA20（{round(ma20, 1)}）之下，上檔具均線反壓")
    if inst_5d > 0:
        pros_list.append(f"籌碼面：三大法人近 5 日合計買超 +{int(inst_5d):,} 張")
    else:
        cons_list.append(f"籌碼面：三大法人近 5 日合計賣超 {int(inst_5d):,} 張")
    if rev_summary.get("latest_yoy") is not None:
        if rev_summary["latest_yoy"] >= 15:
            pros_list.append(f"基本面：{rev_summary['latest_ym']} 月營收年增 +{rev_summary['latest_yoy']}%（強勁成長）")
        elif rev_summary["latest_yoy"] < 0:
            cons_list.append(f"基本面：{rev_summary['latest_ym']} 月營收年減 {rev_summary['latest_yoy']}%")
    if len(valid_eps_q) >= 2 and valid_eps_q[-1] > valid_eps_q[-2]:
        pros_list.append(f"獲利動能：最新單季 EPS {valid_eps_q[-1]} 元較前季（{valid_eps_q[-2]} 元）成長")
    elif len(valid_eps_q) >= 2 and valid_eps_q[-1] < valid_eps_q[-2]:
        cons_list.append(f"獲利動能：最新單季 EPS {valid_eps_q[-1]} 元較前季（{valid_eps_q[-2]} 元）下滑")
    if river_data.get("summary", {}).get("per_pct") is not None:
        pp = river_data["summary"]["per_pct"]
        if pp <= 35:
            pros_list.append(f"評價位階：本益比處於近 5 年偏低百分位（P{pp}）")
        elif pp >= 75:
            cons_list.append(f"評價位階：本益比處於近 5 年偏高區（P{pp}，需留意修正估值風險）")
    for rf in risk_flags:
        cons_list.append(f"籌碼風險：{rf}")
    if not pros_list:
        pros_list.append("短線具跌深技術性反彈觀察空間，留意量能是否放大")
    if not cons_list:
        cons_list.append("目前未見顯著信用管制或極端乖離警報，仍需嚴守防守價")

    ai_review = {
        "stance": "偏多佈局" if (overall_score >= 68 and inst_5d >= 0) else ("保守觀望 / 嚴控風險" if (overall_score < 48 or len(risk_flags) >= 2) else "區間操作 / 分批觀察"),
        "action_plan": {
            "support_zone": f"{round(support_px * 0.98, 1)} ～ {round(support_px * 1.02, 1)} 元",
            "vwap_ref": f"{vwap20} 元（目前乖離 {vwap_diff_pct:+.1f}%）",
            "atr_stop": f"{atr_stop} 元（1.5x ATR14 = {round(1.5 * atr14, 1)} 元）",
            "target_zone": f"{resist_px} 元（近60日高檔壓力區）",
            "rr_ratio": rr_ratio,
        },
        "pros": pros_list,
        "cons": cons_list,
        "paragraphs": [
            f"【趨勢與位階】{stock_meta.get('name', code)}（{code}）最新收盤 {latest_close} 元（日漲跌 {chg_pct:+.2f}%），目前處於「{trend_text} / {short_state}」結構，近 20 日均價 VWAP 為 {vwap20} 元，RSI(14) 位於 {round(rsi14, 1)}。短線關鍵支撐落在 {support_px} 元，上檔壓力區約 {resist_px} 元。",
            f"【籌碼與風險】三大法人近 5 日淨買賣 {int(inst_5d):+,} 張、近 20 日 {int(inst_20d):+,} 張；最新融資餘額 {chip_risk['latest_margin']:,} 張（使用率 {chip_risk['margin_util']}%），近 5 日平均當沖比 {chip_risk['avg_dt_ratio_5d'] if chip_risk['avg_dt_ratio_5d'] is not None else '--'}%。"
            + (f" 等比例模型推估場內融資均價約 {chip_risk['w_avg_cost']} 元（6成維持率約 {chip_risk['est_maint_ratio_60']}%）。" if chip_risk.get("w_avg_cost") else ""),
            f"【基本面與估值】"
            + (f"近四季 TTM EPS 合計 {ttm_eps} 元，最新單季毛利率 {latest_q.get('gross_margin')}% / 營益率 {latest_q.get('op_margin')}%；" if ttm_eps is not None else "")
            + (f"以 5 年中位數本益比推算合理參考價約 {fair_pe_price} 元（與現價差距 {fair_gap_pct:+.1f}%）。" if fair_pe_price else "目前以技術與籌碼位階為主觀察。"),
        ],
    }

    # 將每日法人合計淨買賣寫進 daily kline，供瀏覽器端「策略回測」即時回測法人跟單策略
    inst_net_by_date = {dt: round(v["f"] + v["t"] + v["d"], 1) for dt, v in inst_daily.items()}
    daily_records = _df_to_kline_records(df_260, 260)
    for rec in daily_records:
        rec["inst"] = inst_net_by_date.get(rec["date"], 0.0)

    # 讀取自選股作為手機一鍵快選膠囊
    quick_stocks = []
    try:
        wl_path = os.path.join(BASE_DIR, "data", "watchlist.json")
        if os.path.exists(wl_path):
            with open(wl_path, "r", encoding="utf-8") as f:
                for it in json.load(f):
                    c = str(it.get("code", "")).strip()
                    n = str(it.get("name", c)).strip()
                    if c:
                        quick_stocks.append({"code": c, "name": n})
    except Exception:
        pass
    seen_q = {x["code"] for x in quick_stocks}
    for dc, dn in [("2330", "台積電"), ("8358", "金居"), ("2317", "鴻海"), ("2454", "聯發科")]:
        if dc not in seen_q:
            quick_stocks.append({"code": dc, "name": dn})
            seen_q.add(dc)

    payload = {
        "meta": {
            "code": code,
            "name": stock_meta.get("name", code),
            "market": stock_meta.get("market", "上市"),
            "industries": stock_meta.get("industries", []),
            "price_source": price_src,
            "inst_source": "FinMind" if inst_series else "無資料",
            "margin_source": "FinMind" if chip_risk["margin_series"] else "無資料",
            "date_start": df_260["date"].iloc[0],
            "date_end": df_260["date"].iloc[-1],
            "trading_days": len(df_260),
            "inst_days": len(inst_dates),
            "generated_at": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),
        },
        "kpi": {
            "close": latest_close,
            "change": round(spread, 2),
            "change_pct": chg_pct,
            "volume_lots": vol_lots,
            "turnover_count": turnover_cnt,
            "open": round(float(last["Open"]), 2),
            "high": round(float(last["High"]), 2),
            "low": round(float(last["Low"]), 2),
            "latest_date": df_260["date"].iloc[-1],
            "data_count": len(df_260),
        },
        "kline": {
            "daily": daily_records,
            "weekly": _df_to_kline_records(df_weekly, 160),
            "monthly": _df_to_kline_records(df_monthly, 60),
            "vwap20": vwap20,
            "vwap_diff_pct": vwap_diff_pct,
            "support": support_px,
            "resistance": resist_px,
            "fair_price": fair_px,
            "atr14": round(atr14, 2),
            "atr_pct": atr_pct,
            "patterns": patterns,
            "pattern_backtest": pattern_backtest,
        },
        "overview": {
            "badge": badge,
            "trend_text": trend_text,
            "short_state": short_state,
            "main_phrase": main_phrase,
            "chip_structure": "偏多集中" if chip_health >= 65 else ("中性整理" if chip_health >= 45 else "偏弱鬆動"),
            "day_trade_risk": round(dt_avg, 0),
            "chip_health": int(chip_health),
            "atr_stop": atr_stop,
            "risk_flags": risk_flags,
            "overall_score": int(overall_score),
            "grade": grade,
            "radar_5d": {
                "labels": ["法人", "動能", "趨勢", "籌碼", "流動性", "波動安全"],
                "values": [int(inst_score), int(momentum_score), int(trend_score), int(chip_health), int(liq_score), int(vol_safety)],
            },
            "heat_zones": zones,
            "risk_radar": {
                "labels": ["籌碼風險", "波動風險", "隔日回檔", "賣出異常"],
                "values": [int(100 - chip_health), int(vol_risk), int(pullback_risk), int(inst_sell_anom)],
                "risk_index": int(short_risk_idx),
                "risk_level": "高" if short_risk_idx >= 65 else ("中高" if short_risk_idx >= 50 else ("中" if short_risk_idx >= 35 else "低")),
            },
            "projection": {
                "p_up": round(p_up * 100.0, 0),
                "p_flat": round(p_flat * 100.0, 0),
                "p_down": round(p_down * 100.0, 0),
                "ann_drift": ann_drift,
                "bias_label": "偏多" if p_up > p_down + 0.05 else ("偏空" if p_down > p_up + 0.05 else "中性"),
                "days": proj_days,
            },
            "price_struct": price_struct,
            "inst_series": inst_series[-20:],
            "inst_5d": int(inst_5d),
            "inst_20d": int(inst_20d),
            "short_risk_bars": [
                {"label": "主力賣出異常", "val": int(inst_sell_anom)},
                {"label": "籌碼換手熱度", "val": int(turnover_rate_20d)},
                {"label": "當沖比例(5日)", "val": int(round(dt_avg)) if chip_risk["avg_dt_ratio_5d"] is not None else None},
                {"label": "隔日回檔風險", "val": int(pullback_risk)},
                {"label": "日內波動率", "val": int(intraday_vol_score)},
            ],
        },
        "momentum": {
            "bull_energy": int(bull_energy),
            "bear_energy": int(bear_energy),
            "energy_ratio": energy_ratio,
            "health_rings": [
                {"label": "籌碼健康度", "val": int(chip_health), "color": "#22c55e"},
                {"label": "技術結構度", "val": int(trend_score), "color": "#f59e0b"},
                {"label": "資金動能度", "val": int(momentum_score), "color": "#60a5fa"},
                {"label": "波動安全度", "val": int(vol_safety), "color": "#a78bfa"},
            ],
            "lamp": lamp,
            "lamp_details": {
                "趨勢": trend_text,
                "籌碼": "偏多吸納" if inst_5d > 0 else "偏弱回檔",
                "動能": "動能偏強" if momentum_score >= 55 else "動能偏弱",
                "風險": "風險可控" if short_risk_idx < 55 else "波動偏高",
            },
            "sentiment": {
                "retail": int(retail_sent),
                "inst": int(inst_sent),
                "main": int(main_sent),
            },
            "confidence": {
                "overall": int(ai_confidence),
                "hit_rate": int(hit_rate),
                "completeness": data_completeness,
                "stability": int(sig_stability),
                "fit": int(round((hit_rate + sig_stability) / 2.0)),
            },
            "inst_buy_pct": int(inst_buy_pct),
            "non_inst_buy_pct": int(100 - inst_buy_pct),
            "inst_sell_pct": int(inst_sell_pct),
            "non_inst_sell_pct": int(100 - inst_sell_pct),
            "strength_rings": {
                "bull": int(bull_energy),
                "bear": int(bear_energy),
                "vol": int(liq_score),
                "rank": signal_rank,
                "score": int(overall_score),
            },
            "summary_text": (
                f"經 5 日主力與技術綜合研判（三大法人近 5 日合計 {int(inst_5d):+,} 張、"
                f"收盤相對 20 日均價 VWAP {vwap_diff_pct:+.1f}%、RSI(14) {round(rsi14, 1)}、"
                f"近 5 日融資變動 {m_chg_5d:+,} 張），目前呈現「{main_phrase}」格局；"
                f"短線 ATR 防守參考約 {atr_stop} 元，支撐 / 壓力區間 {support_px} ～ {resist_px} 元。"
                + (f" 特別留意：{'、'.join(risk_flags)}。" if risk_flags else "")
            ),
        },
        "quick_stocks": quick_stocks[:10],
        "constellation": constellation,
        "fundamentals": {
            "revenue": rev_series,
            "revenue_summary": rev_summary,
            "river": river_data,
            "dividends": div_series,
            "dividend_summary": div_summary,
            "shareholding": sh_series,
            "shareholding_summary": sh_summary,
        },
        "chip_risk": chip_risk,
        "financials_val": financials_val,
        "ai_review": ai_review,
        "news_sentiment": news_sentiment,
    }

    _save_json_cache(f"stock_v2_p3_{code}", payload)
    return payload


def load_cached_v2_debate(code: str):
    """讀取近 4 小時內已產生的 Gemini 多空辯論快取（無快取回傳 None）"""
    code = str(code).strip().upper()
    return _load_json_cache(f"debate_v2_{code}", ttl=14400)


def generate_v2_debate(payload: dict, force_refresh: bool = False) -> dict:
    """
    單次呼叫 Gemini 產出「多方分析師 vs 空方風控官 vs 操盤總監」三視角結構化辯論報告。
    只打 1 次 API、附 4 小時快取，兼顧速度、成本與深度。
    """
    meta = payload.get("meta", {})
    code = meta.get("code", "")
    name = meta.get("name", code)
    if not code:
        return {"error": "缺少股票代號"}

    if not force_refresh:
        cached = load_cached_v2_debate(code)
        if cached and not cached.get("error"):
            return cached

    try:
        from modules.ai_analysis import _get_api_key
        import google.generativeai as genai

        api_key = _get_api_key()
        if not api_key:
            return {"error": "尚未設定 GEMINI_API_KEY（請於 Streamlit Cloud Secrets 或 .streamlit/secrets.toml 設定）。"}

        genai.configure(api_key=api_key)
        kpi = payload.get("kpi", {})
        ov = payload.get("overview", {})
        kl = payload.get("kline", {})
        cr = payload.get("chip_risk", {})
        fv = payload.get("financials_val", {})
        fund = payload.get("fundamentals", {})

        context_summary = {
            "股票": f"{code} {name}（{meta.get('market', '')} / {'、'.join(meta.get('industries', []))}）",
            "最新日期": kpi.get("latest_date"),
            "價格與量能": {
                "收盤": kpi.get("close"),
                "漲跌": f"{kpi.get('change')} ({kpi.get('change_pct')}%)",
                "成交量張數": kpi.get("volume_lots"),
                "20日VWAP": kl.get("vwap20"),
                "支撐": kl.get("support"),
                "壓力": kl.get("resistance"),
                "ATR防守價": ov.get("atr_stop"),
                "近期型態": [x.get("name") for x in (kl.get("patterns") or [])[:4]],
            },
            "籌碼與風險": {
                "三大法人近5日張": ov.get("inst_5d"),
                "三大法人近20日張": ov.get("inst_20d"),
                "最新融資張": cr.get("latest_margin"),
                "融資使用率%": cr.get("margin_util"),
                "推估融資均價": cr.get("w_avg_cost"),
                "6成推估維持率%": cr.get("est_maint_ratio_60"),
                "近5日平均當沖%": cr.get("avg_dt_ratio_5d"),
                "信用備註與處置": f"{cr.get('latest_note')} / {cr.get('disposal', {}).get('level')}",
                "風險警示": ov.get("risk_flags"),
            },
            "基本面與財報": {
                "最新月營收": fund.get("revenue_summary"),
                "評價位階": fund.get("river", {}).get("summary"),
                "近四季TTM_EPS": fv.get("ttm_eps"),
                "最新三率": f"毛利{fv.get('latest_gm')}% / 營益{fv.get('latest_om')}% / 淨利{fv.get('latest_nm')}%",
                "5年P50合理價": fv.get("fair_pe_price"),
            },
        }

        prompt = f"""你是台股專業研究團隊，請根據以下【真實盤後數據】針對「{code} {name}」進行一次精準、白話、不打高空的多空辯論。
請嚴格只依據提供的數字發言，禁止捏造任何未出現的數據。

【真實數據】：
{json.dumps(context_summary, ensure_ascii=False)}

請嚴格回傳純 JSON 格式（不要加 ```json 標記），結構如下：
{{
  "bull_analyst": {{
    "headline": "多方核心論點（15字內）",
    "points": ["具數據依據的偏多論點1", "偏多論點2", "偏多論點3"]
  }},
  "bear_risk_officer": {{
    "headline": "空方與風控核心警示（15字內）",
    "points": ["具數據依據的風險/賣壓論點1", "風險論點2", "風險論點3"]
  }},
  "director_verdict": {{
    "stance": "偏多佈局 / 區間操作 / 保守觀望 / 嚴控風險（四選一）",
    "summary": "操盤總監 100~150 字白話結論，明確說明多空誰佔上風、現階段該怎麼操作與防守價位紀律。",
    "key_triggers": ["接下來關鍵觀察點1（含具體價位或籌碼條件）", "關鍵觀察點2", "關鍵觀察點3"]
  }}
}}"""

        last_err = None
        resp_text = None
        used_model = None
        for mname in ["gemini-2.5-flash", "gemini-3.8-flash", "gemini-flash-latest"]:
            try:
                model = genai.GenerativeModel(mname)
                res = model.generate_content(prompt)
                if res and getattr(res, "text", None):
                    resp_text = res.text.strip()
                    used_model = mname
                    break
            except Exception as e:
                last_err = str(e)
                continue

        if not resp_text:
            return {"error": f"Gemini 呼叫失敗：{last_err or '無回應'}"}

        cleaned = re.sub(r"^```(?:json)?\s*", "", resp_text)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
        parsed = json.loads(cleaned)
        parsed["generated_at"] = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
        parsed["model"] = used_model
        _save_json_cache(f"debate_v2_{code}", parsed)
        return parsed
    except Exception as e:
        return {"error": f"產生 AI 辯論時發生錯誤：{e}"}


def _compute_pattern_backtest(df_full: pd.DataFrame) -> dict:
    """
    對整段歷史日K計算 11 種 K 線與波段型態出現後 5 日 / 10 日勝率與平均報酬
    """
    sub = df_full.reset_index(drop=True)
    n = len(sub)
    if n < 25:
        return {"sample_bars": n, "date_start": "", "date_end": "", "rows": []}

    c = sub["Close"].astype(float).values
    o = sub["Open"].astype(float).values
    h = sub["High"].astype(float).values
    l = sub["Low"].astype(float).values
    atr = sub["ATR14"].fillna(0).astype(float).values if "ATR14" in sub.columns else np.zeros(n)

    hits = {
        "多頭吞噬": ("bull", []),
        "空頭吞噬": ("bear", []),
        "錘子線": ("bull", []),
        "晨星": ("bull", []),
        "夜星": ("bear", []),
        "向上缺口": ("bull", []),
        "向下缺口": ("bear", []),
        "十字星": ("neutral", []),
        "W底突破": ("bull", []),
        "M頭跌破": ("bear", []),
        "頭肩底突破": ("bull", []),
    }

    for i in range(2, n - 1):
        rng = max(h[i] - l[i], 1e-6)
        body = abs(c[i] - o[i])
        upper_sh = h[i] - max(o[i], c[i])
        lower_sh = min(o[i], c[i]) - l[i]

        # 多頭/空頭吞噬
        if c[i - 1] < o[i - 1] and c[i] > o[i] and o[i] <= c[i - 1] and c[i] >= o[i - 1] and body / rng >= 0.5:
            hits["多頭吞噬"][1].append(i)
        if c[i - 1] > o[i - 1] and c[i] < o[i] and o[i] >= c[i - 1] and c[i] <= o[i - 1] and body / rng >= 0.5:
            hits["空頭吞噬"][1].append(i)

        # 錘子線
        if lower_sh >= max(body, 1e-6) * 2.0 and upper_sh <= rng * 0.2 and body / rng <= 0.35:
            hits["錘子線"][1].append(i)

        # 晨星 / 夜星
        b0 = abs(c[i - 2] - o[i - 2])
        b1 = abs(c[i - 1] - o[i - 1])
        r0 = max(h[i - 2] - l[i - 2], 1e-6)
        r1 = max(h[i - 1] - l[i - 1], 1e-6)
        if c[i - 2] < o[i - 2] and b0 / r0 >= 0.45 and b1 / r1 <= 0.3 and c[i] > o[i] and c[i] > (o[i - 2] + c[i - 2]) / 2:
            hits["晨星"][1].append(i)
        if c[i - 2] > o[i - 2] and b0 / r0 >= 0.45 and b1 / r1 <= 0.3 and c[i] < o[i] and c[i] < (o[i - 2] + c[i - 2]) / 2:
            hits["夜星"][1].append(i)

        # 向上 / 向下跳空缺口
        if l[i] > h[i - 1] * 1.003:
            hits["向上缺口"][1].append(i)
        if h[i] < l[i - 1] * 0.997:
            hits["向下缺口"][1].append(i)

        # 十字星
        if body / rng <= 0.08 and rng >= atr[i] * 0.55:
            hits["十字星"][1].append(i)

    # 波段極值找 W底突破 / M頭跌破 / 頭肩底突破
    win = 4
    lows, highs = [], []
    for i in range(win, n - win):
        if l[i] == np.min(l[i - win:i + win + 1]):
            lows.append((i, l[i]))
        if h[i] == np.max(h[i - win:i + win + 1]):
            highs.append((i, h[i]))

    for k in range(1, len(lows)):
        i1, p1 = lows[k - 1]
        i2, p2 = lows[k]
        if 6 <= (i2 - i1) <= 45 and abs(p2 - p1) / max(p1, 1) <= 0.06:
            neck = float(np.max(h[i1:i2 + 1]))
            for j in range(i2 + 1, min(n, i2 + 25)):
                if c[j] > neck and c[j - 1] <= neck:
                    hits["W底突破"][1].append(j)
                    break

    for k in range(1, len(highs)):
        i1, p1 = highs[k - 1]
        i2, p2 = highs[k]
        if 6 <= (i2 - i1) <= 45 and abs(p2 - p1) / max(p1, 1) <= 0.06:
            neck = float(np.min(l[i1:i2 + 1]))
            for j in range(i2 + 1, min(n, i2 + 25)):
                if c[j] < neck and c[j - 1] >= neck:
                    hits["M頭跌破"][1].append(j)
                    break

    for k in range(2, len(lows)):
        i1, p1 = lows[k - 2]
        i2, p2 = lows[k - 1]
        i3, p3 = lows[k]
        if (i3 - i1) <= 75 and p2 < p1 * 0.97 and p2 < p3 * 0.97 and abs(p1 - p3) / max(p1, 1) <= 0.07:
            neck = float(np.max(h[i1:i3 + 1]))
            for j in range(i3 + 1, min(n, i3 + 25)):
                if c[j] > neck and c[j - 1] <= neck:
                    hits["頭肩底突破"][1].append(j)
                    break

    rows = []
    for name, (bias, idxs) in hits.items():
        r5 = [((c[idx + 5] / c[idx]) - 1.0) * 100.0 for idx in idxs if idx + 5 < n and c[idx] > 0]
        r10 = [((c[idx + 10] / c[idx]) - 1.0) * 100.0 for idx in idxs if idx + 10 < n and c[idx] > 0]

        def _stats(arr):
            if not arr:
                return None, None
            if bias == "bear":
                win_pct = round(sum(1 for x in arr if x < 0) / len(arr) * 100.0, 0)
            else:
                win_pct = round(sum(1 for x in arr if x > 0) / len(arr) * 100.0, 0)
            return int(win_pct), round(float(np.mean(arr)), 1)

        w5, a5 = _stats(r5)
        w10, a10 = _stats(r10)
        rows.append({
            "name": name,
            "bias": bias,
            "count": len(idxs),
            "win_5d": w5,
            "avg_5d": a5,
            "win_10d": w10,
            "avg_10d": a10,
        })

    return {
        "sample_bars": n,
        "date_start": str(sub["date"].iloc[0]),
        "date_end": str(sub["date"].iloc[-1]),
        "rows": rows,
    }


def _fetch_news_sentiment(code: str, name: str, df_260: pd.DataFrame) -> dict:
    """
    抓取 Google News RSS 繁體中文台股新聞並以財經關鍵字詞典計算日別情緒分數與股價對照
    """
    import xml.etree.ElementTree as ET
    from urllib.parse import quote
    from email.utils import parsedate_to_datetime

    BULL_WORDS = [
        "漲停", "創高", "新高", "大增", "爆發", "買超", "突破", "強勢", "擴產", "成長",
        "訂單", "利多", "上修", "攻頂", "轉盈", "翻紅", "受惠", "熱絡", "湧買", "急拉", "看旺",
    ]
    BEAR_WORDS = [
        "跌停", "重挫", "大跌", "違約", "斷頭", "賣超", "衰退", "處置", "虧損", "下修",
        "利空", "破底", "急殺", "翻黑", "警戒", "壓力", "注意股", "崩跌", "慘", "縮水", "遭砍",
    ]

    items = []
    daily_score = {}
    bull_cnt, bear_cnt, neut_cnt = 0, 0, 0

    try:
        q = quote(f"{code} {name} 台股")
        url = f"https://news.google.com/rss/search?q={q}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
        r = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=10)
        if r.status_code == 200 and r.text:
            root = ET.fromstring(r.text)
            for item in root.findall(".//item")[:28]:
                raw_title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                pub_raw = (item.findtext("pubDate") or "").strip()

                source = ""
                title = raw_title
                if " - " in raw_title:
                    parts = raw_title.rsplit(" - ", 1)
                    title = parts[0].strip()
                    source = parts[1].strip()

                dt_str = ""
                time_str = ""
                try:
                    dt_obj = parsedate_to_datetime(pub_raw)
                    dt_tw = dt_obj.astimezone(timezone(timedelta(hours=8)))
                    dt_str = dt_tw.strftime("%Y-%m-%d")
                    time_str = dt_tw.strftime("%Y-%m-%d %H:%M")
                except Exception:
                    dt_str = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
                    time_str = dt_str

                b_hits = sum(1 for w in BULL_WORDS if w in title)
                s_hits = sum(1 for w in BEAR_WORDS if w in title)
                sc = b_hits - s_hits
                if sc > 0:
                    senti = "利多"
                    bull_cnt += 1
                    score_norm = min(sc, 2)
                elif sc < 0:
                    senti = "利空"
                    bear_cnt += 1
                    score_norm = max(sc, -2)
                else:
                    senti = "中性"
                    neut_cnt += 1
                    score_norm = 0

                if dt_str:
                    daily_score[dt_str] = daily_score.get(dt_str, 0) + score_norm

                items.append({
                    "date": dt_str,
                    "time_str": time_str,
                    "title": title,
                    "source": source or "Google 新聞",
                    "link": link,
                    "sentiment": senti,
                    "score": score_norm,
                })
    except Exception:
        pass

    items.sort(key=lambda x: x["time_str"], reverse=True)

    # 對齊近 25 個交易日的收盤價與每日新聞情緒
    tail25 = df_260.tail(25)
    daily_series = []
    for _, row in tail25.iterrows():
        d = str(row["date"])
        daily_series.append({
            "date": d,
            "score": int(daily_score.get(d, 0)),
            "close": round(float(row["Close"]), 2),
        })

    net_score = bull_cnt - bear_cnt
    overall_label = "偏多" if net_score >= 2 else ("偏空" if net_score <= -2 else "中性")
    if items:
        summary = (
            f"近期共彙整 {len(items)} 則相關新聞（利多 {bull_cnt}、利空 {bear_cnt}、中性 {neut_cnt}），"
            f"整體新聞情緒淨分數 {net_score:+d}（{overall_label}）。新聞標題詞彙判讀僅供輔助，點擊卡片可直接閱讀原文。"
        )
    else:
        summary = "暫時無法取得近期新聞 RSS 或查無足夠標題，請稍後再試。"

    return {
        "total": len(items),
        "bull": bull_cnt,
        "bear": bear_cnt,
        "neutral": neut_cnt,
        "net_score": net_score,
        "overall_label": overall_label,
        "summary": summary,
        "daily_series": daily_series,
        "items": items[:24],
    }


def build_compare_payload(primary_payload: dict, cmp_code: str = "") -> dict:
    """
    建立雙股對比（Card 41）輕量對照資料包：
    主股票 vs 第二檔股票的 250 日 K 線、正規化報酬率、六維雷達與核心指標對照
    """
    p_meta = primary_payload.get("meta", {})
    p_code = p_meta.get("code", "2330")

    target_cmp = str(cmp_code or "").strip().upper()
    if not target_cmp or target_cmp == p_code:
        top_sync = primary_payload.get("constellation", {}).get("top_sync", [])
        if top_sync and top_sync[0].get("code") != p_code:
            target_cmp = top_sync[0]["code"]
        else:
            target_cmp = "2330" if p_code != "2330" else "2317"

    b_full = build_v2_payload(target_cmp, force_refresh=False)
    if b_full.get("error"):
        return {"error": b_full["error"], "b_code": target_cmp}

    def _compact(pl):
        m = pl.get("meta", {})
        k = pl.get("kpi", {})
        ov = pl.get("overview", {})
        rv = pl.get("fundamentals", {}).get("river", {}).get("summary", {})
        cr = pl.get("chip_risk", {})
        mom = pl.get("momentum", {})
        daily = pl.get("kline", {}).get("daily", [])[-250:]
        return {
            "code": m.get("code"),
            "name": m.get("name"),
            "market": m.get("market"),
            "close": k.get("close"),
            "change": k.get("change"),
            "change_pct": k.get("change_pct"),
            "volume_lots": k.get("volume_lots"),
            "score": ov.get("overall_score"),
            "grade": ov.get("grade"),
            "lamp": mom.get("lamp", "yellow"),
            "radar_labels": ov.get("radar_5d", {}).get("labels", []),
            "radar_values": ov.get("radar_5d", {}).get("values", []),
            "per": rv.get("per"),
            "pbr": rv.get("pbr"),
            "inst_5d": ov.get("inst_5d"),
            "margin_util": cr.get("margin_util"),
            "avg_dt_5d": cr.get("avg_dt_ratio_5d"),
            "daily": [{"date": r["date"], "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"], "v": r["v"], "ma5": r["ma5"], "ma20": r["ma20"], "ma60": r["ma60"]} for r in daily],
        }

    return {
        "a": _compact(primary_payload),
        "b": _compact(b_full),
    }


def build_market_screener_snapshot(force_refresh: bool = False) -> dict:
    """
    建立全市場條件選股（Card 42）快照：
    結合上市/上櫃當日行情、殖利率/PE/PB、三大法人買賣超，並對前 60 大成交值熱門股批次計算 KD(9) 金叉與技術評分。
    """
    if not force_refresh:
        cached = _load_json_cache("market_screener_v2", ttl=CACHE_TTL_SEC)
        if cached and cached.get("rows"):
            return cached

    stocks_info = _load_tw_stocks_info()
    rows_map = {}

    # 1. 上市每日收盤
    try:
        r_tw = requests.get("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", timeout=10)
        if r_tw.status_code == 200:
            for item in r_tw.json():
                c = str(item.get("Code", "")).strip()
                if len(c) != 4 or not c.isdigit():
                    continue
                close = _safe_float(str(item.get("ClosingPrice", "")).replace(",", ""), 0.0)
                chg = _safe_float(str(item.get("Change", "")).replace(",", ""), 0.0)
                vol_sh = _safe_float(str(item.get("TradeVolume", "")).replace(",", ""), 0.0)
                val_nt = _safe_float(str(item.get("TradeValue", "")).replace(",", ""), 0.0)
                if close <= 0 or val_nt <= 0:
                    continue
                prev = close - chg
                chg_pct = round((chg / prev) * 100.0, 2) if prev > 0 else 0.0
                rows_map[c] = {
                    "code": c,
                    "name": str(item.get("Name", "")).strip() or stocks_info.get(c, {}).get("name", c),
                    "market": "上市",
                    "type": "twse",
                    "close": round(close, 2),
                    "chg_pct": chg_pct,
                    "vol_lots": int(round(vol_sh / 1000.0)),
                    "turnover_b": round(val_nt / 1e8, 2),
                }
    except Exception:
        pass

    # 2. 上櫃每日收盤
    try:
        r_tp = requests.get("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", timeout=10)
        if r_tp.status_code == 200:
            for item in r_tp.json():
                c = str(item.get("SecuritiesCompanyCode", "")).strip()
                if len(c) != 4 or not c.isdigit():
                    continue
                close = _safe_float(str(item.get("Close", "")).replace(",", ""), 0.0)
                chg = _safe_float(str(item.get("Change", "")).replace(",", ""), 0.0)
                vol_sh = _safe_float(str(item.get("TradingShares", "")).replace(",", ""), 0.0)
                val_nt = _safe_float(str(item.get("TransactionAmount", "")).replace(",", ""), 0.0)
                if close <= 0 or val_nt <= 0:
                    continue
                prev = close - chg
                chg_pct = round((chg / prev) * 100.0, 2) if prev > 0 else 0.0
                rows_map[c] = {
                    "code": c,
                    "name": str(item.get("CompanyName", "")).strip() or stocks_info.get(c, {}).get("name", c),
                    "market": "上櫃",
                    "type": "tpex",
                    "close": round(close, 2),
                    "chg_pct": chg_pct,
                    "vol_lots": int(round(vol_sh / 1000.0)),
                    "turnover_b": round(val_nt / 1e8, 2),
                }
    except Exception:
        pass

    total_market = len(rows_map)

    # 3. 補上全市場 PE/PB/殖利率 與 三大法人買賣超
    val_data, inst_data = {}, {}
    try:
        from modules.screener import get_market_daily_valuation_data, get_market_daily_institution_data
        val_data = get_market_daily_valuation_data(force_refresh=False) or {}
        inst_data = get_market_daily_institution_data(force_refresh=False) or {}
    except Exception:
        pass

    sorted_rows = sorted(rows_map.values(), key=lambda x: x["turnover_b"], reverse=True)[:180]
    for r in sorted_rows:
        c = r["code"]
        vd = val_data.get(c, {})
        id_ = inst_data.get(c, {})
        r["pe"] = round(_safe_float(vd.get("pe"), 0.0), 1) if _safe_float(vd.get("pe"), 0.0) > 0 else None
        r["pb"] = round(_safe_float(vd.get("pb"), 0.0), 2) if _safe_float(vd.get("pb"), 0.0) > 0 else None
        r["yield"] = round(_safe_float(vd.get("yield"), 0.0), 2) if _safe_float(vd.get("yield"), 0.0) > 0 else None
        r["inst_net"] = int(round(_safe_float(id_.get("total"), 0.0))) if c in inst_data else None
        r["tech_score"] = None
        r["kd_k"] = None
        r["kd_d"] = None
        r["kd_golden"] = False

    # 4. 針對成交值前 50 大熱門股批次算技術評分與 KD(9) 金叉
    top50 = sorted_rows[:50]
    tickers = [f"{r['code']}.TWO" if r["type"] == "tpex" else f"{r['code']}.TW" for r in top50]
    tk_map = {f"{r['code']}.TWO" if r["type"] == "tpex" else f"{r['code']}.TW": r for r in top50}

    if tickers:
        try:
            dl = yf.download(tickers, period="2mo", progress=False, group_by="ticker", auto_adjust=False, threads=True)
            for ytk, r_obj in tk_map.items():
                try:
                    sub = dl[ytk] if len(tickers) > 1 else dl
                    sub = sub.dropna(subset=["Close", "High", "Low"])
                    if len(sub) < 20:
                        continue
                    cl = sub["Close"].astype(float)
                    hi = sub["High"].astype(float)
                    lo = sub["Low"].astype(float)

                    # 9日 KD
                    low9 = lo.rolling(9).min()
                    high9 = hi.rolling(9).max()
                    rsv = ((cl - low9) / (high9 - low9).replace(0, np.nan)) * 100.0
                    k_ser = rsv.ewm(alpha=1 / 3, adjust=False).mean()
                    d_ser = k_ser.ewm(alpha=1 / 3, adjust=False).mean()
                    k_now = _safe_float(k_ser.iloc[-1], 50.0)
                    d_now = _safe_float(d_ser.iloc[-1], 50.0)
                    golden = False
                    if len(k_ser) >= 4:
                        for idx_j in range(-3, 0):
                            if k_ser.iloc[idx_j] > d_ser.iloc[idx_j] and k_ser.iloc[idx_j - 1] <= d_ser.iloc[idx_j - 1]:
                                golden = True
                                break

                    ma5 = float(cl.tail(5).mean())
                    ma20 = float(cl.tail(20).mean())
                    cur_c = float(cl.iloc[-1])
                    sc = 50.0
                    sc += 15 if cur_c > ma5 else -10
                    sc += 15 if cur_c > ma20 else -15
                    sc += 10 if ma5 > ma20 else -8
                    sc += 10 if k_now > d_now else -8
                    sc += 8 if golden else 0
                    if r_obj.get("inst_net") and r_obj["inst_net"] > 0:
                        sc += 7

                    r_obj["kd_k"] = int(round(k_now))
                    r_obj["kd_d"] = int(round(d_now))
                    r_obj["kd_golden"] = golden
                    r_obj["tech_score"] = int(round(_clamp(sc, 10, 99)))
                except Exception:
                    continue
        except Exception:
            pass

    out = {
        "updated_at": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),
        "total_market": total_market,
        "rows": sorted_rows,
    }
    _save_json_cache("market_screener_v2", out)
    return out

