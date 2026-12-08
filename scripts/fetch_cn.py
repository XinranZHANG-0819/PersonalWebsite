"""抓取 A 股与国内债的补充数据，写入 src/data/indicators.json（Yahoo 里没有这些）。

- pb3005y：沪深300 市净率的 5 年滚动分位（1260 个交易日，AkShare / 乐咕乐股）
- cn10y：中国国债 10 年期收益率（AkShare / 东方财富）
- cbond：中债新综合指数（财富指数，AkShare / 中央结算公司）
- excapeDaily：超额 CAPE 收益率，TIPS 版 ECY = 1/CAPE − 10 年 TIPS 收益率（FRED DFII10）

每个序列单独抓取，失败时保留它上一次的数据，不影响其他序列。
"""
import json, sys, pathlib
import pandas as pd

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "src/data/indicators.json"
KEEP = pd.Timedelta(days=10 * 366 + 10)
DAILY_KEEP = pd.Timedelta(days=3 * 366)

try:
    store = json.loads(out.read_text(encoding="utf-8"))
    store.setdefault("series", {})
except Exception:
    store = {"updatedAt": None, "series": {}}

import akshare as ak


def to_points(s: pd.Series, nd: int):
    """保留近 10 年；日度数据里，近 3 年留日线，更早的按周取最后一个点。月度数据原样保留。"""
    s = s[s.index >= s.index[-1] - KEEP]
    gap = s.index.to_series().diff().dt.days.median()
    if gap is not None and gap < 15:
        cut = s.index[-1] - DAILY_KEEP
        old, new = s[s.index < cut], s[s.index >= cut]
        if len(old):
            wk = old.index.to_series().dt.to_period("W")
            old = old[~wk.duplicated(keep="last")]   # 每周只留最后一个交易日，日期保持真实
        s = pd.concat([old, new])
    return [[d.strftime("%Y-%m-%d"), round(float(v), nd)] for d, v in s.items()]


def _parse_pb(df: pd.DataFrame) -> pd.Series:
    date_col = "日期" if "日期" in df.columns else df.columns[0]
    pb_col = next(c for c in df.columns if "市净率" in str(c) and not any(
        k in str(c) for k in ("等权", "中位", "分位", "平均")
    ))
    s = pd.Series(pd.to_numeric(df[pb_col], errors="coerce").values,
                  index=pd.to_datetime(df[date_col])).sort_index().dropna()
    return s[~s.index.duplicated(keep="last") & (s > 0)]


def _pb_percentile(pb, closes):
    if pb.index.to_series().diff().dt.days.median() > 4:
        # 月度估值源只在其观察日才生效。以对应收盘价反推隐含净资产，
        # 之后逐日用已知的最新净资产计算 PB，不回填未来观察值。
        net_assets = closes.reindex(pb.index, method="ffill").div(pb).dropna()
        pb = closes.div(net_assets.reindex(closes.index, method="ffill")).dropna()
    window = 1260
    if len(pb) < window:
        raise RuntimeError(f"PB history too short: {len(pb)} < {window}")
    return pb.rolling(window).apply(lambda w: (w <= w[-1]).mean() * 100, raw=True).dropna()


def pb300():
    pb = _parse_pb(ak.stock_index_pb_lg(symbol="沪深300"))
    # 新浪日线提供完整交易日，不能用仓库里已经按周压缩过的旧历史。
    df = ak.index_zh_daily_sina(symbol="sh000300")
    closes = pd.Series(pd.to_numeric(df["close"], errors="coerce").values,
                       index=pd.to_datetime(df["date"])).sort_index().dropna()
    closes = closes[~closes.index.duplicated(keep="last")]
    pb = pb[pb.index <= closes.index[-1]]
    rank = _pb_percentile(pb, closes)
    rank = rank[rank.index >= rank.index[-1] - KEEP]
    return [[d.strftime("%Y-%m-%d"), round(float(v), 6)] for d, v in rank.items()]


