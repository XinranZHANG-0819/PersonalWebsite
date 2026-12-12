import fs from 'node:fs';
import {weights,keyFor,combine} from '../src/scripts/me-allocation.mjs';

const tracked={
 "017386": {
  "cn-bond": [
   [
    "018610",
    4.4507
   ],
   [
    "001819",
    2.1075
   ],
   [
    "012324",
    2.0122
   ]
  ],
  "gold": [
   [
    "518880",
    0.8616
   ]
  ],
  "cash": [
   [
    "001821",
    0.6484
   ],
   [
    "004417",
    0.5183
   ]
  ]
 },
 "017317": {
  "cn-bond": [
   [
    "501300",
    3.5035
   ],
   [
    "010068",
    3.3838
   ],
   [
    "022374",
    1.6748
   ]
  ]
 },
 "017381": {
  "us-stock": [
   [
    "159518",
    12.007
   ]
  ],
  "cn-bond": [
   [
    "159972",
    9.0092
   ],
   [
    "002969",
    4.2062
   ]
  ]
 }
};
const prev=d=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
const cents=n=>Math.round(n*100)/100;
function daily(series) {
  const result=new Map();
  for(let i=1;i<series.length;i++) {
    const [date,value]=series[i];
    result.set(date,value/series[i-1][1]-1);
  }
  return {result,start:series[0]?.[0],end:series.at(-1)?.[0]};
}
function calculate({data,prices,days,trades,fallback:lotFallback},market,indicators) {
  const date=data.asOf, cutoff=new Date(Date.parse(date)-30*86400000).toISOString().slice(0,10);
  const pricesById=Object.fromEntries(Object.entries(prices).map(([k,p])=>[k,daily(p)]));
  pricesById.bond=daily(indicators.series.cbond.points);
  const usd=market.series.usdcny.points;
  const fx=new Map(usd);
  for (const k of ['spx','gold']) {
    let fxRate;
    const seq=market.series[k].points.flatMap(([d,p])=>{
      fxRate=fx.get(d)??fxRate;
      return fxRate?[[d,p*fxRate]]:[];
    });
    pricesById[k]=daily(seq);
  }
  const fallback={'cn-bond':'bond','us-stock':'spx',gold:'gold',cash:'000198'};
  function proxy(code,id,d,ratio) {
    const read=k=>{
      const s=pricesById[k];
      return s?.start<d&&s.end>=d?s.result.get(d)??0:null;
    };
    let r=0,used=0;
    for (const [k,w] of tracked[code]?.[id]||[]) {
      const v=read(k);
      if(v==null) continue;
      const share=Math.min(w/100/ratio,1-used);
      used+=share;
      r+=share*v;
    }
    return r+(1-used)*(read(fallback[id])??0);
  }
  const products={},groups={},ledgers=new Map(),byClass=new Map();
  const add=(map,key,d,base,gain)=>{
    if(base<=0&&gain===0) return;
    if(!map.has(key)) map.set(key,new Map());
    const rows=map.get(key), pair=rows.get(d)??[0,0];
    pair[0]+=base;pair[1]+=gain;rows.set(d,pair);
  };
  const stats=rows=>{
    const periods={};
    let growth=1, daysHeld=0, previousDay=null;
    for (const [d,[base,gain]] of [...rows].sort(([a],[b])=>a.localeCompare(b))) {
      if(base<=0) continue;
      growth*=1+gain/base;
      if(previousDay===prev(d)) daysHeld++;
      previousDay=d;
      for(const key of d>cutoff?[d.slice(0,4),'m1']:[d.slice(0,4)])
        periods[key]=(periods[key]??1)*(1+gain/base);
    }
    const annual=100*(growth**(365/daysHeld)-1);
    const out={years:{},annual:daysHeld>=365&&Number.isFinite(annual)?cents(annual):null};
    for(const [y,x] of Object.entries(periods)) {
      if(y==='m1') out.m1=cents(100*(x-1));
      else out.years[y]=cents(100*(x-1));
    }
    return out;
  };
  // 清仓产品单列，已实现损益仍留在原账户账本，不能再次加入资产或收益。
  const closed=[];
  function collectClosed(account,book) {
    const source=account==='invest'?'理财':'养老金';
    const open=new Set(data.holdings.filter(h=>h.account===account).map(h=>keyFor(h).split('|')[1]));
    const orders=trades.filter(t=>t.source===source && t.code);
    for(const code of new Set(orders.filter(t=>t.side==='卖出').map(t=>t.code))) {
      if(open.has(code)) continue;
      const events=orders.filter(t=>t.code===code).sort((a,b)=>a.date.localeCompare(b.date));
      const first=events.find(t=>t.side==='买入');
      const sale=events.filter(t=>t.side==='卖出').at(-1);
      if(!first||!sale||first.date>sale.date) continue;
      const dailyFlows=new Map();
      let cost=0, proceeds=0;
      for(const t of events) {
        const purchase=t.side==='买入', redemption=t.side==='卖出';
        if(purchase) cost+=t.amount;
        if(redemption) proceeds+=t.amount;
        const row=dailyFlows.get(t.date)??{buy:0,sell:0,income:0};
        if(purchase) row.buy+=t.amount;
        if(redemption) row.sell+=t.amount;
        if(t.side==='分红/利息'||t.side==='手续费'){
          const net=t.side==='手续费'?-t.amount:t.amount;
          row.income+=net;
          proceeds+=net;
        }
        dailyFlows.set(t.date,row);
      }
      const rows=new Map();
      let last=0,earned=0;
      for(const [d,positions] of book) {
        if(d<first.date||d>sale.date) continue;
        const [value]=positions[code]??[0];
        const {buy,sell,income}=dailyFlows.get(d)??{buy:0,sell:0,income:0};
        const gain=value-last-buy+sell+income;
        const base=last||buy;
        if(base>0) rows.set(d,[base,gain]);
        earned+=gain;
        last=value;
      }
      if(!rows.size || cost<=0 || last>.01 || Math.abs(earned-(proceeds-cost))>.011) continue;
      closed.push({name:first.name,source,from:first.date,to:sale.date,
        gain:cents(proceeds-cost),ret:cents(100*(proceeds-cost)/cost),...stats(rows)});
    }
  }
  let complete=true;
  const missing=new Set();
  const ordered=Object.keys(data.accounts).filter(k=>['invest','pension'].includes(k));
  for (const account of ordered) {
    const cashKey=account+'|cash';
    const cashRows=new Map();
    for(const [d,,cash] of data.accountDaily[account]) {
      add(cashRows,'cash',d,cash,0);
      add(byClass,'cash',d,cash,0);
    }
    products[cashKey]={cash:stats(cashRows.get('cash')||[])};
    if(!days[account]) {complete=false; continue;}
    const book=Object.entries(days[account]).sort(([a],[b])=>a.localeCompare(b));
    collectClosed(account,book);
    for(const h of data.holdings.filter(h=>h.account===account)) {
      const product=keyFor(h), code=product.split('|')[1];
      const slices=weights(h).sort((a,b)=>b[1]-a[1]);
      const gains={}, totals={}, components={};
      let last=0;
      for(const [d,positions] of book) {
        const [v,flow]=positions[code]??[0,0];
        if(!last&&!v&&!flow) continue;
        const gain=v-last-flow, base=last||Math.max(flow,0);
        let remainder=gain;
        // Reconcile daily movement to the actual NAV. No parent return is copied to cash.
        for(const [id,w] of slices.slice(1)) {
          gains[id]=last*w*proxy(code,id,d,w);
          remainder-=gains[id];
        }
        gains[slices[0][0]]=remainder;
        for(const [id,w] of slices) {
          const change=gains[id];
          totals[id]=(totals[id]||0)+change;
          add(ledgers,product+'|'+id,d,base*w,change);
          add(byClass,id,d,base*w,change);
        }
        last=v;
      }
      if(Math.abs(last-h.amount)>.05||!Object.keys(totals).length) {complete=false;missing.add(last?'mark':'lots');continue;}
      let remaining=h.pnl??0;
      for(const [id,w] of [...slices].reverse()) {
        const gain=id===slices[0][0]?cents(remaining):cents(totals[id]);
        remaining-=gain;
        const cost=(h.cost??h.amount-h.pnl)*w;
        components[id]={...stats(ledgers.get(product+'|'+id)||[]),gain,ret:cost>0?cents(100*gain/cost):null};
      }
      products[product]=components;
    }
  }
  for(const [id,rows] of byClass) groups[id]=stats(rows);
  const all=!lotFallback&&ordered.every(k=>days[k]);
  if(all) for(const f of data.flows.filter(f=>ordered.includes(f.account)))
    trades.push({source:f.account==='invest'?'理财':'养老金',date:f.date,name:'账户现金',note:f.note,side:f.amount<0?'出金':'入金',amount:Math.abs(f.amount)});
  const out={schema:3,date,closed:closed.sort((a,b)=>b.to.localeCompare(a.to)),products,groups,trades:all?trades.sort((a,b)=>b.date.localeCompare(a.date)):[],status:'OK'};
  const a=combine({...data,attribution:out});
  const total=ordered.reduce((s,k)=>{const [d,v,c]=data.accountDaily[k].at(-1);if(d!==date) throw Error('date');return s+v+c},0);
  if(Math.abs(total-a.total)>.011 || Math.abs(a.pnl-a.classes.reduce((v,g)=>v+(g.pnl||0),0)-a.extra.reduce((v,x)=>v+(x.pnl||0),0))>.011&&complete) throw Error('reconciliation');
  if(!complete) out.status='partial '+[...missing].join(',');
  if(Math.abs(total-data.flows.reduce((s,f)=>s+f.amount,0)-a.pnl)>.02) out.status+=' flow mismatch';
  return out;
}

const read=k=>JSON.parse(fs.readFileSync(new URL('../src/data/'+k+'.json',import.meta.url),'utf8'));
process.stdout.write(JSON.stringify(calculate(JSON.parse(fs.readFileSync(0,'utf8')),read('markets'),read('indicators'))));
