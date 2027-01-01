// 2026-06-30 FOF disclosures. Keep the existing weekly strategy key for all foreign bonds.
export const offshore={
  '017386':[['968124',1.48],['968117',1.09],['968114',.80],['968155',.42],
    ['007360',1.31],['022374',.38],['501300',.25],['019630',.22],['002400',.01],['022512',.004]],
  '017317':[['501300',3.5035],['022374',1.6748]]
};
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
  'cn-stock':'中股', 'us-stock':'美股', 'cn-bond':'中债', 'us-bond':'外债',
  gold:'黄金', btc:'比特币', cash:'现金'
};
export const strategyTargets = {'cn-stock':35,'cn-bond':35,'us-stock':25,gold:0,btc:5,'us-bond':0,cash:0};

export function weights(h) {
  const info = fundAllocations[h.code];
  if (!info) {
    if(h.class==='intl-bond'||/美债|美国国债|外债|美元债|境外债/.test(h.name)) return [['us-bond',1]];
    const direct = {'518850':'gold','563020':'cn-stock','159263':'cn-stock','159781':'cn-stock','000198':'cash'};
    const id = direct[h.code] || (Object.hasOwn(labels,h.class) ? h.class :
      /债券|中债|纯债/.test(h.name)?'cn-bond':/黄金/.test(h.name)?'gold':/纳指|纳斯达克|标普\s*500|QQQ|SPY/i.test(h.name)?'us-stock':/货币|存款/.test(h.name)?'cash':'cn-stock');
    return [[id,1]];
  }
  const w = info.weights;
  // 按披露资产相对权重分配净值，避免杠杆债基产生负股票仓位；基金内部现金并入债券。
  const parts = {'cn-stock':(w.ah||0)+(w.hk||0), 'cn-bond':(w.bond||0)+(w.cash||0),
    'us-stock':w.us||0, gold:w.gold||0};
  parts['cn-stock']+=(w.reits||0)+(w['unclassified-stock']||0);
  if(offshore[h.code]) {
    // The four Hong Kong mutual recognition funds were previously unclassified.
    parts['us-bond']=offshore[h.code].reduce((sum,[,weight])=>sum+weight,0);
    parts['cn-bond']+=(w.unknown||0)-parts['us-bond'];
  }
  const sum = Object.values(parts).reduce((a,b)=>a+b,0);
  return Object.entries(parts).filter(([,v])=>v>0).map(([k,v])=>[k,v/sum]);
}

const activeAudit = (data) =>
  data.attribution?.schema === 6 && data.attribution?.date && data.attribution.date <= data.asOf ? data.attribution : null;

export function combine(data) {
  const groups = Object.fromEntries(Object.entries(labels).map(([id,name])=>
    [id,{id,name,target:strategyTargets[id],holdings:[],amt:0,pnl:0,pension:0}]));
  const trades=[], extra=[];
  const audit=activeAudit(data);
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
      const slices=weights(h);
      let left=Math.round(h.amount*100);
      const product=keyFor({...h,account:key});
      for (const [index,[id,ratio]] of slices.entries()) {
        const g=groups[id], cents=index===slices.length-1?left:Math.round(h.amount*ratio*100);
        left-=cents;
        const amount=cents/100;
        const stats=audit?.products?.[product]?.[id];
        const legacyCash=id==='cn-bond'&&!slices.some(([k])=>k==='cash')?audit?.products?.[product]?.cash:null;
        const direct=slices.length===1;
        const gain=h.liquid?0:direct?h.pnl:(stats?.gain!=null?Math.round((stats.gain+(legacyCash?.gain||0))*100)/100:null);
        g.amt+=amount;
        if (gain==null) g.incomplete=true;
        else g.pnl+=gain;
        if (key==='pension') g.pension+=amount;
        g.holdings.push({...h,amount,pnl:gain,source,ratio,
          ret:h.liquid?0:direct?h.ret:stats?.ret,
          weekGain:stats?.weekGain,w1:stats?.w1,m1:stats?.m1??(direct&&!h.liquid?h.m1:null),annual:stats?.annual,years:stats?.years});
      }
    }
    for (const x of account.extra||[]) {
      if(/手续费/.test(x.name)) {
        // Cash balance is already net. Attribute the expense only once.
        groups.cash.pnl+=x.pnl||0;
        const line=groups.cash.holdings.find(h=>h.liquid&&h.source===source);
        if(line) {line.pnl=(line.pnl||0)+(x.pnl||0); line.ret=line.amount>line.pnl?100*line.pnl/(line.amount-line.pnl):null;}
      } else extra.push({...x,account:key,name:source+' · '+x.name});
      pnl+=x.pnl||0;
    }
    for (const x of account.trades||[]) {
      if (x.muted || x.cancelled || /撤单|撤销|已撤|作废|取消|未成交|失败|cancel|reject/i.test([x.side,x.note,x.status,x.name].join(' '))) continue;
      const side=({申购:'买入',认购:'买入',定投:'买入',赎回:'卖出',清仓:'卖出',存入:'入金',转入资金:'入金',转出资金:'出金'})[x.side]||x.side;
      if (!side||/^[-—]+$/.test(side)) continue;
      trades.push({...x,source,side});
    }
  }
  trades.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const classes=Object.values(groups);
  for (const g of classes) {
    g.act=total?100*g.amt/total:0;
    const stats=audit?.groups?.[g.id];
    if (g.incomplete) g.pnl=null;
    const basis=g.holdings.reduce((s,h)=>s+(h.liquid?h.amount:(h.cost??(h.amount-h.pnl)/h.ratio)*h.ratio),0);
    g.ret=g.pnl!=null&&basis>0?100*g.pnl/basis:null;
    g.years=stats?.years; g.annual=stats?.annual;
    g.m1=stats?.m1; g.w1=stats?.w1; g.weekGain=stats?.weekGain;
    g.holdings.sort((a,b)=>b.amount-a.amount);
  }
  if (Math.abs(classes.reduce((s,g)=>s+g.amt,0)-total)>0.005) throw Error('持仓拆分未对平');
  const mergedTrades=audit?.trades?.length
    ? (audit.date===data.asOf ? audit.trades : [...trades.filter(t=>String(t.date)>audit.date), ...audit.trades])
    : trades;
  return {name:'大类资产',total,pnl,classes,trades:mergedTrades,extra};
}

