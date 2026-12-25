"""Build private attribution in memory. Only public fund codes are queried."""
import json, math, re, subprocess
from datetime import datetime, timezone, timedelta
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
BEIJING = timezone(timedelta(hours=8))
FUNDS = ['510300','000198','001821','004417','018610','001819','012324','501300','010068','022374','159972','002969','159518','518880','007360','019630','002400','022512','968124','968117','968114','968155']

def fetch(url):
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0 (personal account benchmark updater)'})
    with urlopen(req, timeout=12) as r:
        return r.read().decode('utf-8')


def china_day(ms):
    return datetime.fromtimestamp(ms / 1000, BEIJING).date().isoformat()



def series_array(text, name):
    match = re.search(r'var ' + name + r'\s*=\s*(\[.*?\]);', text, re.S)
    return json.loads(match[1]) if match else []


def fund(code):
    text = fetch(f'https://fund.eastmoney.com/pingzhongdata/{code}.js')
    units = series_array(text, 'Data_millionCopiesIncome')
    if units:
        changes = [(row[0], float(row[1])/10000) if isinstance(row, list) else
                   (row['x'], float(row['y'])/10000) for row in units]
    elif code in ('000198','001821','004417'):
        return []
    else:
        changes = [(row['x'], row['equityReturn'] / 100)
                   for row in series_array(text, 'Data_netWorthTrend') if isinstance(row.get('equityReturn'), (int, float))]
    result = []
    value = 1.0
    for ts, daily in changes:
        if not math.isfinite(daily) or daily <= -1:
            raise ValueError('invalid daily return')
        value *= 1 + daily
        result.append([china_day(ts), round(value, 9)])
    return result



def attribute(data, audit):
    def read(code):
        try:
            points = [row for row in fund(code) if row[0] <= data['asOf']]
            if len(points)>20 and all(a[0]<b[0] for a,b in zip(points,points[1:])):
                return code,points
        except Exception:
            pass
        return code,[]
    with ThreadPoolExecutor(max_workers=5) as pool:
        audit['prices'] = dict(pool.map(read,FUNDS))
    print('Public attribution series:', sum(bool(p) for p in audit['prices'].values()),
          'cash:', bool(audit['prices']['000198']))
    # Only public NAV series, no personal amounts or transaction dates.
    for code in ('501300','010068','022374'):
        points = audit['prices'][code]
        prev = [v for d,v in points if d < '2026-01-01']
        if prev and points[-1][0].startswith('2026'):
            print('Public YTD', code, points[-1][0], round((points[-1][1]/prev[-1]-1)*100, 2))
    # ETF daily total returns include reinvested distributions. Never splice price-only levels.
    benchmark = [x for x in audit['prices'].pop('510300', []) if x[0]>='2022-12-01']
    old = [row for row in ((data.get('attribution') or {}).get('benchmark') or []) if row[0] <= data['asOf']]
    if old and (not benchmark or old[-1][0]>benchmark[-1][0] or benchmark[0][0]>old[0][0]):
        benchmark = old
    audit['data'] = {k:data[k] for k in ('accounts','holdings','asOf','accountDaily','flows')}
    result = subprocess.run(['node','scripts/attribution.mjs'],cwd=ROOT,check=True,input=json.dumps(audit).encode(),
                            capture_output=True,timeout=60)
    attribution = json.loads(result.stdout)
    attribution['benchmark'] = benchmark
    print('Dividend benchmark:', len(benchmark), benchmark[-1][0] if benchmark else 'missing')
    print('Allocation, return and ledger checks:', attribution['status'])
    verified = any(x.get('years') and x.get('ret') is not None for x in attribution['closed'])
    print('Closed return history verified:', verified)
    for h in data['holdings']:
        if h.get('class')=='btc' and h.get('buys') and min(l[0] for l in h['buys']) > (datetime.fromisoformat(data['asOf'])-timedelta(days=30)).date().isoformat():
            stats=attribution['funds'].get(h['account']+'|btc×usdcny', {})
            print('Short holding return vs cost check:', abs(stats.get('m1',-999)-h['ret'])<.02)
    return attribution
