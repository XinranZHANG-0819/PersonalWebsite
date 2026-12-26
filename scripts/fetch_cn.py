"""抓取 A 股与国内债的补充数据，写入 src/data/indicators.json（Yahoo 里没有这些）。

- pb3005y：沪深300 市净率的 5 年滚动分位（1260 个交易日，韭圈儿）
- cn10y：中国国债 10 年期收益率（AkShare / 东方财富）
- cbond：中债新综合指数（财富指数，AkShare / 中央结算公司）
- excapeDaily：超额 CAPE 收益率，TIPS 版 ECY = 1/CAPE − 10 年 TIPS 收益率（FRED DFII10）

每个序列单独抓取，失败时保留它上一次的数据，不影响其他序列。
"""
from datetime import date, datetime, timedelta, timezone
import json, math, sys, pathlib
import urllib.request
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
    s = s[s.index >= s.index[-1] - KEEP]
    return [[d.strftime("%Y-%m-%d"), round(float(v), nd)] for d, v in s.items()]


PB_DAILY_URL = "https://ai2.jiucaishuo.com/api/index-valuation/history?code=000300.SH&metric=pb&years2=10"
PB_DAILY_SOURCE = "jiucaishuo-daily"
PB_ARCHIVE = root / "src/data/csi300-pb-daily-archive.jsonl"
BEIJING = timezone(timedelta(hours=8))
PB_SESSIONS = 1260


def _daily_pb_observations(payload):
    if payload["code"] != "000300.SH" or payload["metric"] != "pb":
        raise ValueError("unexpected index or metric in PB response")
    observed = {}
    for row in payload["series"]:
        day = date.fromisoformat(row["date"]).isoformat()
        value = float(row["value"])
        if day in observed or not math.isfinite(value) or value <= 0:
            raise ValueError(f"invalid PB observation on {day}")
        observed[day] = value
    if not observed or observed[max(observed)] != float(payload["latest"]):
        raise ValueError("latest PB disagrees with the daily history")
    return observed


def _pb_percentile(observed, trading_days):
    """Rank each reported PB in a complete 1,260-session window, without filling gaps."""
    if not observed or trading_days is None:
        raise ValueError("PB observations or trading calendar unavailable")
    first_day, last_day = min(observed), max(observed)
    sessions = trading_days[(trading_days >= first_day) & (trading_days <= last_day)]
    series = pd.Series(observed, dtype=float).reindex(sessions)
    if len(series) < PB_SESSIONS or series.index[-1] != last_day or series.iloc[-PB_SESSIONS:].isna().any():
        raise ValueError("latest PB window does not cover 1,260 consecutive trading sessions")
    ranks = series.rolling(PB_SESSIONS).apply(
        lambda window: (window <= window[-1]).mean() * 100, raw=True
    ).dropna()
    points = [[day, round(float(pct), 6)] for day, pct in ranks.items()]
    return {"points": points, "latest": {"date": last_day, "pb": observed[last_day], "pct5y": points[-1][1]}}


def _read_pb_archive():
    observed = {}
    if PB_ARCHIVE.exists():
        with PB_ARCHIVE.open(encoding="utf-8") as archive:
            for line in archive:
                observed.update(json.loads(line)["observations"])
    return observed


