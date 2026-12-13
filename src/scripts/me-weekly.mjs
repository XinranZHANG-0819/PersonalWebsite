import {combine,labels} from './me-allocation.mjs';

export function nextCnWeight(weight, rank) {
  if (rank > 70) return 0;
  if (rank <= 10) return 45;
  if (weight === 45) return rank >= 35 ? 30 : 45;
  if (rank < 20) return 30;
  if (weight === 0 && rank <= 30) return 15;
  return weight;
}

const shift=(date,n)=>new Date(Date.parse(date)+86400000*n).toISOString().slice(0,10);
const month=d=>d.slice(0,7);
const pct=x=>x.toFixed(2)+'%';

// 北京时间星期六 08:00 对应 UTC 星期六零点。
export function issueDate(now) {
  return shift(now.slice(0,10),-(new Date(now).getUTCDay()+1)%7);
}

// Daily observations are independent of weekly PB and month-end ECY decisions.
export function tracking(markets, indicators) {
  const rows=k=>(markets.series[k]||indicators.series[k])?.points?.filter(([,v])=>Number.isFinite(v))||[];
  const last=k=>rows(k).at(-1)?.[1];
  const pb=indicators.series.pb3005y?.latest;
  const closes=[...new Map(rows('ndx').map(([d,p])=>[month(d),p])).values()].slice(-10);
  const line=closes.length===10?closes.reduce((a,b)=>a+b,0)/10:null;
  const yieldText=k=>Number.isFinite(last(k))?'10 年期 '+pct(last(k)):'收益率待更新';
  const ecy=last('excapeDaily');
  return {
    'cn-stock':Number.isFinite(pb?.pb)&&Number.isFinite(last('pb3005y'))?'沪深300 · PB '+pb.pb.toFixed(4)+' · 五年分位 '+pct(last('pb3005y')):'PB 待更新',
    'us-stock':(Number.isFinite(ecy)?'ECY '+pct(ecy):'ECY 待更新')+' · '+(line==null?'纳指月线待更新':'纳指'+(closes.at(-1)>=line?'站上':'低于')+' 10 月线'),
    'cn-bond':yieldText('cn10y'),'us-bond':'美国国债 '+yieldText('us10y')
  };
}

// A fund's underlying assets cannot be sold individually. Avoid inferring
// an unlock date if confirmation dates or individual units are incomplete.
export function exposure(group,total,asOf) {
  let restricted=0, direct=0;
  for(const h of group?.holdings||[]) {
    const term=h.account==='pension'?({'017386':5,'017317':5,'017381':3,'017248':3}[h.code]||Number(h.name?.match(/([35])年/)?.[1])):0;
    if(term) {
      const lots=h.buys||[];
      const known=lots.length&&lots.every(([d,,u])=>Number.isFinite(Date.parse(d))&&u>0)&&Math.abs(lots.reduce((s,l)=>s+l[2],0)-h.units)<.01;
      const pending=known?lots.reduce((s,[d,,u])=>{
        const date=new Date(d);date.setUTCFullYear(date.getUTCFullYear()+term);
        return s+(date.toISOString().slice(0,10)>=asOf?u:0);
      },0)/h.units:1;
      restricted+=h.amount*Math.min(1,pending);
      continue;
    }
    if(h.ratio===1&&!h.liquid) direct+=h.amount;
  }
  return {restricted:total?100*restricted/total:0,direct:total?100*direct/total:0};
}

// One quarterly budget for direct 518850 purchases. FOF gold counts only
// toward total exposure. Use a round lot and the latest portfolio valuation.
export function goldPlan(data,trades,total,group,issue) {
  const quarter=d=>d.slice(0,4)+'Q'+Math.ceil(Number(d.slice(5,7))/3);
  const fund=data.holdings.find(h=>h.account==='invest'&&(String(h.code)==='518850'||/518850/.test(h.name)));
  const lots=(fund?.buys||[]).filter(([d])=>d<=data.asOf&&quarter(d)===quarter(issue));
  const filled=trades.filter(t=>t.side==='买入'&&t.date<=data.asOf&&quarter(t.date)===quarter(issue)&&
    (String(t.code)==='518850'||/518850|黄金9999|华夏黄金/.test(t.name)));
  const paid=Math.max(lots.reduce((s,l)=>s+Number(l[1]),0),
    filled.reduce((s,t)=>s+Number(String(t.amount).replace(/[,，¥￥元\s]/g,'')),0));
  const remaining=Math.min(total*.0375-paid,total*.15-(group?.amt||0),data.accounts.invest?.cash||0);
  if(remaining<=0) return {amount:0};
  const units=fund?.units??Number(fund?.name?.match(/([\d,]+)\s*股/)?.[1].replaceAll(',',''));
  const lotPrice=100*fund?.amount/units;
  if(!(lotPrice>0&&Number.isFinite(lotPrice)&&Number.isFinite(remaining))) return {amount:null};
  return {amount:Math.round(Math.floor(remaining/lotPrice)*lotPrice*100)/100};
}

