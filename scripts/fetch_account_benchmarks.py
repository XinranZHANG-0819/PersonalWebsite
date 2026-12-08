"""Refresh public daily series used in the private account's monthly return estimate."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen
import json
import math
import re

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'src/data/account-benchmarks.json'
BEIJING = timezone(timedelta(hours=8))
MARKET = {'hsi': '^HSI', 'hkdcny': 'HKDCNY=X', 'stock:QQQ': 'QQQ', **{f'stock:{s}': s for s in ["300308.SZ","1888.HK","0148.HK","300408.SZ","688313.SS","301377.SZ"]}}
FUNDS = ["000198","001819","001821","001856","002969","004388","004417","006177","006758","007408","010068","012324","013108","018610","022374","159518","159781","159792","159920","159972","159985","161119","163406","163415","501300","512000","512690","513090","513120","513860","515170","518850","518880","562310"]


def fetch(url):
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0 (personal account benchmark updater)'})
    with urlopen(req, timeout=12) as r:
        return r.read().decode('utf-8')


def china_day(ms):
    return datetime.fromtimestamp(ms / 1000, BEIJING).date().isoformat()


def stock(symbol):
    data = json.loads(fetch(f'https://query2.finance.yahoo.com/v8/finance/chart/{quote(symbol, safe="")}?range=3mo&interval=1d'))
    series = data['chart']['result'][0]
    indices = series['indicators']
    adjusted = (indices.get('adjclose') or [{}])[0].get('adjclose')
    closes = adjusted if adjusted is not None and not symbol.startswith('^') else indices['quote'][0]['close']
    return [[datetime.fromtimestamp(ts, BEIJING).date().isoformat(), round(v, 6)]
            for ts, v in zip(series['timestamp'], closes) if v is not None and v > 0]


def series_array(text, name):
    match = re.search(r'var ' + name + r'\s*=\s*(\[.*?\]);', text, re.S)
    return json.loads(match[1]) if match else []


def fund(code):
    text = fetch(f'https://fund.eastmoney.com/pingzhongdata/{code}.js')
    units = series_array(text, 'Data_millionCopiesIncome')
    if units:
        changes = [(ts, v / 10000) for ts, v in units]
    else:
        changes = [(row['x'], row['equityReturn'] / 100)
                   for row in series_array(text, 'Data_netWorthTrend') if isinstance(row.get('equityReturn'), (int, float))]
    result = []
    value = 1.0
    for ts, daily in changes[-110:]:
        if not math.isfinite(daily) or daily <= -1:
            raise ValueError('invalid daily return')
        value *= 1 + daily
        result.append([china_day(ts), round(value, 9)])
    return result


def refresh():
    previous = json.loads(OUT.read_text(encoding='utf-8')) if OUT.exists() else {}
    jobs = [(key, stock, symbol) for key, symbol in MARKET.items()]
    jobs.extend((f'fund:{code}', fund, code) for code in FUNDS)

    def update(job):
        key, fn, identifier = job
        try:
            points = fn(identifier)
            if len(points) < 30 or any(a[0] >= b[0] for a, b in zip(points, points[1:])):
                raise ValueError('missing or unordered prices')
            if previous.get(key) and points[-1][0] < previous[key][-1][0]:
                raise ValueError('source older than last refresh')
            return key, points
        except Exception as err:
            print(f'FAIL benchmark {key}: {err}')
            return key, previous.get(key)

    with ThreadPoolExecutor(max_workers=8) as workers:
        series = {key: points for key, points in workers.map(update, jobs) if points}
    cutoff = (datetime.now(BEIJING).date() - timedelta(days=66)).isoformat()
    series = {key: [point for point in points if point[0] >= cutoff] for key, points in series.items()}
    temporary = OUT.with_suffix('.tmp')
    temporary.write_text(json.dumps(series, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temporary.replace(OUT)
    print(f'ok   account benchmarks ({len(series)}/{len(jobs)} series)')


if __name__ == '__main__':
    refresh()