def pb300(trading_days):
    now = datetime.now(BEIJING)
    request = urllib.request.Request(PB_DAILY_URL, headers={
        "Referer": "https://www.jiucaishuo.com/",
        "User-Agent": "Mozilla/5.0",
    })
    with urllib.request.urlopen(request, timeout=15) as response:
        fresh = _daily_pb_observations(json.load(response))
    previous = _read_pb_archive()
    cutoff = now.date() - timedelta(days=1)
    if max(fresh) > cutoff.isoformat() or (previous and max(fresh) < max(previous)):
        raise ValueError("PB observation date is future, unconfirmed, or older than the archive")
    observed = previous | fresh
    result = _pb_percentile(observed, trading_days)
    # Append each fetch and any new or revised observations, retaining every prior record.
    changes = [[day, value] for day, value in sorted(fresh.items()) if previous.get(day) != value]
    snapshot = {"fetch_date": now.date().isoformat(), "fetched_at": now.isoformat(),
                "obs_date": result["latest"]["date"], "pb": result["latest"]["pb"],
                "observations": changes}
    with PB_ARCHIVE.open("a", encoding="utf-8") as archive:
        archive.write(json.dumps(snapshot, separators=(",", ":")) + "\n")
    last = [[day, observed[day], pct] for day, pct in result["points"][-5:]]
    print("ok   daily PB (date, PB, 5y percentile):", last)
    return {**result, "source": PB_DAILY_SOURCE, "cached": False, "fetchedAt": snapshot["fetched_at"]}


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
    store.pop("cnStockMa20", None)
    trading_days = None
    now=datetime.now(BEIJING)
    cutoff=(now.date()-timedelta(days=1)).isoformat()
    for sid, sym in (("sh000300", "sh000300"), ("sz399006", "sz399006"), ("sh000001", "sh000001"), ("sh000985", "sh000985")):
        try:
            if sid == "sh000985":
                archive=m["series"].get(sid,{}).get("points",[])
                kept=[[d,v] for d,v in archive if d<=cutoff]
                if len(kept)!=len(archive):
                    m["series"][sid]["points"]=kept
                    changed+=1
                known=dict(kept)
                # Use the independently archived index quote if it covers every missing session.
                import csi_pb
                book=csi_pb.read()
                needed=[d for d,v in m['series']['sh000300']['points'] if max(known)<d<=cutoff]
                if needed and all(d in book and book[d]['close']>0 and book[d]['count']>4500 for d in needed):
                    if all(abs(known[d]-book[d]['close'])<=.02 for d in known.keys() & book.keys()):
                        kept.extend([[d,book[d]['close']] for d in needed])
                        m['series'][sid]['points']=kept
                        print('000985 archived close',kept[-1])
                        changed+=1
                        continue
                if known and max(known)==cutoff:
                    print("000985 confirmed through",max(known),known[max(known)])
                    continue
                for source in ("csindex","eastmoney"):
                    try:
                        if source=="csindex":
                            start=(now.date()-timedelta(days=60)).strftime("%Y%m%d")
                            df=ak.index_hist_csindex(symbol="000985",start_date=start,end_date=cutoff.replace("-",""))
                            df=df.rename(columns={"日期":"date","收盘":"close","收盘点位":"close"})
                        else:
                            df=ak.index_zh_daily_em(symbol=sym)
                        dates=pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
                        index=dict(zip(dates,df["close"].astype(float)))
                        index={d:v for d,v in index.items() if d<=cutoff}
                        common=sorted(known.keys() & index.keys())[-10:]
                        if len(common)>=5:
                            if any(abs(index[d]-known[d])>.02 for d in common):
                                raise ValueError("index level mismatch")
                        elif len(index)<2300 or abs(index.get("2026-12-18",0)-4965.43)>.02 or max(index)<"2026-12-22":
                            raise ValueError("incomplete or wrong index")
                        if max(index)<max((d for d,v in m["series"].get(sid,{}).get("points",[]) if d<=cutoff),default=""):
                            raise ValueError("regressed")
                        print("verified 000985",source,max(index),index[max(index)])
                        break
                    except Exception as exc:
                        print("::warning::000985",source,type(exc).__name__)
                else:raise ValueError("could not verify 000985")
            else:
                df = ak.index_zh_daily_sina(symbol=sym)
            ser = pd.Series(df["close"].astype(float).values, index=pd.to_datetime(df["date"])).sort_index().dropna()
            ser = ser[~ser.index.duplicated(keep="last")]
            if sid == "sh000300":
                trading_days = ser.index.strftime("%Y-%m-%d")
            if ser.index[-1] < pd.Timestamp.now() - pd.Timedelta(days=10):
                raise RuntimeError(f"stale: last {ser.index[-1].date()}")
            old = {d: float(v) for d, v in m["series"].get(sid,{}).get("points",[])}
            merged = {**old, **{d.strftime("%Y-%m-%d"): float(v) for d, v in ser.items()}}
            mser = pd.Series({d:v for d,v in merged.items() if d<=cutoff})
            mser.index = pd.to_datetime(mser.index)
            mser = mser.sort_index()
            pts = to_points(mser, 4)
            if len(pts) < 200:
                raise RuntimeError(f"too few points: {len(pts)}")
            m["series"][sid] = {"points": pts}
            changed += 1
            print(f"ok   {sid} via AKShare ({len(pts)} points, last {pts[-1]})")
        except Exception as e:
            print(f"FAIL {sid} via sina: {e}", file=sys.stderr)
    if changed:
        mpath.write_text(json.dumps(m, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return trading_days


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
    if pb is None:
        cn = sig["cn-stock"]
        cn.pop("readingAsOf", None)
        cn["reading"] = "暂缺数据"
        cn["gauge"]["value"] = 0
    for point, signal, precision in ((pb, sig["cn-stock"], 2), (ec, sig["us-stock"], 2)):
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
    trading_days = None
    try:
        trading_days = patch_markets()
    except Exception as e:
        print(f"FAIL patch_markets: {e}", file=sys.stderr)


    previous = store["series"].get("pb3005y", {})
    if previous.get("source") != PB_DAILY_SOURCE:
        store["series"].pop("pb3005y", None)
    try:
        store["series"]["pb3005y"] = pb300(trading_days)
    except Exception as e:
        if previous.get("source") == PB_DAILY_SOURCE:
            previous["cached"] = True
        print(f"FAIL daily PB: {e}", file=sys.stderr)

    for key, fn in (("cn10y", cn10y), ("cbond", cbond), ("excapeDaily", excape)):
        try:
            pts = fn()
            store["series"][key] = {"points": pts}
            print(f"ok   {key} ({len(pts)} points, last {pts[-1]})")
        except Exception as e:
            print(f"FAIL {key}: {e}", file=sys.stderr)

    store["series"] = {k: v for k, v in store["series"].items() if k in ("pb3005y", "cn10y", "cbond", "excapeDaily", "capeAnchor")}
    close_day=(datetime.now(BEIJING).date()-timedelta(days=1)).isoformat()
    for item in store["series"].values():
        item["points"]=[p for p in item["points"] if p[0]<=close_day]
    if store["series"]:
        store["updatedAt"] = pd.Timestamp.now(tz="UTC").isoformat()
    out.write_text(json.dumps(store, ensure_ascii=False) + "\n", encoding="utf-8")

    try:
        refresh_portfolio()
    except Exception as e:
        print(f"FAIL refresh_portfolio: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