export function keyFor(h) {
  return h.account+'|'+(h.liquid?'cash':h.class==='btc'?'btc×usdcny':h.proxy?.type||h.code);
}

export const annualBudget=24000;
// Count external contributions only. Selling, reinvesting and buying with existing cash do not add capital.
export function annualDeposits(data) {
  const result={};
  for (const f of data.flows||[]) {
    if (!['invest','pension'].includes(f.account)||f.date>data.asOf||!(f.amount>0)) continue;
    // The January pension subscription used the prior year's contribution.
    const y=f.account==='pension'&&f.date==='2026-01-02'?'2025':f.date.slice(0,4);
    result[y]=(result[y]||0)+Math.round(f.amount*100);
  }
  return Object.fromEntries(Object.entries(result).map(([y,cents])=>[y,cents/100]));
}

// Match by account and order date before settlement date. Never change source cash flows.
export function displayedTrades(rows) {
  const cents=v=>{
    const [n,k='1']=String(v).replace(/[,，元¥￥\s]/g,'').split(/[xX×]/);
    return Math.round(Math.abs(Number(n)*Number(k))*100)||0;
  };
  const buys=rows.filter(x=>['买入','手续费'].includes(x.side)).map(x=>({...x,left:cents(x.amount)}));
  const hidden=new Set();
  for(const x of rows.filter(t=>t.side==='入金')) {
    const value=cents(x.amount);
    if(!value||/未投现金|待投现金|现金补录/.test(x.note||'')) continue;
    const linked=buys.filter(b=>b.source===x.source&&b.left>0&&(b.submitted===x.date||b.date===x.date));
    if(!linked.some(b=>b.side==='买入')) continue;
    const sum=linked.reduce((s,b)=>s+b.left,0);
    if(value>sum+1 && !/手续费|首次买入|申购|直接买入/.test(x.note||'')) continue;
    let left=value;
    for(const b of linked) {
      const used=Math.min(left,b.left);
      b.left-=used;
      left-=used;
    }
    hidden.add(x);
  }
  return rows.filter(x=>!hidden.has(x));
}

// Only apply this classification to the domestic stock slice after look-through.
export function equityBucket(h) {
  return ['001480','159781','588000','588080','588060','588050'].includes(String(h.code)) ||
    /科创(?:板|创业)?\s*50|双创\s*50|财通成长|财通基金/.test(h.name||'') ? 'growth' : 'balanced';
}

const lockedCodes = new Set(['017386', '017317', '017381']);
export function isLockedHolding(h) {
  return Boolean(h?.locked) || lockedCodes.has(String(h?.code || '')) ||
    /[一二两三四五]年(?:持有|封闭|定开)?|持有期/.test(h?.name || '');
}