def cn10y():
    """中国国债 10 年期收益率。AkShare 1.20.41+ 把 bond_zh_us_rate 改名为
    bond_zh_us_yield_em，旧接口已失效（2026-11-12 起停更就是这个原因）。"""
    df = ak.bond_zh_us_yield_em()
    print("  columns:", list(df.columns), "rows:", len(df), "range:", df.iloc[0, 0], "→", df.iloc[-1, 0])
    col = next(c for c in df.columns if "10年" in str(c) and "国债" in str(c))
    date_col = "日期" if "日期" in df.columns else df.columns[0]
    s = pd.Series(pd.to_numeric(df[col], errors="coerce").values, index=pd.to_datetime(df[date_col])).sort_index().dropna()
    if len(s) < 100:
        raise RuntimeError(f"too few points: {len(s)}")
    if s.index[-1] < pd.Timestamp.now() - pd.Timedelta(days=10):
        raise RuntimeError(f"stale: last {s.index[-1].date()}")
    return to_points(s, 4)


def cbond():
    # 中债新综合指数（财富指数，含利息再投资，反映债券的总回报）
    df = ak.bond_new_composite_index_cbond(indicator="财富", period="总值")
    s = pd.Series(df.iloc[:, 1].astype(float).values, index=pd.to_datetime(df.iloc[:, 0])).sort_index().dropna()
    if len(s) < 100:
        raise RuntimeError(f"too few points: {len(s)}")
    return to_points(s, 4)


def _http(url: str) -> bytes:
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (personal-website data fetcher)"})
    return urllib.request.urlopen(req, timeout=60).read()


def _multpl_cape() -> pd.Series:
    import io
    html = _http("https://www.multpl.com/shiller-pe/table/by-month").decode("utf-8", "ignore")
    t = pd.read_html(io.StringIO(html))[0]
    t.columns = ["date", "v"]
    dates = pd.to_datetime(t["date"], errors="coerce")
    values = pd.to_numeric(t["v"].astype(str).str.extract(r"([\d.]+)")[0], errors="coerce")
    s = pd.Series(values.values, index=dates).dropna().sort_index()
    return s.loc[(s.index.notna()) & (s.index > "1950-01-01") & (s > 0)]


def _dfii10() -> pd.Series:
    import io
    raw = _http("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFII10")
    df = pd.read_csv(io.StringIO(raw.decode("utf-8", "ignore")))
    s = pd.Series(pd.to_numeric(df.iloc[:, 1], errors="coerce").values,
                  index=pd.to_datetime(df.iloc[:, 0])).sort_index().dropna()
    if len(s) < 60:
        raise RuntimeError(f"DFII10 too few points: {len(s)}")
    return s


def _shiller_earnings() -> pd.Series:
    """Shiller 的月均指数和 CAPE 给出历史隐含盈利。月末后才用于日度估计。"""
    import io
    raw = _http("https://raw.githubusercontent.com/datasets/s-and-p-500/main/data/data.csv")
    df = pd.read_csv(io.BytesIO(raw), usecols=["Date", "SP500", "PE10"])
    months = pd.to_datetime(df["Date"], errors="coerce")
    earnings = pd.to_numeric(df["SP500"], errors="coerce").div(pd.to_numeric(df["PE10"], errors="coerce"))
    s = pd.Series(earnings.values, index=months + pd.offsets.MonthBegin(1)).dropna().sort_index()
    return s[s.index.notna() & (s > 0)]


