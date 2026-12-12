// 按基金净值估算的穿透权重。FOF 用可穿透全部持有基金的中报，其余用三季报。
const fundAllocations = {
  '161119': { report: '2026-09-30', weights: {"bond":93.19,"cash":0.01} },
  '017386': { report: '2026-06-30', weights: {"ah":56.4135,"bond":25.525,"cash":8.9397,"unknown":3.7851,"unclassified-stock":1.6468,"gold":0.8616,"hk":5.9541} },
  '017317': { report: '2026-06-30', weights: {"ah":57.078,"bond":16.5102,"cash":5.4626,"unclassified-stock":0.0976,"reits":4.5123,"hk":18.7929} },
  '017381': { report: '2026-06-30', weights: {"ah":44.4495,"bond":31.9926,"cash":17.0745,"us":12.007,"hk":1.5623} },
  '001480': { report: '2026-09-30', weights: {"bond":3.62,"cash":11.97,"ah":84.35} },
  '007408': { report: '2026-09-30', weights: {"bond":111.43,"cash":0.34} },
  '004388': { report: '2026-09-30', weights: {"bond":110.38,"cash":0.26} },
  '006177': { report: '2026-09-30', weights: {"bond":104.7,"cash":0.36} },
  '006758': { report: '2026-09-30', weights: {"bond":110.13} },
  '022910': { report: '2026-09-30', weights: {"ah":94.3865,"bond":2.42,"cash":3.4999} },
};

export const labels = {
  'cn-stock':'AH股', 'cn-bond':'国内债', 'us-stock':'美股', gold:'黄金',
  btc:'比特币', 'us-bond':'美债', cash:'现金与货基', other:'其他与待分类'
};
export const strategyTargets = {'cn-stock':30,'cn-bond':30,'us-stock':20,gold:15,btc:5,'us-bond':0,cash:0};

function weights(h) {
  const info = fundAllocations[h.code];
  if (!info) {
    const direct = {'518850':'gold','563020':'cn-stock','159263':'cn-stock','159781':'cn-stock','000198':'cash'};
    const id = direct[h.code] || (Object.hasOwn(labels,h.class) ? h.class :
      /沪深|创业板|红利|A股|港股|科创/.test(h.name) ? 'cn-stock' : 'other');
    return [[id,1]];
  }
  const w = info.weights;
  // 按披露资产相对权重分配净值，避免杠杆债基产生负股票仓位。
  const parts = {'cn-stock':(w.ah||0)+(w.hk||0), 'cn-bond':w.bond||0,
    'us-stock':w.us||0, gold:w.gold||0, cash:w.cash||0,
    other:(w.unknown||0)+(w.reits||0)+(w['unclassified-stock']||0)};
  const sum = Object.values(parts).reduce((a,b)=>a+b,0);
  return Object.entries(parts).filter(([,v])=>v>0).map(([k,v])=>[k,v/sum]);
}

export function combine(data) {
  const groups = Object.fromEntries(Object.entries(labels).map(([id,name])=>
    [id,{id,name,target:strategyTargets[id],holdings:[],amt:0,pnl:0,pension:0}]));
  const trades=[], extra=[];
  let total=0, pnl=0;
  for (const key of ['invest','pension']) {
    const account=data.accounts[key];
    if (!account) continue;
    const source=key==='invest'?'理财':'养老金';
    const positions=data.holdings.filter(h=>h.account===key);
    if (account.cash) positions.push({name:account.cashName||'待投现金',class:'cash',amount:account.cash,pnl:0,liquid:true});
    for (const h of positions) {
      total+=h.amount;
      pnl+=h.pnl||0;
      for (const [id,ratio] of weights(h)) {
        const g=groups[id], amount=h.amount*ratio, gain=(h.pnl||0)*ratio;
        g.amt+=amount;
        g.pnl+=gain;
        if (key==='pension') g.pension+=amount;
        g.holdings.push({...h,amount,pnl:h.liquid?null:gain,source,ratio,
          ret:h.liquid?null:h.ret??(amount>gain?100*gain/(amount-gain):null)});
      }
    }
    for (const x of account.extra||[]) {
      extra.push({...x,name:source+' · '+x.name});
      pnl+=x.pnl||0;
    }
    for (const x of account.trades||[]) trades.push({...x,note:[source,x.note].filter(Boolean).join(' · ')});
  }
  trades.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const classes=Object.values(groups).filter(g=>g.holdings.length||g.target);
  for (const g of classes) {
    g.act=total?100*g.amt/total:0;
    g.ret=g.amt>g.pnl && g.holdings.some(h=>!h.liquid)?100*g.pnl/(g.amt-g.pnl):null;
    g.m1=g.amt && g.holdings.every(h=>h.liquid||Number.isFinite(h.m1))?
      g.holdings.reduce((s,h)=>s+h.amount*(h.m1||0),0)/g.amt:null;
    g.holdings.sort((a,b)=>b.amount-a.amount);
  }
  if (Math.abs(classes.reduce((s,g)=>s+g.amt,0)-total)>0.005) throw Error('持仓拆分未对平');
  return {name:'合并持仓',total,pnl,classes,trades,extra,yearly:data.accounts.pension?.yearly};
}