export function pageAllocation(data){
  const result=combine(data);
  const audit=activeAudit(data);
  function bucket(id,name,target,holdings){
    const amt=holdings.reduce((s,h)=>s+h.amount,0);
    const pnl=holdings.every(h=>Number.isFinite(h.pnl))?holdings.reduce((s,h)=>s+h.pnl,0):null;
    const cost=holdings.reduce((s,h)=>s+(h.cost!=null?h.cost*h.ratio:h.amount-h.pnl),0);
    const stats=audit?.groups?.[id];
    return {id,name,target,holdings,amt,pnl,
      pension:holdings.reduce((s,h)=>s+(h.source==='养老金'?h.amount:0),0),
      act:result.total?amt/result.total*100:0,ret:pnl!=null&&cost>0?pnl/cost*100:null,
      weekGain:stats?.weekGain,w1:stats?.w1,m1:stats?.m1,annual:stats?.annual,years:stats?.years};
  }
  const stock=result.classes.find(c=>c.id==='cn-stock');
  if(stock) stock.name='A 股';
  const bonds=result.classes.filter(c=>['cn-bond','us-bond'].includes(c.id));
  const combined=bucket('bonds','债券',35,bonds.flatMap(c=>c.holdings.map(h=>({...h,bondType:c.name})))
    .sort((a,b)=>b.amount-a.amount));
  result.classes=result.classes.filter(c=>c.id!=='us-bond').map(c=>c.id==='cn-bond'?combined:c);
  for (const c of result.classes) {
    if (c.id === 'cash') {
      const liquidAmt = c.holdings.filter((h) => h.liquid).reduce((s, h) => s + h.amount, 0);
      c.liquidAmt = Math.round(liquidAmt * 100) / 100;
      c.lockedAmt = Math.max(0, Math.round((c.amt - c.liquidAmt) * 100) / 100);
      c.tradableAmt = c.liquidAmt;
    } else {
      const lockedAmt = c.holdings.filter(isLockedHolding).reduce((s, h) => s + h.amount, 0);
      c.lockedAmt = Math.round(lockedAmt * 100) / 100;
      c.tradableAmt = Math.max(0, Math.round((c.amt - c.lockedAmt) * 100) / 100);
    }
  }
  if(Math.abs(result.classes.reduce((v,c)=>v+c.amt,0)-result.total)>.005)throw Error('大类资产合并未对平');
  return result;
}

// 个人资产页目标仓位：A股 35% 中，中证低波红利 8.75% 长期持有，沪深300 8.75% + 双创50 8.75% 按宽基择时，财通 8.75% 按成长择时。
export function personalTarget(wide, growth, us, btc) {
  const map = { empty: [0, 0], locked: [0, 0], half: [0.5, 0], sold: [0.5, 0], full: [1, 0], borrow: [1, 0.5], all: [1, 1] };
  if (!Object.hasOwn(map, wide) || !Object.hasOwn(map, growth) || !['QQQ', 'SPY', '中债'].includes(us) || typeof btc !== 'boolean') return null;
  const dividend = 8.75;
  const [wb, wl] = map[wide], [gb, gl] = map[growth];
  const widePct = 17.5 * (wb + wl);
  const growthPct = 8.75 * (gb + gl);
  const stock = dividend + widePct + growthPct;
  const usa = us === '中债' ? 0 : 25;
  const coin = btc ? 5 : 0;
  return {
    dividend,
    widePct,
    growthPct,
    weights: [stock, 100 - stock - usa - coin, usa, 0, coin],
  };
}

export const DRIFT_BAND = 5;
export function tradeAction(actualAmt, targetPct, total, { band = DRIFT_BAND, tradableAmt = actualAmt } = {}) {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(actualAmt) || !Number.isFinite(targetPct)) return null;
  const actualPct = actualAmt / total * 100;
  const diffPct = targetPct - actualPct;
  const rawDelta = targetPct / 100 * total - actualAmt;
  const sellable = Math.max(0, Math.min(actualAmt, Number.isFinite(tradableAmt) ? tradableAmt : actualAmt));
  const deltaAmt = rawDelta < 0 ? -Math.min(-rawDelta, sellable) : rawDelta;
  const actionPct = deltaAmt / total * 100;
  const adjust = Math.abs(actionPct) >= band - 1e-9;
  const side = !adjust ? 'hold' : deltaAmt > 0 ? 'buy' : 'sell';
  return {
    actualPct,
    diffPct,
    rawDelta,
    deltaAmt,
    actionPct,
    lockedCapped: rawDelta < 0 && sellable < -rawDelta - 0.01,
    adjust,
    side,
    absYuan: Math.round(Math.abs(deltaAmt)),
  };
}

