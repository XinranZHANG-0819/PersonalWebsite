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

def public_table(code):
    from lxml import html
    url,title={
        '399006':('sz/399006/399006/fundamental/valuation/pb?metrics-type=median','历史市净率(中位数)'),
        '000985':('sh/000985/985/fundamental/valuation/pb','历史市净率(总市值加权)')
    }[code]
    req=Request('https://www.lixinger.com/equity/index/detail/'+url,
                headers={'User-Agent':'Mozilla/5.0 (personal investment tracker)','Accept-Language':'zh-CN'})
    with urlopen(req,timeout=20) as f:
        doc=html.fromstring(f.read().decode('utf-8'))
    text=''.join(doc.text_content().split()).replace('（','(').replace('）',')')
    if title not in text or code not in text:raise ValueError('unconfirmed metric')
    values={}
    closes=dict(json.loads((ROOT/'markets.json').read_text())['series']['sh000985']['points']) if code=='000985' else {}
    for tr in doc.xpath('//table//tr'):
        cells=[''.join(e.text_content().split()) for e in tr.xpath('./td|./th')]
        if len(cells)<4:continue
        try:
            day=date.fromisoformat(cells[0]).isoformat()
            val=float(cells[2])
        except ValueError:continue
        if 0<val<100 and '%' in cells[3]:
            if day in closes and abs(float(cells[1].replace(',',''))-closes[day])>.02:
                raise ValueError('000985 close mismatch '+day)
            values[day]=val
    if len(values)<3:raise ValueError('empty PB table')
    print(code,'Lixinger public rows',len(values),max(values),values[max(values)])
    return values

def extend(window, fresh, calendar, through):
    old=dict(window)
    last=window[-1][0]
    overlap=sorted(set(old)&set(fresh))[-20:]
    revisions=[d for d in overlap if abs(old[d]-fresh[d])>.00051]
    if len(overlap)<5 or overlap[-1]!=last or len(revisions)>1 or any(not math.isfinite(fresh[d]) or abs(old[d]-fresh[d])>.00101 for d in overlap):
        raise ValueError('weighted PB source mismatch')
    if revisions:print('000985 retained original rounding',revisions)
    sessions=sorted(d for d in calendar if last<d<=min(through,max(fresh)))
    if not sessions:return window,[]
    if any(d not in fresh for d in sessions):
        raise ValueError('missing trading day')
    tail=window.copy()
    ranks=[]
    for d in sessions:
        v=fresh[d]
        if not math.isfinite(v) or v<=0 or abs(v/tail[-1][1]-1)>.25: raise ValueError('PB jump')
        tail=tail[1:]+[[d,v]]
        ranks.append([d,round(100*sum(x<=v for _,x in tail)/N,2)])
    return tail,ranks

def legu_index():
    """Use the installed AKShare index loader with a private copy of the symbol map.
    The upstream selector omits 399006. Never mutate the installed library."""
    import akshare as ak
    from types import FunctionType
    loader=ak.stock_index_pb_lg
    code=loader.__code__
    constants=code.co_consts
    if '399006.SZ' in constants:
        return loader(symbol='创业板指')
    if constants.count('399673.SZ')!=1 or not any(isinstance(x,tuple) and '创业板50' in x for x in constants):
        raise ValueError('AKShare index map changed')
    def remap(x):
        if isinstance(x,tuple):
            return tuple('创业板指' if label=='创业板50' else label for label in x)
        return '399006.SZ' if x=='399673.SZ' else x
    isolated=FunctionType(code.replace(co_consts=tuple(map(remap,constants))),loader.__globals__)
    return isolated(symbol='创业板指')