def excape():
    """日度 ECY：用标普500日收盘价折算最近可用的 Multpl CAPE，再减当日 DFII10。"""
    # 已公开的 Multpl 观测起点；网络失败时沿用最近一次成功保存的锚点。
    cached = store["series"].get("capeAnchor", {}).get("points", [["2026-11-20", 36.44]])
    cape = pd.Series(dict(cached), dtype=float)
    cape.index = pd.to_datetime(cape.index)
    try:
        fresh = _multpl_cape()
        cape = pd.concat([cape, fresh]).sort_index()
        cape = cape[~cape.index.duplicated(keep="last")]
    except Exception as e:
        print(f"Multpl unavailable, use saved CAPE anchor: {e}", file=sys.stderr)
    tips = _dfii10()
    markets = json.loads((root / "src/data/markets.json").read_text(encoding="utf-8"))
    prices = pd.Series(dict(markets["series"]["spx"]["points"]), dtype=float)
    prices.index = pd.to_datetime(prices.index)
    prices = prices.sort_index()
    # 排除当日可能仍在交易的美国行情，也不把旧利率标成当日利率。
    today = pd.Timestamp.now(tz="America/New_York").tz_localize(None).normalize()
    prices = prices[prices.index < today]
    dates = prices.index.intersection(tips.index)
    anchor = prices.reindex(cape.index, method="ffill").div(cape).dropna()
    try:
        historical = _shiller_earnings()
        anchor = pd.concat([historical[historical.index < anchor.index[0]], anchor])
    except (IndexError, OSError, ValueError) as e:
        print(f"Shiller history unavailable, use saved daily history: {e}", file=sys.stderr)
    anchors = anchor.reindex(dates, method="ffill")
    ex = (100 * anchors / prices.reindex(dates) - tips.reindex(dates)).dropna()
    if ex.empty or ex.index[-1] < today - pd.Timedelta(days=15):
        raise RuntimeError("too few or stale ECY observations")
    if cape.index[-1] < today - pd.Timedelta(days=62):
        raise RuntimeError("CAPE anchor is stale")
    store["series"]["capeAnchor"] = {"points": [[d.strftime("%Y-%m-%d"), float(v)]
        for d, v in cape.tail(125).items()]}
    ex = ex[ex.index >= today - KEEP]
    prior = [p for p in store["series"].get("excapeDaily", {}).get("points", [])
             if today - KEEP <= pd.Timestamp(p[0]) < ex.index[0]]
    return prior + [[d.strftime("%Y-%m-%d"), round(float(v), 4)] for d, v in ex.items()]


