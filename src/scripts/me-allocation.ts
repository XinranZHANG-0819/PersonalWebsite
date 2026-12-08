export const assetLabels = { ah: 'AH股', us: '美股', bond: '债券', gold: '黄金', cash: '现金及货币基金', btc: '比特币' } as const;

type Asset = keyof typeof assetLabels;
type Exposure = Asset | 'hk' | 'reits' | 'unknown' | 'unclassified-stock';
type Weight = Partial<Record<Exposure, number>>;
type Holding = { name: string; class: string; code?: string; amount: number };
type Cash = { name: string; amount: number };
type Component = { name: string; amount: number; detail?: string };
type Tracked = { key: string; label: string; amount: number; hk: boolean };
type Group = { id: Asset; amount: number; hongKong: number; components: Component[]; tracked: Tracked[] };
type Points = [string, number][];
type Benchmarks = Record<string, Points | undefined>;

// 按基金净值估算的穿透权重。FOF 用可穿透全部持有基金的中报，其余用三季报。
const fundAllocations: Record<string, { report: string; weights: Weight }> = {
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

// 选择各类已披露的主要标的；其他权重仍使用对应的市场参考收益。
const trackedExposures: Record<string, [Exposure, string, string, number][]> = {
  '017386': [
    ["bond","fund:018610","兴全中证同业存单AAA指数7天持有",4.4507],
    ["bond","fund:001819","兴全稳益定开债发起式",2.1075],
    ["bond","fund:012324","兴全恒惠30天持有超短债A",2.0122],
    ["hk","fund:159920","恒生ETF华夏",2.38],
    ["hk","fund:513860","港股通科技ETF海富通",0.7678],
    ["ah","fund:163406","兴全合润混合A",2.3311],
    ["ah","fund:163415","兴全商业模式混合(LOF)A",2.2921],
    ["ah","fund:562310","沪深300成长ETF银华",2.0947],
    ["gold","fund:518880","黄金ETF华安",0.8616],
    ["cash","fund:001821","兴全天添益货币B",0.6484],
    ["cash","fund:004417","兴全货币B",0.5183],
  ],
  '017317': [
    ["ah","fund:512000","券商ETF华宝",6.2636],
    ["ah","fund:512690","酒ETF鹏华",3.7547],
    ["ah","fund:515170","食品饮料ETF华夏",2.3933],
    ["hk","fund:159792","港股通互联网ETF富国",5.8622],
    ["hk","fund:513120","港股创新药ETF广发",3.2556],
    ["hk","fund:513090","香港证券ETF易方达",2.995],
    ["bond","fund:501300","海富通全球收益债券人民币",3.5035],
    ["bond","fund:010068","工银双盈债券A",3.3838],
    ["bond","fund:022374","富国亚洲收益债券(QDII)人民币E",1.6748],
  ],
  '017381': [
    ["us","fund:159518","标普油气ETF嘉实",12.007],
    ["bond","fund:159972","5年地方债ETF鹏华",9.0092],
    ["bond","fund:002969","易方达丰和债券A",4.2062],
    ["ah","fund:001856","易方达环保主题混合A",8.9686],
    ["ah","fund:013108","华夏先进制造龙头混合C",2.9636],
    ["ah","stock:300308.SZ","中际旭创",2.4964],
    ["ah","fund:159985","豆粕ETF华夏",0.5984],
    ["hk","stock:1888.HK","建滔积层板",0.7489],
    ["hk","stock:0148.HK","建滔集团",0.5832],
  ],
  '001480': [
    ["ah","stock:300408.SZ","三环集团",7.99],
    ["ah","stock:688313.SS","仕佳光子",7.22],
    ["ah","stock:301377.SZ","鼎泰高科",7.17],
  ],
  '022910': [['ah', 'fund:159781', '易方达科创创业50ETF', 93.8465]],
  '161119': [['bond', 'fund:161119', '易方达中债新综指', 93.19]],
  '007408': [['bond', 'fund:007408', '鹏扬淳开债券', 111.43]],
  '004388': [['bond', 'fund:004388', '鹏华丰享债券', 110.38]],
  '006177': [['bond', 'fund:006177', '中信保诚稳达债券', 104.7]],
  '006758': [['bond', 'fund:006758', '农银汇理金禄债券', 110.13]],
};

const directAssets: Record<string, Asset> = { 'us-stock': 'us', gold: 'gold', btc: 'btc', 'cn-bond': 'bond', 'us-bond': 'bond' };
const extraLabels: Partial<Record<Exposure, string>> = {
  hk: '港股', reits: 'REITs', unknown: '待穿透部分', 'unclassified-stock': '地区待分股票',
};

export function combinedAllocation(holdings: Holding[], cash: Cash[]) {
  const groups = new Map<Asset, Group>();
  const add = (id: Asset, component: Component, hk = false) => {
    if (Math.abs(component.amount) < 1e-8) return;
    const group = groups.get(id) ?? { id, amount: 0, hongKong: 0, components: [], tracked: [] };
    group.amount += component.amount;
    if (hk) group.hongKong += component.amount;
    group.components.push(component);
    groups.set(id, group);
  };
  for (const holding of holdings) {
    const allocation = holding.code ? fundAllocations[holding.code] : undefined;
    if (!allocation) {
      const id = directAssets[holding.class] ?? 'ah';
      const detail = id === 'ah' ? '按账户口径归入 AH股' : undefined;
      add(id, { name: holding.name, amount: holding.amount, detail });
      const crypto = id === 'btc';
      const goldEtf = id === 'gold' && holding.code === '518850';
      const qqq = id === 'us' && /qqqon/i.test(`${holding.code ?? ''} ${holding.name}`);
      const key = crypto ? 'btc' : goldEtf ? 'fund:518850' : qqq ? 'stock:QQQ' : null;
      const label = qqq ? 'Invesco QQQ（QQQon 底层 ETF）' : holding.name;
      if (key) groups.get(id)?.tracked.push({ key, label, amount: holding.amount, hk: false });
      continue;
    }
    let residual = 100;
    for (const [id, weight] of Object.entries(allocation.weights)) {
      const extra = extraLabels[id as Exposure];
      add(extra ? 'ah' : id as Asset, {
        name: holding.name, amount: holding.amount * weight / 100,
        detail: [extra, `${weight.toFixed(2)}%`, allocation.report].filter(Boolean).join(' · '),
      }, id === 'hk');
      residual -= weight;
    }
    add('ah', { name: holding.name, amount: holding.amount * residual / 100, detail: `其他净额 · ${allocation.report}` });
    if (holding.code) {
      for (const [asset, key, label, weight] of trackedExposures[holding.code] || []) {
        const groupId: Asset = asset === 'hk' ? 'ah' : asset as Asset;
        groups.get(groupId)?.tracked.push({ key, label, amount: holding.amount * weight / 100, hk: asset === 'hk' });
      }
    }
  }
  cash.forEach(item => add('cash', item));
  return [...groups.values()].sort((a, b) => b.amount - a.amount);
}

export const benchmarkLabels: Record<Asset, string> = {
  ah: '沪深300 / 恒生指数', us: '标普500（人民币）', bond: '中债新综指（财富）',
  gold: '华夏黄金ETF 518850', cash: '天弘余额宝货币 000198', btc: 'BTC（人民币）',
};

function valueOn(points: Points | undefined, date: string) {
  let low = 0, high = points?.length ?? 0;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points![mid][0] <= date) low = mid + 1;
    else high = mid;
  }
  const point = points?.[low - 1];
  if (!point || !(point[1] > 0) || Date.parse(date) - Date.parse(point[0]) > 7 * 864e5) return null;
  return point[1];
}

