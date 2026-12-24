// Public strategy only. Amounts in the private account are never inputs to market signals.
export const ids=['cn-stock','cn-bond','us-stock','gold','btc'];
export const budgets=(four=false)=>four?[35,30,20,15,0]:[30,30,20,15,5];
export const names=['A 股','中债','美股','黄金','比特币'];
// Normalized illustration after a reset only. Never rebalance a drifting account here.
export function landing(wide,growth,us,btc,four=false){
  const [a,b,u,g,c]=budgets(four);
  const allocation={empty:[0,0],locked:[0,0],half:[.5,0],sold:[.5,0],full:[1,0],borrow:[1,.5],all:[1,1]};
  if(!Object.hasOwn(allocation,wide)||!Object.hasOwn(allocation,growth)||!['QQQ','SPY','中债'].includes(us)||(!four&&typeof btc!=='boolean'))return null;
  const cn=[wide,wide,growth].map((k,i)=>{
    const [base,loan]=allocation[k];
    return (a*base+b*loan)*[.5,.25,.25][i];
  });
  const stock=cn.reduce((x,y)=>x+y,0),usa=us==='中债'?0:u,coin=btc?c:0;
  return {cn,weights:[stock,100-stock-usa-g-coin,usa,g,coin]};
}
export function review(amounts,four=false){
  if(amounts.length!==5||amounts.some(x=>!Number.isFinite(x)||x<0))return null;
  const sum=amounts.reduce((a,b)=>a+b,0);
  if(!sum||!Number.isFinite(sum))return null;
  const changes=budgets(four).map((w,i)=>w*sum/100-amounts[i]);
  const max=Math.max(...changes.map(x=>Math.abs(x)))*100/sum;
  return {max,changes,trigger:max>=10-1e-9};
}
// Use a distinct exit state so a cold Friday cannot reopen a locked position.
export function signal(prev,p,t){
  const hold=action=>({next:prev,action});
  const sell={next:'locked',action:'清仓转中债，锁仓至 PB ≤20%'};
  if(!Number.isFinite(t))return hold('缺少有效读数');
  if(t>=90)return prev==='empty'||prev==='locked'?hold('保持空仓'):sell;
  if(!Number.isFinite(p)||p<0||p>100)return hold('缺少有效读数');
  if(prev==='sold')return p<70||t<70?sell:hold('保持减半后仓位');
  if(prev==='locked'&&p>20)return hold('保持锁仓，等待 PB ≤20%');
  if(p>=70&&t>=70&&prev!=='empty')return {next:'sold',action:'首次减半至 50%，其余转中债'};
  if(prev==='all'||prev==='borrow'){
    if(p>=35)return {next:'full',action:'归还划转，恢复满仓'};
    if(prev==='all'||t>0)return hold('保留原划转');
  }
  if(t<=0)return {next:'all',action:'满仓并划入对应中债份额的 100%'};
  if(p<=5)return {next:'borrow',action:'满仓并划入对应中债份额的 50%'};
  if(p<=10&&prev!=='full')return {next:'full',action:'满仓'};
  if(p<=20&&(prev==='empty'||prev==='locked'))return {next:'half',action:'建半仓'};
  return hold('保持原仓位');
}
export function cnStep(prev,p,t){return signal(prev,p,t).action}
export function rotate(prev,s,q){
  if(![s,q].every(Number.isFinite))return null;
  if(s<=0&&q<=0)return '中债';
  if(prev==='中债')return q>=s?'QQQ':'SPY';
  if(prev==='SPY'&&((s<0&&q>0)||q-s>5+1e-9))return 'QQQ';
  if(prev==='QQQ'&&((q<0&&s>0)||s-q>5+1e-9))return 'SPY';
  return prev;
}
export function momentum(series,asof){
  const end=asof.slice(0,7);
  const months=id=>new Map((series[id]?.points||[]).filter(([d,v])=>d.slice(0,7)<end&&Number.isFinite(v)&&v>0).map(([d,v])=>[d.slice(0,7),[d,v]]));
  const a=months('spyTR'),b=months('qqqTR');
  const last=new Date(end+'-01T00:00:00Z');last.setUTCDate(0);
  let prev='QQQ',result;
  for(let dt=new Date('2026-12-01T00:00:00Z');dt<=last;dt.setUTCMonth(dt.getUTCMonth()+1)){
    const key=dt.toISOString().slice(0,7),base=(dt.getUTCFullYear()-1)+key.slice(4);
    const pair=[a.get(key),b.get(key),a.get(base),b.get(base)];
    if(pair.some(x=>!x)||pair[0][0]!==pair[1][0]||pair[2][0]!==pair[3][0])return null;
    if([pair[0],pair[2]].some(([d])=>new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).getUTCDate()-Number(d.slice(8))>4))return null;
    const s=(pair[0][1]/pair[2][1]-1)*100,q=(pair[1][1]/pair[3][1]-1)*100;
    prev=rotate(prev,s,q);result={date:pair[0][0],s,q,prev};
  }
  return result;
}
// Six calendar years, including the observation date. A partial month is only a preview.
export function medianRanks(samples){
  return samples.flatMap(([d,p],i)=>{
    const start=(Number(d.slice(0,4))-6)+d.slice(4);
    const window=samples.slice(0,i+1).filter(([t])=>t>=start);
    if(window.length<72)return [];
    return [[d,Number((100*window.filter(([,v])=>v<=p).length/window.length).toFixed(2))]];
  });
}

