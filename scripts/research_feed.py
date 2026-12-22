"""Update each series independently. Never treat weighted PB as median PB."""
import csv, io, json, math, os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1] / 'src/data'
N = 1458

def read_json(req):
    with urlopen(req, timeout=20) as f:
        return json.load(f)

def lx(code, start, end, key):
    body = dict(token=os.environ['LIXINGER_TOKEN'], stockCodes=[code],
                startDate=start, endDate=end, metricsList=[key])
    obj = read_json(Request('https://open.lixinger.com/api/cn/index/fundamental',
                            data=json.dumps(body).encode(), headers={'Content-Type':'application/json'}))
    return {row['date'][:10]:float(row[key]) for row in obj['data']
            if row['stockCode']==code and row.get(key) is not None}

def public_pb(code):
    symbol=code+('.SH' if code=='000985' else '.SZ')
    obj=read_json(Request('https://ai2.jiucaishuo.com/api/index-valuation/history?code='+symbol+'&metric=pb&years2=10',
                          headers={'Referer':'https://www.jiucaishuo.com/','User-Agent':'Mozilla/5.0'}))
    if obj['code']!=symbol or obj['metric']!='pb':
        raise ValueError('wrong metric')
    return {x['date']:float(x['value']) for x in obj['series']}

def extend(window, fresh, calendar, through):
    old=dict(window)
    last=window[-1][0]
    overlap=sorted(set(old)&set(fresh))[-20:]
    if len(overlap)<20 or overlap[-1]!=last or any(abs(old[d]-fresh[d])>.00051 for d in overlap):
        raise ValueError('weighted PB source mismatch')
    sessions=sorted(d for d in calendar if last<d<=min(through,max(fresh)))
    if not sessions or any(d not in fresh for d in sessions):
        raise ValueError('missing trading day')
    tail=window.copy()
    ranks=[]
    for d in sessions:
        v=fresh[d]
        if not math.isfinite(v) or v<=0 or abs(v/tail[-1][1]-1)>.25: raise ValueError('PB jump')
        tail=tail[1:]+[[d,v]]
        ranks.append([d,round(100*sum(x<=v for _,x in tail)/N,2)])
    return tail,ranks

def update(calendar):
    if calendar is None: return
    days=set(calendar)
    today=datetime.now(timezone(timedelta(hours=8))).date()
    path=ROOT/'strategy-ranks.json'
    seed=ROOT/'pb-window.json'
    data=json.loads(path.read_text())
    windows=json.loads(seed.read_text())
    for k,code in [('wide','000985'),('growthDay','399006')]:
        for source in (['lx','public'] if os.getenv('LIXINGER_TOKEN') else ['public']):
            try:
                window=windows[k]
                assert len(window)==N and window[-1][0]==data[k][-1][0]
                fresh=lx(code,window[-30][0],today.isoformat(),'pb.mcw') if source=='lx' else public_pb(code)
                windows[k],extra=extend(window,fresh,days,today.isoformat())
                data[k].extend(extra)
                print(k,source,extra[-1])
                break
            except Exception as exc:
                print('::warning::',k,source,type(exc).__name__,'retained through',data[k][-1][0])
    # A separate daily median history must span the full six-year lookback.
    if os.getenv('LIXINGER_TOKEN'):
        try:
            med={}
            for year in range(today.year-10,today.year+1):
                med.update(lx('399006',f'{year}-01-01',min(today.isoformat(),f'{year}-12-31'),'pb.median'))
            seq=sorted(d for d in days if min(med)<=d<=min(max(med),today.isoformat()))
            vals=[med[d] for d in seq]
            if len(seq)<N+30 or not all(math.isfinite(v) and v>0 for v in vals): raise ValueError()
            if seq[-1]>data.get('medianDaily', [['',0]])[-1][0]:
                data['medianDaily']=[[seq[j],round(sum(v<=vals[j] for v in vals[j-N+1:j+1])*100/N,2)] for j in range(N-1,len(seq))]
        except Exception as exc: print('::warning::median unavailable',type(exc).__name__)
    link=os.getenv('HAOMAI_CSV_URL','')
    if link.startswith('https://'):
        try:
            with urlopen(link,timeout=20) as f:
                rows=csv.DictReader(io.StringIO(f.read(2000000).decode('utf-8-sig')))
                temp={date.fromisoformat(r['date']).isoformat():float(r['temperature']) for r in rows}
            last=data['temp'][-1]
            if temp.get(last[0])!=last[1]: raise ValueError()
            extra=[[d,temp[d]] for d in sorted(days) if last[0]<d<=min(today.isoformat(),max(temp))]
            if all(-50<=v<=100 for d,v in extra):data['temp'].extend(extra)
        except Exception as exc: print('::warning::temperature unavailable',type(exc).__name__)
    else: print('No temperature feed; last observation',data['temp'][-1][0])
    for file,obj in ((seed,windows),(path,data)):
        file.write_text(json.dumps(obj,separators=(',',':'),allow_nan=False))