export function benchmarkReturn(group: Group, series: Benchmarks, asOf: string) {
  const start = new Date(Date.parse(asOf) - 30 * 864e5).toISOString().slice(0, 10);
  const change = (key: string) => {
    const lo = valueOn(series[key], start), hi = valueOn(series[key], asOf);
    return lo === null || hi === null ? null : hi / lo - 1;
  };
  const converted = (key: string, currency = 'usdcny') => {
    const market = change(key), fx = change(currency);
    return market === null || fx === null ? null : (1 + market) * (1 + fx) - 1;
  };
  const reference = (hk: boolean) => {
    switch (group.id) {
      case 'ah': return hk ? converted('hsi', 'hkdcny') : change('csi300');
      case 'us': return converted('spx');
      case 'bond': return change('cbond');
      case 'gold': return change('fund:518850');
      case 'cash': return change('fund:000198');
      case 'btc': return converted('btc');
    }
  };
  const hkAmount = Math.max(0, Math.min(group.amount, group.hongKong));
  let totalChange = 0, covered = 0;
  const available: Tracked[] = [];
  for (const [hk, amount] of [[false, group.amount - hkAmount], [true, hkAmount]] as const) {
    let remaining = amount;
    for (const item of group.tracked) {
      if (item.hk !== hk || remaining <= 0) continue;
      const rate = item.key === 'btc' || item.key === 'stock:QQQ' ? converted(item.key)
        : item.key.endsWith('.HK') ? converted(item.key, 'hkdcny') : change(item.key);
      if (rate === null) continue;
      const value = Math.min(item.amount, remaining);
      totalChange += value * rate;
      remaining -= value;
      covered += value;
      available.push({ ...item, amount: value });
    }
    if (remaining > 0.005) {
      const rate = reference(hk);
      if (rate === null) return { rate: null, coverage: 0, available: [] };
      totalChange += remaining * rate;
    }
  }
  return {
    rate: group.amount > 0 ? 100 * totalChange / group.amount : null,
    coverage: group.amount > 0 ? 100 * covered / group.amount : 0,
    available,
  };
}
