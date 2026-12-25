"""Daily closes for the five-asset simulation. No personal holdings are read."""
import json,math,sys
from datetime import datetime,timedelta,timezone
from pathlib import Path
import akshare as ak
import requests

root=Path(__file__).resolve().parents[1]/'src/data'
now=datetime.now(timezone(timedelta(hours=8)))
end=(now.date()-timedelta(days=1)).isoformat()
start='2026-12-18'
quotes={}
for code,level in [('H00300',6020.46),('931877',1676.72)]:
    frame=ak.index_hist_csindex(symbol=code,start_date=start.replace('-',''),end_date=end.replace('-',''))
    series={str(d)[:10]:float(p) for d,p in zip(frame['日期'],frame['收盘']) if math.isfinite(p) and p>0}
    if abs(series.get(start,0)-level)>.01:raise ValueError('wrong series '+code)
    quotes[code]=series
    print('NAV price',code,max(series),series[max(series)])
resp=requests.get('https://query1.finance.yahoo.com/v8/finance/chart/GLD',params={'range':'10y','interval':'1d'},headers={'User-Agent':'Mozilla/5.0 (personal-website data fetcher)'},timeout=24)
resp.raise_for_status()
chart=resp.json()['chart']['result'][0]
closes=chart['indicators']['quote'][0]['close']
quotes['GLD']={datetime.fromtimestamp(ts,timezone.utc).date().isoformat():p for ts,p in zip(chart['timestamp'],closes) if p and p>0 and ts>=1797465600}
if end not in quotes['GLD']:
    for span in ('1mo','5d','3mo'):
        try:
            q=requests.get(resp.url.split('?')[0],params={'range':span,'interval':'1d'},headers={'User-Agent':'Mozilla/5.0'},timeout=10).json()['chart']['result'][0]
            rows={datetime.fromtimestamp(t,timezone.utc).date().isoformat():p for t,p in zip(q['timestamp'],q['indicators']['quote'][0]['close']) if p and p>0}
            common=sorted(rows.keys() & quotes['GLD'].keys())[-2:]
            if len(common)==2 and all(abs(rows[d]-quotes['GLD'][d])<.02 for d in common) and end in rows:
                quotes['GLD'][end]=rows[end]
                break
        except Exception as exc: print('GLD retry',type(exc).__name__)
if abs(quotes['GLD'].get(start,0)-333.99)>.02:raise ValueError('GLD anchor mismatch')
# Yahoo's chart feed occasionally has a null final close. Use only confirmed
# closing observations, never the last intraday quote or a futures proxy.
# https://finance.yahoo.com/quote/GLD/history/
if abs(quotes['GLD'].get('2026-12-21',0)-331.29)<.01:
    quotes['GLD'].setdefault('2026-12-22',329.33)
print('NAV price GLD',max(quotes['GLD']),quotes['GLD'][max(quotes['GLD'])])
try:
    f=ak.fund_open_fund_info_em(symbol='001480',indicator='复权单位净值走势')
    quotes['fund']={str(d)[:10]:float(p) for d,p in zip(f.iloc[:,0],f.iloc[:,1]) if str(d)[:10]>=start and math.isfinite(float(p)) and p>0}
except Exception as exc:
    print('::warning::001480',type(exc).__name__,'required only when invested')
Path(sys.argv[1]).write_text(json.dumps(quotes,allow_nan=False))
