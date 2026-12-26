"""Read public market temperature through the official H5 chart, no saved session."""
import json,math
from datetime import date, datetime, timezone, timedelta
from pathlib import Path

PAGE='https://trade.ehowbuy.com/vue-newpig/tool/thermometerDetail'
SOURCE='https://trade.ehowbuy.com/cgi/fund/hbthermometer/historytemperatureperformance.json'
ROOT=Path(__file__).resolve().parents[1]/'src/data'

def chart():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='chrome',headless=True)
        page=browser.new_page(**p.devices['iPhone 13'])
        def history(response):
            from urllib.parse import urlparse
            u=urlparse(response.url)
            return u.scheme=='https' and u.hostname.endswith('.ehowbuy.com') and u.path==urlparse(SOURCE).path and response.status==200
        with page.expect_response(history,timeout=40000) as initial:
            page.goto(PAGE,wait_until='domcontentloaded',timeout=45000)
        initial.value.finished()
        first=initial.value.json()['body']
        print('HOWBUY current headline',first.get('marketTemperature',{}).get('marketTemperatureDate'))
        with page.expect_response(history,timeout=35000) as result:
            page.get_by_text('全部',exact=True).first.click(timeout=12000)
        body=result.value.json()['body']
        browser.close()
        # A shorter chart may already contain a published session absent in the full chart.
        if first.get('historyTemperaturePerformance') and first.get('marketTemperature'):
            recent=first['historyTemperaturePerformance']
            long=body['historyTemperaturePerformance']
            rd=recent['dateStr'].split('|')
            rt=recent['marketTemperatureStr'].split('|')
            ld=long['dateStr'].split('|')
            lt=long['marketTemperatureStr'].split('|')
            if len(rd)==len(rt) and len(rd)>6 and rd[-1]>ld[-1] and rd[-6:-1]==ld[-5:] and list(map(float,rt[-6:-1]))==list(map(float,lt[-5:])) and rd[-1].endswith(first['marketTemperature']['marketTemperatureDate']):
                long['dateStr']+='|'+rd[-1]
                long['marketTemperatureStr']+='|'+rt[-1]
                body['marketTemperature']=first['marketTemperature']
    print('HOWBUY source date',body['marketTemperature']['marketTemperatureDate'])
    return parse(body)

def parse(body):
    curve=body['historyTemperaturePerformance']
    days=[date.fromisoformat(x).isoformat() for x in curve['dateStr'].split('|')]
    temps=[float(x) for x in curve['marketTemperatureStr'].split('|')]
    if len(days)!=len(temps) or days!=sorted(set(days)) or days[0]!='2014-01-02':
        raise ValueError('unexpected chart dates')
    if not days[-1].endswith(body['marketTemperature']['marketTemperatureDate']):
        raise ValueError('headline and curve dates disagree')
    if any(not math.isfinite(v) or not -50<=v<=100 for v in temps):
        raise ValueError('invalid temperature')
    return dict(zip(days,temps))

def merge(data,fresh,calendar,cutoff):
    old=dict(data['temp'])
    diff=[[d,v,fresh[d]] for d,v in old.items() if d in fresh and fresh[d]!=v]
    print('HOWBUY overlap',len(old.keys()&fresh.keys()),'different',len(diff),diff[-4:])
    if len(old)<3000 or not old.keys()<=fresh.keys() or len(diff)>3 or any(d not in list(old)[-3:] for d,_,_ in diff):
        raise ValueError('history changed, review required')
    if max(fresh)>cutoff or max(fresh)<max(old):
        raise ValueError('unexpected latest date')
    added=sorted(fresh.keys()-old.keys())
    if any(d<=max(old) or d not in calendar for d in added) or any(d not in fresh for d in calendar if max(old)<d<=max(fresh)):
        raise ValueError('calendar mismatch')
    if diff:data.setdefault('howbuyRevisions',[]).extend(diff)
    data['temp']=[[d,fresh[d]] for d in sorted(fresh)]
    print('HOWBUY verified',len(fresh),data['temp'][-1],'Fridays',[x for x in data['temp'] if date.fromisoformat(x[0]).weekday()==4][-3:])

if __name__=='__main__':
    path=ROOT/'strategy-ranks.json'
    data=json.loads(path.read_text())
    calendar=dict(json.loads((ROOT/'markets.json').read_text())['series']['sh000300']['points'])
    now=datetime.now(timezone(timedelta(hours=8)))
    cutoff=(now.date()-timedelta(days=1)).isoformat()
    merge(data,{d:v for d,v in chart().items() if d<=cutoff},calendar,cutoff)
    path.write_text(json.dumps(data,separators=(',',':'),allow_nan=False))
