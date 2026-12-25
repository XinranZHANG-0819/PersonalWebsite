"""Public CSI All Share constituents and Tencent closing quotes. No portfolio data."""
import json, math, time
from datetime import datetime, date, timezone, timedelta
from pathlib import Path

ARCHIVE = Path(__file__).with_name('csi-pb-closes.json')
BJ = timezone(timedelta(hours=8))

def quotes(codes):
    import requests
    with requests.Session() as session:
        for i in range(0,len(codes),250):
            batch=codes[i:i+250]
            r=session.get('https://qt.gtimg.cn/q='+','.join(batch),timeout=20)
            r.raise_for_status()
            for line in r.content.decode('gbk',errors='replace').split(';'):
                if '="' not in line:continue
                k,s=line.strip().split('="',1)
                row=s.strip('"').split('~')
                if len(row)>46 and k[2:] in batch and row[2]==k[4:]:
                    yield k[2:],row
            time.sleep(1)

def aggregate(codes,rows,day,asof):
    if len(codes)!=len(set(codes)) or set(rows)!=set(codes)|{'sh000985'}:
        raise ValueError('incomplete or duplicate membership')
    if not 0<=(date.fromisoformat(day)-date.fromisoformat(asof)).days<=10:
        raise ValueError('constituent date out of range')
    if any(r[30][:8]!=day.replace('-','') for r in rows.values()):
        raise ValueError('mixed dates in snapshot')
    close=float(rows['sh000985'][3])
    if not 100<close<100000:raise ValueError('invalid index close')
    # Tencent columns 45 and 46 are total market value (CNY 100m) and PB.
    # Keep negative equity. Aggregate before dividing, never average individual ratios.
    pairs=[(float(rows[c][45]),float(rows[c][46])) for c in codes]
    if any(not math.isfinite(m) or not math.isfinite(p) or m<=0 or p==0 for m,p in pairs):
        raise ValueError('invalid market cap or PB')
    cap=math.fsum(m for m,p in pairs)
    equity=math.fsum(m/p for m,p in pairs)
    ratio=cap/equity
    if not .1<ratio<20:raise ValueError('invalid aggregate')
    return dict(close=close,membersAsOf=asof,count=len(codes),negative=sum(p<0 for m,p in pairs),
                cap=round(cap,4),equity=round(equity,6),pb=round(ratio,3))

def read():
    return json.loads(ARCHIVE.read_text()) if ARCHIVE.exists() else {}

def collect(expected=None):
    import akshare as ak
    now=datetime.now(BJ)
    latest=now.date()-timedelta(days=int(now.hour<16))
    book=read()
    if (expected or latest.isoformat()) in book:return book
    idx=dict(quotes(['sh000985']))['sh000985']
    day=datetime.strptime(idx[30][:8],'%Y%m%d').date()
    if day>latest or (expected and day.isoformat()!=expected):raise ValueError('quote is not the requested close')
    d=day.isoformat()
    if d in book:return book
    f=ak.index_stock_cons_csindex(symbol='000985')
    if set(f['指数代码'].astype(str).str.zfill(6))!={'000985'} or f['日期'].nunique()!=1:
        raise ValueError('unexpected constituent file')
    codes=[('sh' if c[0]=='6' else 'sz' if c[0] in '03' else 'bj')+c for c in f['成分券代码'].astype(str).str.zfill(6)]
    if not 4500<len(codes)<9000:raise ValueError('unexpected universe')
    rows=dict(quotes(codes+['sh000985']))
    missing=sorted(set(codes)-rows.keys())
    if 0<len(missing)<=250:rows.update(quotes(missing))
    row=aggregate(codes,rows,d,str(f['日期'].iloc[0])[:10])
    if row['close']!=float(idx[3]):raise ValueError('quote changed')
    if book and abs(row['pb']/book[max(book)]['pb']-1)>.15:raise ValueError('unexpected PB change')
    print('000985 computed',d,row)
    book[d]=row
    ARCHIVE.write_text(json.dumps(book,sort_keys=True,indent=2)+'\n')
    return book

if __name__=='__main__':
    print('000985 latest snapshot:',max(collect()))