export function planTrades(allocation, targetWeights, band = DRIFT_BAND) {
  const total = allocation?.total;
  if (!Number.isFinite(total) || total <= 0 || !Array.isArray(targetWeights) || targetWeights.length !== 5 || targetWeights.some((w) => !Number.isFinite(w))) return null;
  const ids = ['cn-stock', 'bonds', 'us-stock', 'gold', 'btc'];
  const group = (id) => allocation.classes.find((c) => c.id === id);
  const amounts = ids.map((id) => group(id)?.amt || 0);
  const tradables = ids.map((id) => group(id)?.tradableAmt ?? (group(id)?.amt || 0));
  const cashGroup = group('cash');
  const cash = Math.max(0, cashGroup?.liquidAmt ?? (cashGroup?.holdings || []).filter((h) => h.liquid).reduce((s, h) => s + h.amount, 0));
  const actualPct = amounts.map((v) => v / total * 100);
  const rawDeltas = targetWeights.map((w, i) => w / 100 * total - amounts[i]);
  const deltas = new Array(5).fill(0);
  const lockedCapped = new Array(5).fill(false);
  const cashCapped = new Array(5).fill(false);

  // 1. 先确定可卖且超 5% 阈值的卖出项，汇总实际可用买入资金 = 现金 + 卖出回款
  let totalSell = 0;
  for (let i = 0; i < 5; i++) {
    if (rawDeltas[i] >= 0) continue;
    const sellable = Math.max(0, Math.min(amounts[i], tradables[i]));
    if (sellable < -rawDeltas[i] - 0.01) lockedCapped[i] = true;
    const canSell = Math.min(-rawDeltas[i], sellable);
    if (canSell / total * 100 >= band - 1e-9) {
      deltas[i] = -canSell;
      totalSell += canSell;
    }
  }

  const availableBuy = Math.max(0, cash + totalSell);
  let remaining = availableBuy;

  // 2. 优先按目标补足非债券类低配资产（美股、A股、BTC 等）
  const nonBondIdx = [0, 2, 3, 4].filter((i) => rawDeltas[i] > 0 && rawDeltas[i] / total * 100 >= band - 1e-9);
  const nonBondWant = nonBondIdx.reduce((s, i) => s + rawDeltas[i], 0);
  if (nonBondWant > 0 && remaining > 0) {
    const scale = nonBondWant <= remaining ? 1 : remaining / nonBondWant;
    for (const i of nonBondIdx) {
      const amt = rawDeltas[i] * scale;
      if (scale < 1 - 1e-9) cashCapped[i] = true;
      if (amt / total * 100 >= band - 1e-9) {
        deltas[i] = amt;
        remaining = Math.max(0, remaining - amt);
      }
    }
  }

  // 3. 债券作为蓄水池接收剩余可用资金，总买入严格不超过可用现金 + 卖出回款
  if (rawDeltas[1] > 0 && remaining > 0) {
    const bondBuy = Math.min(rawDeltas[1], remaining);
    if (bondBuy < rawDeltas[1] - 1) cashCapped[1] = true;
    if (bondBuy / total * 100 >= band - 1e-9) {
      deltas[1] = bondBuy;
      remaining = Math.max(0, remaining - bondBuy);
    }
  }

  // 取整兜底，避免四舍五入后合计比可用资金多 1 元
  const buyIdx = deltas.map((d, i) => (d > 0 ? i : -1)).filter((i) => i >= 0);
  const absYuans = deltas.map((d) => Math.round(Math.abs(d)));
  const budgetFloor = Math.floor(availableBuy + 1e-6);
  let buySum = buyIdx.reduce((s, i) => s + absYuans[i], 0);
  if (buySum > budgetFloor && buyIdx.length) {
    const over = buySum - budgetFloor;
    const targetIdx = buyIdx.includes(1) ? 1 : buyIdx.sort((a, b) => absYuans[b] - absYuans[a])[0];
    absYuans[targetIdx] = Math.max(0, absYuans[targetIdx] - over);
  }

  const actions = ids.map((_, i) => {
    const deltaAmt = deltas[i];
    const actionPct = deltaAmt / total * 100;
    const adjust = deltaAmt !== 0 && absYuans[i] > 0;
    const side = !adjust ? 'hold' : deltaAmt > 0 ? 'buy' : 'sell';
    return {
      actualPct: actualPct[i],
      diffPct: targetWeights[i] - actualPct[i],
      rawDelta: rawDeltas[i],
      deltaAmt,
      actionPct,
      feasiblePct: (amounts[i] + deltaAmt) / total * 100,
      lockedCapped: lockedCapped[i],
      cashCapped: cashCapped[i],
      adjust,
      side,
      absYuan: absYuans[i],
    };
  });

  const changes = actions.map((a) => a.deltaAmt);
  const diffs = actions.map((a) => a.actionPct);
  const max = Math.max(...diffs.map((x) => Math.abs(x)));
  return { total, amounts, tradables, cash, totalSell, availableBuy, actualPct, targetWeights, actions, changes, diffs, max, trigger: max >= 10 - 1e-9 };
}

export function annualRebalance(allocation, targetWeights = [35, 35, 25, 0, 5], band = DRIFT_BAND) {
  return planTrades(allocation, targetWeights, band);
}



