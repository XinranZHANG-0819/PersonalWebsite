// Public strategy only. Amounts in the private account are never inputs to market signals.
export const ids=['cn-stock','cn-bond','us-stock','gold','btc'];
export const budgets=(four=false)=>four?[35,30,20,15,0]:[30,30,20,15,5];
export const names=['A 股','中债','美股','黄金','比特币'];
export function review(amounts,four=false){
  if(amounts.length!==5||amounts.some(x=>!Number.isFinite(x)||x<0))return null;
  const sum=amounts.reduce((a,b)=>a+b,0);
  if(!sum||!Number.isFinite(sum))return null;
  const changes=budgets(four).map((w,i)=>w*sum/100-amounts[i]);
  const max=Math.max(...changes.map(x=>Math.abs(x)))*100/sum;
  return {max,changes,trigger:max>=10-1e-9};
}
export function cnStep(prev,p,t){
  if(!Number.isFinite(p)||p<0||p>100||!Number.isFinite(t))return '缺少有效读数';
  if(t>=90)return '清仓转中债';
  if(prev==='sold')return p<70||t<70?'清仓转中债':'保持减半后仓位';
  if(p>=70&&t>=70&&prev!=='empty')return '首次减半';
  if(t<=0)return '满仓并划入对应中债份额的 100%';
  if(prev==='all'||prev==='borrow')return p>=35?'归还划转，恢复满仓':'保留原划转';
  if(p<=5)return '满仓并划入对应中债份额的 50%';
  if(p<=10)return '满仓';
  if(p<=20&&prev==='empty')return '建半仓';
  return '保持原仓位';
}
export function rotate(prev,s,q){
  if(![s,q].every(Number.isFinite))return null;
  if(s<=0&&q<=0)return '中债';
  if(prev==='中债')return q>=s?'QQQ':'SPY';
  if(prev==='SPY'&&q-s>5+1e-9)return 'QQQ';
  if(prev==='QQQ'&&s-q>5+1e-9)return 'SPY';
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
export function snapshot(markets){
  const date=markets.updatedAt?.slice(0,10)||'2026-12-18';
  const m=markets.demo?null:momentum(markets.series,date);
  const us=m?m.date+' · SPY '+m.s.toFixed(2)+'% / QQQ '+m.q.toFixed(2)+'% → '+m.prev:
    date<'2027-01-01'?'研究快照 2026-12-18 · SPY +7.85% / QQQ +10.73% · 持有 QQQ':'完整月末复权数据待核对';
  const btc=date<'2027-04-01'?'窗口外 · 预计 2027 年 4 月进入':'预计减半月为 2028 年 4 月，需核实窗口日期';
  return {us,btc,rows:[
    ['A 股宽基','周五','沪深 300 / 双创 50','中证全指 6 年 PB 分位','2026-12-18 · 28.3% · 半仓'],
    ['A 股成长','月末','财通成长优选 A · 001480','创业板 PB 中位数的 6 年分位','2026-12-18 · 43.7% · 空仓'],
    ['中债','随信号','中债新综合财富指数','自有底仓与暂存资金分账','只划转自有底仓，对应份额按 2∶1∶1 分配'],
    ['美股','月末','SPY / QQQ','12 个月美元全收益 · 5 个百分点缓冲',us],
    ['黄金','年末','实物黄金 ETF','长期持有','只随大类再平衡调整'],
    ['比特币','减半周期','BTC / IBIT','减半前 12 个月至后 18 个月',btc]
  ]};
}