def save_legu(data,rows,prices,cutoff):
    samples=dict(data['medianSamples'])
    values={str(d)[:10]:(float(index),float(pb)) for d,index,pb in rows}
    overlap=sorted(values.keys()&samples.keys())[-24:]
    if len(overlap)<20 or any(abs(values[d][1]-samples[d])>.0051 for d in overlap):
        raise ValueError('strategy PB mismatch')
    sessions=sorted(d for d in prices if d<=cutoff)
    valid={d:v for d,(close,v) in values.items() if d in prices and d<=cutoff}
    if not valid or any(not (0<v<100 and abs(values[d][0]-prices[d])<.05) for d,v in valid.items() if d>=overlap[-3]):
        raise ValueError('399006 close mismatch')
    latest=max(valid)
    last=sessions[-1]
    if latest<last: raise ValueError('old legu observation')
    # Freeze the original 12/18 preview. Store one point per actual close separately.
    daily=dict(data.get('leguCloses',[]))
    daily.setdefault('2026-12-18',samples['2026-12-18'])
    for d,v in valid.items():
        if d<'2026-12-18':continue
        if d in daily and abs(daily[d]-v)>.0051:raise ValueError('prior close revised')
        daily[d]=v
    ends={a for a,b in zip(sessions,sessions[1:]) if a[:7]!=b[:7] and int(a[-2:])>=21}
    # On the first morning of a month no session from that month exists yet.
    month=datetime.now(timezone(timedelta(hours=8))).date().isoformat()[:7]
    if last[:7]<month and int(last[-2:])>=21:
        ends.add(last)
    completed={d:v for d,v in daily.items() if d in ends}
    data['leguCloses']=[list(x) for x in sorted(daily.items())]
    data['leguMonthEnds']=[list(x) for x in sorted(completed.items())]
    print('LEGUPB 399006.SZ',latest,valid[latest],'matched',len(overlap),'month ends',len(completed))


def computed_tail(window,days,expected,closes,book):
    tail=list(window)
    ranks=[]
    for d in sorted(day for day in days if window[-1][0]<day<=expected):
        row=book[d]
        if not 4500<row['count']<9000 or abs(row['close']-closes[d])>.02:
            raise ValueError('CSI universe or close mismatch '+d)
        v=row['pb']
        if not math.isfinite(v) or not 0<v<20 or abs(row['cap']/row['equity']-v)>.000501:
            raise ValueError('invalid aggregate '+d)
        if abs(v/tail[-1][1]-1)>.15:raise ValueError('PB jump '+d)
        tail=tail[1:]+[[d,v]]
        ranks.append([d,round(100*sum(x<=v for _,x in tail)/N,2)])
    return tail,ranks

def update_wide(windows,data,days,archive,closes):
    import csi_pb
    window=windows['wide']
    if len(window)!=N or window[-1][0]!=data['wide'][-1][0]:raise ValueError('invalid starting window')
    expected=max(days)
    if window[-1][0]==expected:
        print('000985 already verified',window[-1])
        return
    if expected not in closes:print('::warning::missing 000985 market close',expected)
    book=csi_pb.read()
    pending=sorted(d for d in days if window[-1][0]<d<=expected)
    # Prefer verified constituent snapshots. A single missed session must not
    # discard later snapshots or silently shorten the six-year window.
    if expected not in book and expected not in archive:
        try:book=csi_pb.collect(expected)
        except Exception as exc:print('::warning::000985 live snapshot unavailable',type(exc).__name__)
    computed={}
    fallback=dict(archive)
    tried_history=False
    tail=window
    extra=[]
    for d in pending:
        if d not in closes:break
        if d in book:
            try:
                tail,rank=computed_tail(tail,{d},d,closes,book)
                extra.extend(rank)
                computed[d]=tail[-1][1]
                continue
            except (ValueError,KeyError,TypeError,ZeroDivisionError):
                print('::warning::000985 invalid snapshot',d)
        if d not in fallback and not tried_history:
            tried_history=True
            # Only consult the historical table for an actual hole. Check
            # against the original series before combining different sources.
            for source in (['api','html'] if os.getenv('LIXINGER_TOKEN') else ['html']):
                try:
                    fresh=lx('000985',window[-30][0],expected,'pb.mcw') if source=='api' else public_table('000985')
                    if d not in fresh:continue
                    extend(window,fresh,days,d)
                    fallback.update(fresh)
                    break
                except Exception as exc:print('::warning::000985 history',source,type(exc).__name__)
        if d not in fallback:break
        v=fallback[d]
        if not math.isfinite(v) or v<=0 or abs(v/tail[-1][1]-1)>.15:break
        tail=tail[1:]+[[d,v]]
        extra.append([d,round(100*sum(x<=v for _,x in tail)/N,2)])
    if extra:
        windows['wide']=tail
        data['wide'].extend(extra)
        if computed:data.setdefault('wideComputed',{}).update(computed)
        print('000985 PB verified',tail[-1],extra[-1],len(computed),'computed of',len(extra))

