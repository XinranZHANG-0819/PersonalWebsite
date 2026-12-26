import fs from 'node:fs';
import {review,replay,medianRanks,momentum} from '../src/scripts/strategy.mjs';
const file=name=>new URL('../src/data/'+name+'.json',import.meta.url);
const read=name=>JSON.parse(fs.readFileSync(file(name)));
const m=read('markets'),r=read('strategy-ranks'),old=read('theory'),anchor='2026-12-18';
if(m.demo)throw Error('demo');
const input=JSON.parse(fs.readFileSync(process.argv[2]));
const data=old.filter(([d])=>d<=anchor);
if(data.at(-1)[1]!==25.15574)throw Error('wrong five-asset ledger');
const prices={...input,bond:Object.fromEntries(read('indicators').series.cbond.points)};
for(const id of ['spyTR','qqqTR','usdcny','btc'])prices[id]=Object.fromEntries(m.series[id].points);
const calendar=m.series.sh000300.points.map(([d])=>d).filter(d=>d>=anchor);
if(calendar[0]!==anchor)throw Error('missing starting close');
const ranks=new Map(medianRanks([...r.medianSamples.filter(([d])=>d<'2026-12-01'),...(r.leguMonthEnds||[])]));
const monthEnds=new Map();
const level={half:.5,full:1,borrow:1.5,all:2,sold:.5,empty:0,locked:0};
const sum=a=>a.reduce((x,y)=>x+y,0);
const ratio=(id,d,prev)=>{
 const p=prices[id];
 if(!(p?.[d]>0&&p?.[prev]>0))throw Error('missing '+id+' '+d);
 return p[d]/p[prev];
};
// 2026-12-18 closing subaccounts from the T-1, dual-threshold five-asset backtest.
// Total sleeve values include their own parked bonds, excluding any borrowed principal.
const part=[.5,.25,.25];
let cn=[3.10458905,1.92749793,6.42479413];
let bond=5.31989013,us=4.16133263,gold=3.21925731,coin=.99837874;
let positions=[.5,.5,0],usId='qqqTR';
const logical=()=>[sum(cn),bond,us,gold,coin];
const yearBook=read('theory-year');
const today=new Date(Date.parse(m.updatedAt)+8*36e5).toISOString().slice(0,10);
for(let k=1;k<calendar.length;k++){
 const d=calendar[k],prev=calendar[k-1];
 try{
  if(d>='2027-04-01')throw Error('confirm next BTC halving window before continuation');
  const reset=d.slice(0,4)!==prev.slice(0,4)&&review(logical()).trigger;
  if(d.slice(0,7)!==prev.slice(0,7))monthEnds.set(prev,ranks.get(prev));
  const state=replay(r,calendar,monthEnds,prev);
  if(state.missing)throw Error('incomplete signal '+state.missing);
  const next=[level[state.wide],level[state.wide],level[state.growth]];
  const choice=d<'2027-01-01'?'QQQ':momentum(m.series,d)?.prev;
  if(!choice)throw Error('missing US signal');
  const nextUs={QQQ:'qqqTR',SPY:'spyTR','中债':'bond'}[choice];
  // NYSE published full closures through this model's March 2027 horizon.
  const closedUS=['2026-12-25','2027-01-01','2027-01-18','2027-02-15','2027-03-26'].includes(d);
  const fxDay=t=>Object.keys(prices.usdcny).filter(x=>x<=t).sort().at(-1);
  const fxNow=fxDay(d),fxPrev=fxDay(prev);
  if(!fxNow||!fxPrev||(!closedUS&&fxNow!==d))throw Error('missing USD/CNY close');
  const rb=ratio('bond',d,prev),fx=ratio('usdcny',fxNow,fxPrev);
  if(closedUS)console.log('NYSE closed',d,'FX date',fxNow);
  const usTrading=prices.spyTR[d]||prices.qqqTR[d]||prices.GLD[d];
  const usd=id=>{
    if(closedUS && prices[id][prev]>0)return fx;
    if(!usTrading){
      if(Object.keys(prices[id]).sort().at(-1)<d)throw Error('pending US close');
      return fx;
    }
    const last=Object.keys(prices[id]).filter(t=>t<=prev).sort().at(-1);
    return ratio(id,d,last)*fx;
  };
  // An exit or entry confirmed on prev executes at today's close.
  // Only the unloaned base earns interest; parked cash stays in its own sleeve.
  const loans=positions.map((v,i)=>part[i]*bond*Math.max(0,v-1));
  const free=Math.max(0,bond-sum(loans));
  cn=cn.map((v,i)=>{
    const own=v*Math.min(1,positions[i]),equity=own+loans[i];
    const gain=equity ? equity*(ratio(['H00300','931877','fund'][i],d,prev)-1) : 0;
    return (v+gain+(v-own)*(rb-1))*(1-Math.abs(next[i]-positions[i])*(i===2?.0015:.0005));
  });
  bond+=free*(rb-1);
  coin*=rb; gold*=usd('GLD');
  us*=(usId==='bond'?rb:usd(usId))*(nextUs===usId?1:.999);
  usId=nextUs;positions=next;
  if(reset){
    const total=sum(logical());
    cn=part.map(p=>p*.3*total);
    [bond,us,gold,coin]=[.3,.2,.15,.05].map(p=>p*total);
  }
  const value=sum(logical());
  if(!Number.isFinite(value)||value<=0||bond<0)throw Error('invalid NAV');
  data.push([d,+value.toFixed(8)]);
  yearBook.latest={date:d,weights:logical().map(v=>v/value*100)};
  const year=d.slice(0,4);
  if(year<today.slice(0,4)&&d.slice(5,7)==='12'&&+d.slice(8)>=25&&calendar[k+1]?.slice(0,4)!==year){
    yearBook[year]={date:d,weights:logical().map(v=>v/value*100)};
  }
 }catch(e){console.warn('::warning::Daily model stopped at',prev,e.message);break}
}
if(data.length<old.length||data.at(-1)[0]<old.at(-1)[0])throw Error('refuse to truncate history');
if(data.length>old.length){
 for(let i=3240;i<old.length;i++)if(data[i][0]!==old[i][0]||Math.abs(data[i][1]/old[i][1]-1)>.001)throw Error('check revised history');
 fs.writeFileSync(file('theory'),JSON.stringify(data)+'\n');
}
fs.writeFileSync(file('theory-year'),JSON.stringify(yearBook)+'\n');
console.log('Daily model',data.length,data.slice(-3));