// Model starts from the confirmed 2026-12-18 report; never infer positions from market weights.
const anchor='2026-12-18';
const friday=([d])=>new Date(d+'T00:00:00Z').getUTCDay()===5;
const label={locked:'空仓锁定',empty:'空仓',half:'半仓',full:'满仓',borrow:'150%',all:'200%',sold:'止盈后 50%'};
export function replay(history,calendar,monthEnd,until){
  const wide=new Map(history.wide),temp=new Map(history.temp);
  const state={wide:'half',growth:'empty',date:anchor};
  function apply(key,p,t){
    state[key]=signal(state[key],p,t).next;
  }
  for(const d of calendar.filter(d=>d>anchor&&d<=until)){
    const weekly=friday([d]),monthly=monthEnd.has(d);
    if(!weekly&&!monthly)continue;
    const f=calendar.findLast(t=>t<=d&&friday([t]));
    const validTemp=f&&Number.isFinite(temp.get(f))&&Date.parse(d)-Date.parse(f)<=6*864e5;
    if(weekly&&!state.wideGap){
      if(validTemp&&(temp.get(d)>=90||Number.isFinite(wide.get(d))))apply('wide',wide.get(d),temp.get(d));
      else state.wideGap=d;
    }
    if(monthly&&!state.growthGap){
      if(validTemp&&(temp.get(f)>=90||Number.isFinite(monthEnd.get(d))))apply('growth',monthEnd.get(d),temp.get(f));
      else state.growthGap=d;
    }
    state.missing ||= state.wideGap||state.growthGap;
    if(!state.missing)state.date=d;
  }
  return state;
}
export function snapshot(markets,history){
  const date=markets.updatedAt?new Date(Date.parse(markets.updatedAt)+8*36e5).toISOString().slice(0,10):anchor;
  const series=markets.series||{};
  const m=markets.demo?null:momentum(series,date);
  const us=m?m.date+' · SPY '+m.s.toFixed(2)+'% / QQQ '+m.q.toFixed(2)+'% → '+m.prev:
    date<'2027-01-01'?'2026-11 月末 · SPY +8.40% / QQQ +6.78% → QQQ':'完整月末复权数据待核对';
  const btc=date<'2027-04-01'?'窗口外 · 预计 2027 年 4 月进入':'预计减半月为 2028 年 4 月，需核实窗口日期';
  // Keep the report's monthly series independent of the Lixinger daily observations.
  const legu=[...(history.leguMonthEnds||[])];
  const lastClose=series.sh000300?.points?.findLast(([d])=>d.slice(0,7)<date.slice(0,7))?.[0];
  const match=history.leguCloses?.find(([d])=>d===lastClose&&d>anchor&&+d.slice(-2)>=21);
  if(match&&!legu.some(([d])=>d===lastClose))legu.push(match);
  const monthly=medianRanks(legu.length?[...history.medianSamples.filter(([d])=>d<'2026-12-01'),...legu]:history.medianSamples);
  const daily=false; // The strategy uses the original Legu monthly samples.
  const growth=daily?history.medianDaily:monthly;
  const cn=series.sh000300?.points||history.wide;
  const calendar=cn.map(([d])=>d).filter(d=>d<=date);
  const monthEnd=new Map(),byDay=new Map(growth);
  for(const [i,d] of calendar.entries()){
    const next=calendar[i+1]||date;
    if(d.slice(0,7)<next.slice(0,7)&&new Date(d).getUTCDate()>=21)monthEnd.set(d,byDay.get(d));
  }
  const lastMonth=[...monthEnd.keys()].at(-1);
  const closed=lastMonth?[lastMonth,monthEnd.get(lastMonth)]:growth.findLast(([d])=>d.slice(0,7)<date.slice(0,7));
  const monthText=Number.isFinite(closed?.[1])?closed[0]+' 月末 · '+closed[1].toFixed(1)+'%':'月末中位数分位待更新';
  const wf=history.wide.findLast(friday),tf=history.temp.findLast(friday);
  const tempText=tf?tf[0]+' 周五 · '+tf[1]+'℃':'缺周五读数';
  const wideText=wf?wf[0]+' · '+wf[1].toFixed(1)+'%':'缺周五读数';
  const state=replay(history,calendar,monthEnd,date);
  const lastGrowth=history.temp.findLast(([d])=>friday([d])&&closed&&d<=closed[0]);
  state.growthTemp=lastGrowth&&Date.parse(closed[0])-Date.parse(lastGrowth[0])<=6*864e5?lastGrowth[0]+' · '+lastGrowth[1]+'℃':'月末温度待核对';
  state.year=+date.slice(0,4);
  const aligned=!!wf&&wf[0]===tf?.[0]&&wf[0]===calendar.findLast(d=>friday([d]))&&!state.missing;
  const note=aligned?'':(' · '+(state.missing||wf?.[0]||'')+' 信号不全，待复核');
  const tempNote=wf?.[0]===tf?.[0]?'':' · 缺本期周五温度';
  const cnAction='宽基'+label[state.wide]+'，成长'+label[state.growth]+note;
  const targets=[label[state.wide]+' / '+label[state.growth],'底仓＋暂存',us.split(' → ')[1]||'待核对','持有',btc.startsWith('窗口外')?'空仓':'待核对'];
  return {us,btc,wideText,tempText,monthText,growth,daily,aligned,cnAction,targets,state,rows:[
    ['A 股宽基','周五收盘','沪深 300 / 双创 50','000985 总市值加权 PB · 六年分位',wideText+' · '+targets[0].split(' / ')[0]+(state.wideGap||tempNote?'（待复核）':'')],
    ['好买温度计','周五收盘','市场温度','仅取周五收盘值',tempText+tempNote],
    ['A 股成长','月末收盘','财通成长优选 A · 001480','399006 非加权 PB 中位数 · 六年分位',monthText+' · '+label[state.growth]+(state.growthGap?'（待复核）':'')],
    ['美股','月末收盘','SPY / QQQ','12 个月美元含息全收益 · 领先 >5 个百分点或持仓转负且对方为正时切换',us],
    ['比特币','减半周期','BTC / IBIT','减半前 12 个月至后 18 个月',btc]
  ]};
}
