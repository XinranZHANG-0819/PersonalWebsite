import fs from 'node:fs';
import {review,replay,medianRanks,momentum} from '../src/scripts/strategy.mjs';
const file=name=>new URL('../src/data/'+name+'.json',import.meta.url);
const read=name=>JSON.parse(fs.readFileSync(file(name)));
const m=read('markets'),r=read('strategy-ranks'),old=read('theory'),anchor='2026-12-18';
if(m.demo)throw Error('demo');
const input=JSON.parse(fs.readFileSync(process.argv[2]));
const data=old.filter(([d])=>d<=anchor);
if(data.at(-1)[1]!==23.917617)throw Error('wrong five-asset ledger');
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
// Logical sleeves recovered by replaying daily_holdings_orig_5asset.csv through Dec 18.
// Keep uninvested assets in bonds; negative reserves are principal owed to bonds.
const initial=[3.69716704,1.89025258,1.84535836,7.38143344,5.01211346,2.86105328,1.23023891];
let shares=[initial[0]/2,initial[1]/2,0],reserves=initial.slice(0,3).map((v,i)=>v-shares[i]);
let [bond,us,gold,coin]=initial.slice(3),positions=[.5,.5,0],usId='qqqTR';
const logical=()=>[sum(shares)+sum(reserves),bond-sum(reserves.map(v=>Math.min(0,v))),us,gold,coin];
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
  shares=shares.map((v,i)=>v?v*ratio(['H00300','931877','fund'][i],d,prev):0);
  reserves=reserves.map(v=>v>0?v*rb:v);
  bond*=rb; coin*=rb; gold*=usd('GLD'); us*=usId==='bond'?rb:usd(usId);
  const totals=logical(),nav=sum(totals);
  const target=reset?[.3,.3,.2,.15,.05].map(x=>x*nav):totals;
  const change=positions.map((v,i)=>reset||v!==next[i]);
  const part=[.5,.25,.25];
  const base=shares.map((v,i)=>reset?part[i]*target[0]:v+reserves[i]);
  let free=target[1]+sum(reserves.map((v,i)=>change[i]?0:Math.min(0,v)));
  for(let i=0;i<3;i++)if(change[i]){
    const loan=Math.min(free,part[i]*target[1]*Math.max(0,next[i]-1));
    const gross=base[i]*Math.min(1,next[i])+loan;
    const fee=Math.abs(gross-shares[i])*(i===2?.0015:.0005);
    free-=loan;reserves[i]=base[i]-gross;shares[i]=gross;
    if(gross>0)shares[i]-=fee;else reserves[i]-=fee;
  }
  bond=free;positions=next;
  us=target[2]-(usId===nextUs?Math.abs(target[2]-us):target[2])*.001;
  usId=nextUs;
  gold=target[3]-Math.abs(gold-target[3])*.0005;coin=target[4];
  const value=sum(logical());
  if(!Number.isFinite(value)||value<=0||bond<0)throw Error('invalid NAV');
  data.push([d,+value.toFixed(8)]);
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
