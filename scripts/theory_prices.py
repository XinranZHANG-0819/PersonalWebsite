"""Daily closes for the V4.1 four-asset simulation (50/50 HS300+SC50). No personal holdings are read."""
import json,math,sys
from datetime import datetime,timedelta,timezone
from pathlib import Path
import akshare as ak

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
Path(sys.argv[1]).write_text(json.dumps(quotes,allow_nan=False))