export function decision(item) {
  const {id,target,actual,changed}=item;
  if(target==null||actual==null) return '待核对';
  const gap=target-actual;
  if(id==='cash') return '不操作';
  if(Math.abs(gap)<=5) return '不操作';
  if(id==='cn-stock'&&!changed&&target===0) return '不操作';
  if(id==='us-bond') return '不操作';
  if(gap<0&&item.direct!=null&&item.direct<actual-0.001) return item.direct>0?'仅减可售部分':'不操作';
  if(id==='gold'&&gap>0) return item.amount==null?'待核价':item.amount>0?'买入':'不操作';
  if(id==='us-stock'&&gap>0) return '买入';
  if(target===0) return '清仓';
  return gap>0?'补仓':'减仓';
}

export function marketPlan(markets, indicators, portfolio, now) {
  const issue=issueDate(now), friday=shift(issue,-1);
  const points=k=>(markets.series[k]||indicators.series[k])?.points?.filter(([d,v])=>d<=friday&&Number.isFinite(v))||[];
  const pb=new Map(points('pb3005y'));
  let cn=0, previous=0;
  for (const [d] of points('sh000300')) {
    if (d<='2026-11-30'||new Date(d).getUTCDay()!==5) continue;
    previous=cn;
    if (!pb.has(d)) { cn=null; break; }
    cn=nextCnWeight(cn,pb.get(d));
  }
  if (!pb.has(friday)||points('sh000300').at(-1)?.[0]!==friday||
      indicators.series.pb3005y?.source!=='jiucaishuo-daily') cn=null;
  const cnNote=cn==null?'保留原计划，待核对':(cn!==previous?'T+2 执行':'维持目标')+
    (cn?' · 红利低波、国证价值、双创50、财通成长各 '+cn/4+'%':' · ≤30% 再建半仓');

  // 只使用已结束月份，月内走势不覆盖月末决定。
  const end=shift(month(issue)+'-01',-1);
  const months=[...new Map(points('ndx').filter(([d])=>d<=end).map(p=>[month(p[0]),p])).values()].slice(-10);
  const close=months.at(-1), ecy=points('excapeDaily').filter(([d])=>d<=end).at(-1);
  const contiguous=months.every(([d],i)=>!i||month(shift(month(d)+'-01',-1))===month(months[i-1][0]));
  const ok=months.length===10&&contiguous&&close[0]>=shift(end,-4)&&ecy?.[0]===close[0];
  const above=ok&&close[1]>=months.reduce((s,p)=>s+p[1],0)/10;
  const us=!ok?null:ecy[1]<0?0:ecy[1]>=3.5?null:above?20:0;
  const bands=portfolio.signals.find(s=>s.id==='btc').chart.bands;
  const move=(d,n)=>{const t=new Date(month(d)+'-01');t.setUTCMonth(t.getUTCMonth()+n);return month(t.toISOString())};
  const window=bands.halvings.map(d=>[move(d,-bands.before),move(d,bands.after)]).find(([,b])=>b>month(issue));
  const btc=!window?null:month(issue)>=window[0]?5:0;
  const bond=cn==null?null:cn===45?15:30;
  const cash=[cn,us,btc,bond].every(Number.isFinite)?100-cn-us-btc-bond-15:null;
  const live=tracking(markets,indicators);
  const rows=[
    ['cn-stock',cn,live["cn-stock"],cnNote],
    ['cn-bond',bond,live["cn-bond"],'易方达中债新综合指数（LOF）A 161119 · 仅在中股超配时借出 15 个百分点'],
    ['us-stock',us,live["us-stock"],!ok?'暂缓判断':us===null?'先确认是否恶性滞胀':us?'按月末信号建仓':'空仓资金转货基'],
    ['gold',15,'长期配置 · 不择时','分四季建仓，每季投入总资产的 3.75%'],
    ['btc',btc,window?'窗口期 '+window[0]+' 至 '+move(window[1],-1):'减半日期待核对',btc===null?'暂缓判断':btc?'复核空仓期涨幅':'空仓资金转现金或货基'],
    ['us-bond',0,live['us-bond'],'暂无，等待美联储降息且美元进入升值周期'],
    ['cash',cash,'无','无']
  ];
  return {issue,friday,rows,cn,previous};
}

export function weekly(data, markets, indicators, portfolio, now) {
  const {issue,friday,rows,cn,previous}=marketPlan(markets,indicators,portfolio,now);
  const a=combine(data), annual=month(issue).endsWith('-12');
  const items=rows.map(([id,target,signal,note])=>{
    const g=a.classes.find(c=>c.id===id), actual=a.total?(g?.act||0):null;
    const gap=actual==null||target==null?null:target-actual;
    const breach=gap!=null&&(Math.abs(gap)>5);
    const item={...exposure(g,a.total,data.asOf),id,name:labels[id],target,signal,note,actual,changed:id==='cn-stock'&&cn!==previous,breach,pension:!!g?.pension};
    if(id==='gold') Object.assign(item,goldPlan(data,a.trades,a.total,g,issue));
    return {...item,action:decision(item)};
  });
  return {schema:5,issue,friday,generated:now,asOf:data.asOf,annual,items};
}