def update(calendar):
    if calendar is None: return
    days=set(calendar)
    today=datetime.now(timezone(timedelta(hours=8))).date()
    path=ROOT/'strategy-ranks.json'
    seed=ROOT/'pb-window.json'
    data=json.loads(path.read_text())
    windows=json.loads(seed.read_text())
    # Public close observations are also accepted as auditable inputs when the host rate-limits Actions.
    archive=json.loads(Path(__file__).with_name('close-input.json').read_text())
    def cached(key):
        return {d:v for d,v in archive[key] if d in days and d<=today.isoformat() and math.isfinite(v)}
    def latest(code,key):
        batch=cached(key)
        if not batch or max(batch)<max(days):
            try:
                fresh=public_table(code)
                if any(abs(fresh[d]-batch[d])>.0011 for d in set(batch)&set(fresh)):
                    raise ValueError('published series changed')
                batch.update(fresh)
            except Exception as exc:print('::warning::',code,type(exc).__name__,'keeping verified closes')
        return batch
    try:
        fresh=latest('399006','median')
        if not fresh or not all(0<v<100 for v in fresh.values()):raise ValueError('median missing')
        existing=dict(data.get('medianPb',[]))
        if any(abs(existing[d]-fresh[d])>.0011 for d in set(existing)&set(fresh)):
            raise ValueError('median series changed')
        existing.update({d:v for d,v in fresh.items() if d in days and d<=today.isoformat()})
        data['medianPb']=[list(x) for x in sorted(existing.items())]
    except Exception as e:print('::warning::399006',type(e).__name__,str(e)[:80])
    closes=dict(json.loads((ROOT/'markets.json').read_text())['series']['sh000985']['points'])
    update_wide(windows,data,days,cached('wide'),closes)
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
                data['medianPb']=[[d,med[d]] for d in seq]
                data['medianDaily']=[[seq[j],round(sum(v<=vals[j] for v in vals[j-N+1:j+1])*100/N,2)] for j in range(N-1,len(seq))]
        except Exception as exc: print('::warning::median unavailable',type(exc).__name__)
    try:
        prices=dict(json.loads((ROOT/'markets.json').read_text())['series']['sz399006']['points'])
        now=datetime.now(timezone(timedelta(hours=8)))
        cutoff=(now.date()-timedelta(days=1)).isoformat()
        frame=legu_index()
        save_legu(data,frame[['日期','指数','市净率中位数']].itertuples(index=False,name=None),prices,cutoff)
    except Exception as e:
        print('::warning::LEGUPB 399006',type(e).__name__,str(e)[:75] if type(e) in (ValueError,KeyError) else '')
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
    confirmed=cached('temp')
    for d,v in sorted(confirmed.items()):
        if d>data['temp'][-1][0] and -50<=v<=100:data['temp'].append([d,v])
    print('Verified through',data['wide'][-1],data.get('medianPb',[[None]])[-1],data['temp'][-1])
    for file,obj in ((seed,windows),(path,data)):
        file.write_text(json.dumps(obj,separators=(',',':'),allow_nan=False))

if __name__=='__main__':
    m=json.loads((ROOT/'markets.json').read_text())['series']
    cutoff=(datetime.now(timezone(timedelta(hours=8))).date()-timedelta(days=1)).isoformat()
    calendar=[d for d,v in m['sh000300']['points'] if d<=cutoff]
    update(calendar)
    values=json.loads((ROOT/'strategy-ranks.json').read_text())
    today=datetime.now(timezone(timedelta(hours=8)))
    cutoff=(today.date()-timedelta(days=1)).isoformat()
    sessions=[d for d in calendar if d<=cutoff]
    expected=sessions[-1]
    latest={k:(values.get(k) or [['—']])[-1][0] for k in ['wide','leguCloses','temp']}
    lines=['### Daily close check','China session '+expected]
    for k,d in latest.items():
        lines.append('- '+k+' '+d)
        required=sessions[-2] if k=='temp' else expected
        if d=='—' or d<required:print('::warning::'+k+' stale through '+d+' (expected '+required+')')
    for k in ('sh000300','sz399006','spyTR','qqqTR','btc','gold'):
        last=m.get(k,{}).get('points',[['—']])[-1][0]
        lines.append('- '+k+' '+last)
        if last=='—' or (today.date()-date.fromisoformat(last)).days>4:print('::warning::'+k+' stale '+last)
    print(' | '.join(lines))
    if os.getenv('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:print(chr(10).join(lines),file=f)

    if latest['wide']!=expected:
        print('::warning::000985 missing for '+expected+'; preserving verified dates only, retry next run')
