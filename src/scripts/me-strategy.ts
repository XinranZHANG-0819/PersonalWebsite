// Q3 U5 双升级（2026-11-30）。日度观测与交易检查日分开。
type Point = [string, number];
const baseDate = '2026-11-30';
const month = (date: string) => date.slice(0, 7);
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
const percent = (value: number, digits = 1) => `${value.toFixed(digits)}%`;

export function nextCnWeight(weight: number, rank: number) {
  if (rank > 70) return 0;
  if (rank <= 10) return 45;
  if (weight === 45) return rank >= 35 ? 30 : 45;
  if (rank < 20) return 30;
  if (weight === 0 && rank <= 30) return 15;
  return weight;
}

function cnSignal(points: Point[], index: Point[], today: string, fridayClosed: boolean) {
  const weekday = new Date(today).getUTCDay();
  const sinceFriday = (weekday + 2) % 7;
  const cutoff = shift(today, -(sinceFriday || (fridayClosed ? 0 : 7)));
  const weeks = new Map<string, Point>();
  for (const point of points) {
    const date = point[0];
    const day = new Date(date).getUTCDay();
    if (day < 1 || day > 5) continue;
    const friday = shift(date, 5 - day);
    if (friday > baseDate && friday <= cutoff) weeks.set(friday, point);
  }
  let weight = 0;
  for (const [, rank] of weeks.values()) weight = nextCnWeight(weight, rank);
  const latest = [...weeks.values()].at(-1);
  const expected = index.filter(([date]) => date <= cutoff).at(-1)?.[0];
  const complete = !expected || !latest || latest[0] >= expected;
  const observation = points.at(-1);
  return {
    weight,
    usable: Boolean(observation && complete && (latest ? latest[0] >= shift(cutoff, -6) : cutoff < '2026-12-04')),
    observed: observation ? `${observation[0]} · ${percent(observation[1])}` : '待更新',
    checked: latest ? `${latest[0]} · ${percent(latest[1])}` : '11 月 30 日定稿基准',
  };
}

function usSignal(ndx: Point[], ecy: Point[], today: string) {
  const currentMonth = month(today);
  const closes = [...new Map(ndx.filter(([date]) => month(date) < currentMonth).map((p) => [month(p[0]), p])).values()];
  const last = closes.at(-1);
  const observation = ecy.at(-1);
  const missing = { weight: null, observed: observation ? `${observation[0]} · ${percent(observation[1], 2)}` : '待更新', checked: '等待完整月末数据', trend: '待更新' };
  const prevMonth = month(shift(currentMonth + '-01', -1));
  const tips = ecy.filter(([date]) => month(date) === prevMonth).at(-1);
  if (!last || last[0] < shift(currentMonth + '-01', -8) || month(last[0]) !== prevMonth || closes.length < 10 || !tips || tips[0] < shift(last[0], -7)) return missing;
  const mean = closes.slice(-10).reduce((sum, [, close]) => sum + close, 0) / 10;
  const above = last[1] >= mean, rate = tips[1];
  const weight = rate < 0 ? 0 : rate < 3.5 ? (above ? 20 : 0) : above ? 20 : null;
  return { ...missing, weight,
    checked: `${tips[0]} · ${percent(rate, 2)}`,
    trend: `${last[0]} · ${above ? '站上' : '跌破'} 10 月均线` + (rate >= 3.5 && !above ? '，需人工确认是否恶性滞胀' : ''),
  };
}

export const strategyTargets: Record<string, number> = {
  'cn-stock': 30, 'cn-bond': 30, 'us-stock': 20, gold: 15, btc: 5, 'us-bond': 0,
};

export function strategyAdvice(pub: any, today: string, fridayClosed: boolean) {
  const cn = cnSignal(pub.pb10y || [], pub.csi300 || [], today, fridayClosed);
  const us = usSignal(pub.ndx || [], pub.ecy || [], today);
  const bands = pub.halvings.map((date: string) => {
    const move = (offset: number) => {
      const t = new Date(date.slice(0, 7) + '-01T00:00:00Z');
      t.setUTCMonth(t.getUTCMonth() + offset);
      return month(t.toISOString());
    };
    return { start: move(-pub.before), end: move(pub.after) };
  });
  // 接近窗口切换时仍按最近已完成的月末检查，避免月中报价触发换仓。
  const checkedMonth = month(shift(month(today) + '-01', -1));
  const window = bands.find((b: {start: string; end: string}) => b.end >= checkedMonth);
  const inside = Boolean(window && window.start <= checkedMonth && checkedMonth < window.end);
  const review = Boolean(window && checkedMonth === window.start);
  return [
    { id: 'cn-stock', name: 'A 股', target: cn.usable ? cn.weight : null,
      signals: [['PB 10 年分位', cn.observed], ['周五收盘信号', cn.checked]],
      note: '按组合权重在沪深300与创业板等分。空仓等到 ≤30% 建半仓，<20% 到满仓，≤10% 借调国内债 15 个百分点，≥35% 归还，>70% 清仓转货基。' },
    { id: 'cn-bond', name: '国内债', target: cn.usable ? (cn.weight === 45 ? 15 : 30) : null,
      signals: [['战略中枢', '30%'], ['检查频率', '年度复核；随 A 股借调联动']],
      note: '不按利率择时。资金到位后补到目标，检查纯债产品及债券指数基金的跟踪偏差。' },
    { id: 'us-stock', name: '纳指 100', target: us.weight,
      signals: [['日度超额 CAPE', us.observed], ['已完成月末 ECY', us.checked], ['纳指趋势', us.trend]],
      note: '月末 ECY <0% 清仓；0%–3.5%（不含上限）由 10 月均线决定满仓或空仓；≥3.5% 且无恶性滞胀时满仓。买入前人工确认 QQQon 与 QQQ 的偏离不超过 1%。' },
    { id: 'gold', name: '黄金', target: 15, signals: [['建仓节奏', '分四个季度，各投入目标的四分之一']],
      note: '24 个月动量只作观察。按计划建仓，12 月按组合策略再平衡。' },
    { id: 'btc', name: '比特币', target: inside ? 5 : 0,
      signals: [['月末状态', inside ? '减半窗口内' : '减半窗口外'], ['窗口', window ? `${window.start} 至 ${window.end}` : '待确认']],
      note: `${review ? '本次先核对空仓期涨幅。' : ''}窗口内持有 5%，窗口外转货基。空仓期结束涨幅超过 50% 时，按定稿复核是否转为长期持有。` },
    { id: 'us-bond', name: '美债', target: 0, signals: [], note: 'U5 目标比例为 0%。' },
  ];
}