def patch_markets():
    """沪深300、创业板指、上证指数：Yahoo 偶尔只返回很少的点，用新浪的日线覆盖，保证 A 股指数是完整的。
    AkShare 1.20.44+ 把 stock_zh_index_daily 改名为 index_zh_daily_sina，旧接口已失效
    （2026-11-13 起停更就是这个原因）。新数据与旧序列按日期合并，历史不丢失。"""
    mpath = root / "src/data/markets.json"
    m = json.loads(mpath.read_text(encoding="utf-8"))
    changed = 0
    for sid, sym in (("sh000300", "sh000300"), ("sz399006", "sz399006"), ("sh000001", "sh000001")):
        try:
            df = ak.index_zh_daily_sina(symbol=sym)
            ser = pd.Series(df["close"].astype(float).values, index=pd.to_datetime(df["date"])).sort_index().dropna()
            if ser.index[-1] < pd.Timestamp.now() - pd.Timedelta(days=10):
                raise RuntimeError(f"stale: last {ser.index[-1].date()}")
            old = {d: float(v) for d, v in m["series"][sid]["points"]}
            merged = {**old, **{d.strftime("%Y-%m-%d"): float(v) for d, v in ser.items()}}
            mser = pd.Series(merged)
            mser.index = pd.to_datetime(mser.index)
            mser = mser.sort_index()
            pts = to_points(mser, 4)
            if len(pts) < 200:
                raise RuntimeError(f"too few points: {len(pts)}")
            m["series"][sid] = {"points": pts}
            changed += 1
            print(f"ok   {sid} via sina ({len(pts)} points, last {pts[-1]})")
        except Exception as e:
            print(f"FAIL {sid} via sina: {e}", file=sys.stderr)
    if changed:
        mpath.write_text(json.dumps(m, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def _series_last(points):
    """取序列最后一个 [date, value]，没有则返回 None。"""
    if not points:
        return None
    d, v = points[-1]
    return d, float(v)


def _mom24(points):
    """24 个月动量：最后一个点对比 730 天前最近一个点的涨幅（%），
    与页面 momentum() 口径一致（730 天回溯，取回溯日当天或之前最近一个点）。"""
    if not points or len(points) < 2:
        return None
    last_d, last_v = points[-1][0], float(points[-1][1])
    t = pd.Timestamp(last_d) - pd.Timedelta(days=730)
    base = None
    for d, v in points:
        if pd.Timestamp(d) <= t:
            base = float(v)
        else:
            break
    if base is None or base == 0:
        return None
    return (last_v / base - 1) * 100


def refresh_portfolio():
    """按最新序列刷新 portfolio.json 的读数/仪表/状态，机器人每次运行都跑。
    读数来源：PB 分位取 indicators.json 的 pb3005y，超额 CAPE（TIPS 版）取
    excapeDaily，黄金 24 个月动量由 markets.json 的 gold 序列算出。只有三项
    都刷新成功时才推进 readingsAsOf，避免新日期配旧读数。"""
    ppath = root / "src/data/portfolio.json"
    p = json.loads(ppath.read_text(encoding="utf-8"))
    ind = json.loads((root / "src/data/indicators.json").read_text(encoding="utf-8"))["series"]
    mk = json.loads((root / "src/data/markets.json").read_text(encoding="utf-8"))["series"]
    sig = {s["id"]: s for s in p["signals"]}
    pb = _series_last(ind.get("pb3005y", {}).get("points", []))
    ec = _series_last(ind.get("excapeDaily", {}).get("points", []))
    for point, signal, precision in ((pb, sig["cn-stock"], 1), (ec, sig["us-stock"], 2)):
        if point is not None:
            date, value = point
            signal["readingAsOf"] = date
            if signal["id"] == "us-stock":
                anchor = ind.get("capeAnchor", {}).get("points", [])
                if anchor:
                    signal["anchorAsOf"] = anchor[-1][0]
            signal["reading"] = f"{value:.{precision}f}%"
            gauge = signal["gauge"]
            gauge["value"] = max(gauge["min"], min(gauge["max"], value))
    gold = mk.get("gold", {}).get("points", [])
    mom = _mom24(gold)
    if mom is not None:
        sig["gold"]["reading"] = f"{mom:+.1f}%"
        sig["gold"]["readingAsOf"] = gold[-1][0]
    ppath.write_text(json.dumps(p, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    try:
        patch_markets()
    except Exception as e:
        print(f"FAIL patch_markets: {e}", file=sys.stderr)

    for key, fn in (("pb3005y", pb300), ("cn10y", cn10y), ("cbond", cbond), ("excapeDaily", excape)):
        try:
            pts = fn()
            store["series"][key] = {"points": pts}
            print(f"ok   {key} ({len(pts)} points, last {pts[-1]})")
        except Exception as e:
            print(f"FAIL {key}: {e}", file=sys.stderr)

    store["series"] = {k: v for k, v in store["series"].items() if k in ("pb3005y", "cn10y", "cbond", "excapeDaily", "capeAnchor")}
    if store["series"]:
        store["updatedAt"] = pd.Timestamp.now(tz="UTC").isoformat()
    out.write_text(json.dumps(store, ensure_ascii=False) + "\n", encoding="utf-8")

    try:
        from fetch_account_benchmarks import refresh as refresh_account_benchmarks
        refresh_account_benchmarks()
    except Exception as e:
        print(f"FAIL refresh_account_benchmarks: {e}", file=sys.stderr)

    try:
        refresh_portfolio()
    except Exception as e:
        print(f"FAIL refresh_portfolio: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
