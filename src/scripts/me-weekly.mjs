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

export function decision(item) {
  const {id,target,actual,changed}=item;
  if(target==null||actual==null) return '待核对';
  const gap=target-actual;
  if(id==='cash') return '不操作';
  if(id==='btc'&&actual>8) return '减至'+target+'%';
  if(Math.abs(gap)<=5) return '不操作';
  if(id==='cn-stock'&&!changed&&target===0) return '不操作';
  if(id==='us-bond') return '复核持仓';
  if(id==='gold'&&gap>0) return '按季买入';
  if(id==='us-stock'&&gap>0) return '核价后买入';
  if(target===0) return '清仓';
  return gap>0?'补仓':'减仓';
}

export function weekly(data, markets, indicators, portfolio, now) {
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
  const latest=indicators.series.pb3005y?.latest;
  const cnRead=cn==null?'周五无完整行情，暂停判断':
    '周五 PB '+(latest?.date===friday?latest.pb.toFixed(4)+' · ':'')+'五年分位 '+pct(pb.get(friday));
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
  const usRead=ok?ecy[0].slice(5)+' ECY '+pct(ecy[1])+' · 纳指'+(above?'站上':'低于')+ ' 10 月线':'月末行情待核对';
  const bands=portfolio.signals.find(s=>s.id==='btc').chart.bands;
  const move=(d,n)=>{const t=new Date(month(d)+'-01');t.setUTCMonth(t.getUTCMonth()+n);return month(t.toISOString())};
  const window=bands.halvings.map(d=>[move(d,-bands.before),move(d,bands.after)]).find(([,b])=>b>month(issue));
  const btc=!window?null:month(issue)>=window[0]?5:0;
  const bond=cn==null?null:cn===45?15:30;
  const cash=[cn,us,btc,bond].every(Number.isFinite)?100-cn-us-btc-bond-15:null;
  const cn10=points('cn10y').at(-1), us10=points('us10y').at(-1);
  const yieldText=p=>p?p[0].slice(5)+' · 10 年期 '+pct(p[1]):'收益率待更新';
  const rows=[
    ['cn-stock',cn,cnRead,cnNote],
    ['cn-bond',bond,yieldText(cn10),'中短债或政金债 · 仅在中股超配时借出 15 个百分点'],
    ['us-stock',us,usRead,!ok?'暂缓判断':us===null?'先确认是否恶性滞胀':us?'买入前核对 QQQon 偏离 ≤1%':'空仓资金转货基'],
    ['gold',15,'长期配置 · 不择时','分四季建仓，每季投入总资产的 3.75%'],
    ['btc',btc,window?(btc?'减半窗口内':'窗口外')+' · '+window[0]+' 至 '+move(window[1],-1):'减半日期待核对',btc===null?'暂缓判断':btc?'复核空仓期涨幅':'空仓资金转现金或货基'],
    ['us-bond',0,yieldText(us10),!us10||us10[1]>=5.15||issue>='2027-01-28'?'复评利率与加息进程':'暂缓建仓 · 5.15% 起复评'],
    ['cash',cash,'空仓资金及货基','货基承接 · 基金内部现金不可支取']
  ];
  const a=combine(data), annual=month(issue).endsWith('-12');
  const items=rows.map(([id,target,signal,note])=>{
    const g=a.classes.find(c=>c.id===id), actual=a.total?(g?.act||0):null;
    const gap=actual==null||target==null?null:target-actual;
    const breach=gap!=null&&(Math.abs(gap)>5||(id==='btc'&&actual>8));
    const item={id,name:labels[id],target,signal,note,actual,changed:id==='cn-stock'&&cn!==previous,breach,pension:!!g?.pension};
    return {...item,action:decision(item)};
  });
  return {schema:4,issue,friday,generated:now,asOf:data.asOf,annual,items};
}
