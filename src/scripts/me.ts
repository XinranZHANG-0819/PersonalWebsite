import { strategyAdvice, strategyTargets } from './me-strategy';

// 私人资产页：登录、导入数据、计算收益与建议、绘图。
// 所有文字都用 textContent 写入；个人数据只来自 /api/me/data（需要登录），不在页面源码里。

type Pt = [string, number];
const PUB: any = JSON.parse(document.getElementById('me-public')!.textContent || '{}');
const MINUS = '−';
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id: string) => document.getElementById(id)!;

/* ===== 小工具 ===== */
function el(tag: string, cls?: string | null, text?: string | null): any {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function S(tag: string, attrs: Record<string, any>, parent?: Element): any {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(e);
  return e;
}
const fmt = (v: number, d = 2) => Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (v: number, d = 2) => (v < 0 ? MINUS : '') + fmt(v, d);
function signed(v: number, d = 2, suf = '') {
  if (Math.abs(v) < Math.pow(10, -d) / 2) return (0).toFixed(d) + suf;
  return (v > 0 ? '+' : MINUS) + fmt(v, d) + suf;
}
const yuan = (v: number, d = 0) => (v < 0 ? MINUS : '') + '¥' + fmt(v, d);
const syuan = (v: number, d = 2) => (v > 0 ? '+' : v < 0 ? MINUS : '') + '¥' + fmt(v, d);
const dir = (v: number | null | undefined) => (v == null ? '' : Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');
const day = (s: string) => Date.parse(s + 'T00:00:00Z');
/* ===== 行情 ===== */
const CSI: Pt[] = PUB.csi300 || [];
function px(d: string) { let b: Pt | null = null; for (const x of CSI) { if (x[0] <= d) b = x; else break; } return b ? b[1] : NaN; }
const monthEnd = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };

/* ===== 收益计算 ===== */
function xirr(cf: [string, number][]) {
  if (cf.length < 2) return null;
  const t0 = day(cf[0][0]);
  const npv = (r: number) => cf.reduce((s, [d, a]) => s + a / Math.pow(1 + r, (day(d) - t0) / 864e5 / 365), 0);
  let lo = -0.99, hi = 1.5;
  if (npv(lo) * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(mid) > 0) lo = mid; else hi = mid; }
  return ((lo + hi) / 2) * 100;
}

// 历史月末数与开始每日保存后的实际快照拼接；用到账日修正区间收益。
function twr(data: any, flows: any[], total: number) {
  const daily: Pt[] = data.daily || [];
  const points: Pt[] = data.monthly.map(([m, v]: Pt) => [m === data.asOf.slice(0, 7) ? data.asOf : monthEnd(m), v]);
  const recordedMonths = new Map<string, number>();
  for (const [date, value] of daily) if (date <= data.asOf) recordedMonths.set(date.slice(0, 7), value);
  const history = new Map(points.filter(([date, value]) =>
    date <= data.asOf && recordedMonths.get(date.slice(0, 7)) !== value));
  for (const [date, value] of daily) if (date <= data.asOf) history.set(date, value);
  history.set(data.asOf, total);
  const sorted = [...history].sort(([a], [b]) => a.localeCompare(b));
  let prev = 0, previousDate = sorted[0]?.[0].slice(0, 7) + '-01', cum = 1, index = 0;
  return sorted.map(([date, v]) => {
    const end = day(date), duration = Math.max(end - day(previousDate), 864e5);
    let added = 0, weighted = 0;
    while (index < flows.length && flows[index].date <= date) {
      const f = flows[index++];
      added += f.amount;
      // 第一个快照前的初始资金从期初计，之后在各区间内按实际到账日加权。
      weighted += f.amount * Math.min(1, Math.max(0, (end - day(f.date)) / duration));
    }
    const base = prev + weighted;
    const r = base > 0 && v > 0 ? (v - prev - added) / base : 0;
    cum *= 1 + r;
    previousDate = date;
    prev = v;
    return { date, m: date.slice(0, 7), v, r, cum: (cum - 1) * 100 };
  });
}

function drawdown(returns: number[]) {
  let peak = 1;
  return returns.map((value) => {
    const index = 1 + value / 100;
    if (!Number.isFinite(index)) return NaN;
    peak = Math.max(peak, index);
    return (index / peak - 1) * 100;
  });
}

function compute(data: any) {
  const asOf: string = data.asOf;
  const flows = [...data.flows].sort((a, b) => (a.date < b.date ? -1 : 1));
  const accts: any = {};
  for (const key of ['invest', 'pension']) {
    const a = data.accounts[key];
    if (!a) continue;
    const hs = data.holdings.filter((h: any) => h.account === key);
    const total = hs.reduce((s: number, h: any) => s + h.amount, 0) + (a.cash || 0);
    const extra = (a.extra || []).reduce((s: number, x: any) => s + (x.pnl || 0), 0);
    const pnl = hs.reduce((s: number, h: any) => s + (h.pnl || 0), 0) + extra;
    const classes = (a.classes || []).map((c: any) => {
      const ch = hs.filter((h: any) => h.class === c.id);
      const amt = ch.reduce((s: number, h: any) => s + h.amount, 0);
      const cp = ch.reduce((s: number, h: any) => s + (h.pnl || 0), 0);
      const cost = amt - cp;
      const m1 = amt > 0 ? ch.reduce((s: number, h: any) => s + h.amount * (h.m1 || 0), 0) / amt : null;
      const act = total > 0 ? (amt / total) * 100 : 0;
      const target = key === 'invest' ? strategyTargets[c.id] ?? c.target : c.target;
      const gap = target != null ? (target / 100) * total - amt : null;
      return { ...c, target, holdings: ch, amt, pnl: cp, ret: cost > 0 && ch.length ? (cp / cost) * 100 : null, m1: ch.length ? m1 : null, act, gap };
    });
    const af = flows.filter((f) => f.account === key);
    const start = af[0]?.date;
    const days = start ? (day(asOf) - day(start)) / 864e5 : 0;
    const before = af.filter((f) => f.date < asOf).reduce((s, f) => s + f.amount, 0);
    let rate: number | null = null, rateLabel = '';
    if (days >= 365) { rate = xirr([...af.map((f) => [f.date, -f.amount] as [string, number]), [asOf, total]]); rateLabel = '年化'; }
    else if (before > 0) { rate = (pnl / before) * 100; rateLabel = `${Number(start.slice(5, 7))} 月建仓以来`; }
    const year = asOf.slice(0, 4);
    const dep = (a.deposits || []).filter((d: any) => d.date.startsWith(year)).reduce((s: number, d: any) => s + d.amount, 0);
    accts[key] = { key, ...a, hs, total, pnl, classes, rate, rateLabel, dep, year };
  }
  const invTotal = (accts.invest?.total || 0) + (accts.pension?.total || 0);
  const totalAssets = invTotal + (data.cashAssets?.amount || 0);
  const profit = (accts.invest?.pnl || 0) + (accts.pension?.pnl || 0);
  const flowSum = flows.reduce((s, f) => s + f.amount, 0);
  const myX = xirr([...flows.map((f) => [f.date, -f.amount] as [string, number]), [asOf, invTotal]]);
  const units = flows.reduce((s, f) => s + f.amount / px(f.date), 0);
  const bmVal = units * px(asOf);
  const bmX = xirr([...flows.map((f) => [f.date, -f.amount] as [string, number]), [asOf, bmVal]]);
  const series = twr(data, flows, invTotal);
  const first = flows[0]?.date;
  const base = px(first);
  const bmSeries = series.map((s) => (px(s.date) / base - 1) * 100);
  // 每年：我的（各月连乘）与沪深300（同一时段）
  const years: any[] = [];
  const ys = [...new Set(series.map((s) => s.m.slice(0, 4)))];
  ys.forEach((y) => {
    const ms = series.filter((s) => s.m.startsWith(y));
    const me = (ms.reduce((g, s) => g * (1 + s.r), 1) - 1) * 100;
    const from = first > `${Number(y) - 1}-12-31` ? first : `${Number(y) - 1}-12-31`;
    const to = asOf < `${y}-12-31` ? asOf : `${y}-12-31`;
    years.push({ y, me, bm: (px(to) / px(from) - 1) * 100, ytd: to !== `${y}-12-31` });
  });
  return { asOf, accts, totalAssets, invTotal, profit, flowSum, myX, bmVal, bmGain: bmVal - flowSum, bmX, series, bmSeries, years, first, dailyDates: new Set<string>((data.daily || []).map(([date]: Pt) => date)) };
}

/* ===== 绘图 ===== */
function nice(min: number, max: number, n: number) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).filter((s) => s >= raw)[0];
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step, t: number[] = [];
  for (let v = lo; v <= hi + step / 1e6; v += step) t.push(+v.toFixed(8));
  return { lo, hi, ticks: t };
}
const pct = (t: number) => (t > 0 ? '+' : t < 0 ? MINUS : '') + Math.abs(t) + '%';
const wan = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 10000 ? (v / 10000).toFixed(v % 10000 ? 1 : 0) + '万' : v.toLocaleString('en-US'));
let uid = 0;
function lineChart(box: HTMLElement, xs: string[], series: any[], o: any) {
  const id = 'g' + ++uid;
  box.textContent = '';
  const W = box.clientWidth, H = box.clientHeight, L = o.left || 46, R = 66, T = 14, B = 26, n = xs.length;
  if (!n) { box.appendChild(el('p', 'note', '所选区间还没有快照。')); return; }
  if (W < 120) return;
  const all: number[] = [];
  series.forEach((s) => all.push(...s.v));
  let mn = Math.min(...all), mx = Math.max(...all);
  if (o.zero) { mn = Math.min(mn, 0); mx = Math.max(mx, 0); }
  const sc = nice(mn, mx, 4);
  const times = xs.map(day);
  const X = (i: number) => n === 1 ? (W + L - R) / 2 : L + (times[i] - times[0]) / (times[n - 1] - times[0]) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * (H - T - B);
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${o.label}，${xs[0]} 至 ${xs[n - 1]}。` + series.map((s) => `${s.name}最新 ${o.fmt(s.v[n - 1])}`).join('，') + '。可用左右方向键逐点查看。' }, box);
  const mainStart = o.drawdown ? 'var(--dd-line)' : 'var(--accent)';
  const mainEnd = o.drawdown ? 'var(--dd-line-end)' : 'var(--accent-2)';
  const defs = S('defs', {}, svg);
  const lg = S('linearGradient', { id: id + 'l', gradientUnits: 'userSpaceOnUse', x1: L, x2: W - R, y1: 0, y2: 0 }, defs);
  S('stop', { offset: 0, style: 'stop-color:' + mainStart }, lg); S('stop', { offset: 1, style: 'stop-color:' + mainEnd }, lg);
  const ag = S('linearGradient', { id: id + 'a', x1: 0, x2: 0, y1: o.drawdown ? 1 : 0, y2: o.drawdown ? 0 : 1 }, defs);
  S('stop', { offset: 0, style: 'stop-color:' + mainStart + ';stop-opacity:.24' }, ag); S('stop', { offset: 1, style: 'stop-color:' + mainStart + ';stop-opacity:0' }, ag);
  sc.ticks.forEach((t) => {
    S('line', { x1: L, x2: W - R + 8, y1: Y(t), y2: Y(t), class: t === 0 && o.zero ? 'zero' : 'gl' }, svg);
    S('text', { x: L - 10, y: Y(t) + 3.5, 'text-anchor': 'end', class: 'ax' }, svg).textContent = o.tick(t);
  });
  const labelCount = Math.min(n, Math.max(2, Math.floor((W - L - R) / 90) + 1));
  const labelIndices = Array.from({ length: labelCount }, (_, i) =>
    labelCount === 1 ? 0 : Math.round(i * (n - 1) / (labelCount - 1)));
  let lastLabel = '';
  for (const i of labelIndices) {
    const date = xs[i];
    const label = o.shortDates ? date.slice(5) : date.slice(0, 7);
    if (label === lastLabel) continue;
    lastLabel = label;
    S('text', { x: X(i), y: H - 6, 'text-anchor': 'middle', class: 'ax' }, svg).textContent = label;
  }
  const ends: any[] = [];
  series.slice().reverse().forEach((s) => {
    if (n > 1) {
      const points = s.v.map((v: number, i: number) => X(i).toFixed(1) + ' ' + Y(v).toFixed(1));
      const d = 'M' + points.join(' L');
      if (s.main && o.area) {
        const baseline = Y(o.drawdown ? 0 : sc.lo);
        S('path', { d: `${d} L${X(n - 1)} ${baseline} L${X(0)} ${baseline} Z`, fill: `url(#${id}a)` }, svg);
      }
      const p = S('path', { d, class: 'ln' + (s.main ? ' main' : o.drawdown ? ' dd-benchmark' : '') }, svg);
      if (s.main) p.setAttribute('stroke', `url(#${id}l)`); else p.style.stroke = 'var(--bench)';
    }
    if (s.main && n <= 90) {
      s.v.slice(0, -1).forEach((v: number, i: number) => {
        if (o.dailyDates?.has(xs[i])) S('circle', { cx: X(i), cy: Y(v), r: 2.5, style: 'fill:' + mainEnd }, svg);
      });
    }
    if (s.main && o.drawdown) {
      const trough = s.v.indexOf(Math.min(...s.v));
      if (s.v[trough] < 0 && trough < n - 1) {
        S('circle', { cx: X(trough), cy: Y(s.v[trough]), r: 4, class: 'dd-trough' }, svg);
      }
    }
    ends.push({ s, y: Y(s.v[n - 1]) });
  });
  ends.sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 15) { const mid = (ends[k].y + ends[k - 1].y) / 2; ends[k - 1].ly = mid - 8; ends[k].ly = mid + 8; }
  ends.forEach((e) => {
    S('circle', { cx: X(n - 1), cy: e.y, r: 6, style: 'fill:var(--card-solid)' }, svg);
    S('circle', { cx: X(n - 1), cy: e.y, r: 4, style: 'fill:' + (e.s.main ? mainEnd : 'var(--bench)') }, svg);
    S('text', { x: X(n - 1) + 11, y: (e.ly ?? e.y) + 4, class: 'endlab' + (e.s.main ? '' : ' bm') }, svg).textContent = o.fmt(e.s.v[n - 1]);
  });
  const hv = S('line', { y1: T, y2: H - B, class: 'hv', visibility: 'hidden' }, svg);
  const dots = series.map((s) => { const g = S('g', { visibility: 'hidden' }, svg); S('circle', { r: 6, style: 'fill:var(--card-solid)' }, g); S('circle', { r: 4, style: 'fill:' + (s.main ? mainEnd : 'var(--bench)') }, g); return g; });
  const tip = el('div', 'tip'), td = el('div', 'd'); tip.appendChild(td);
  const trs = series.map((s) => { const r = el('div', 'row'), i = el('i'); i.style.background = s.main ? mainEnd : 'var(--bench)'; r.appendChild(i); const b = el('b'); r.appendChild(b); r.appendChild(el('span', null, s.name)); tip.appendChild(r); return b; });
  box.appendChild(tip);
  let cur = n - 1;
  const show = (i: number) => {
    cur = i; const x = X(i);
    hv.setAttribute('visibility', 'visible'); hv.setAttribute('x1', x); hv.setAttribute('x2', x);
    series.forEach((s, k) => { dots[k].setAttribute('visibility', 'visible'); dots[k].setAttribute('transform', `translate(${x},${Y(s.v[i])})`); trs[k].textContent = o.fmt(s.v[i]); });
    td.textContent = xs[i]; tip.style.opacity = '1';
    const tw = tip.offsetWidth; let left = x + 14; if (left + tw > W) left = x - tw - 14;
    tip.style.left = left + 'px'; tip.style.top = T + 'px';
  };
  const hide = () => { hv.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.style.opacity = '0'; };
  const hit = S('rect', { x: L, y: 0, width: Math.max(0, W - L - R), height: H, fill: 'transparent' }, svg);
  hit.addEventListener('pointermove', (e: PointerEvent) => { const r = svg.getBoundingClientRect(), p = (e.clientX - r.left) * (W / r.width); let i = 0; while (i + 1 < n && p > (X(i) + X(i + 1)) / 2) i++; show(i); });
  hit.addEventListener('pointerleave', hide);
  svg.addEventListener('focus', () => show(cur));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'ArrowLeft') { show(Math.max(0, cur - 1)); e.preventDefault(); } if (e.key === 'ArrowRight') { show(Math.min(n - 1, cur + 1)); e.preventDefault(); } });
}

function barPath(x: number, w: number, y0: number, y1: number, r: number) {
  const up = y1 < y0, h = Math.abs(y1 - y0); r = Math.min(r, h, w / 2);
  if (h < 0.5) return `M${x} ${y0}h${w}`;
  return up
    ? `M${x} ${y0}V${y1 + r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + r}V${y0}Z`
    : `M${x} ${y0}V${y1 - r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 - r}V${y0}Z`;
}
function yearChart(box: HTMLElement, YEARS: any[]) {
  box.textContent = '';
  const W = box.clientWidth, H = box.clientHeight, L = 42, R = 6, T = 20, B = 46, n = YEARS.length;
  if (!n || W < 50) return;
  const all = [0]; YEARS.forEach((d) => all.push(d.me, d.bm));
  const amn = Math.min(...all), amx = Math.max(...all), pad = (amx - amn) * 0.14;
  const sc = nice(amn < 0 ? amn - pad : amn, amx > 0 ? amx + pad : amx, 4);
  const Y = (v: number) => T + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * (H - T - B);
  const band = (W - L - R) / n, bw = Math.min(24, band * 0.22), gap = Math.max(16, Math.min(20, band * 0.2));
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '年度收益对比：' + YEARS.map((d) => `${d.y}${d.ytd ? '（年初至今）' : ''} 我的 ${signed(d.me, 2, '%')}，沪深300 ${signed(d.bm, 2, '%')}`).join('；') }, box);
  const g = S('linearGradient', { id: 'yrg', x1: 0, x2: 0, y1: 0, y2: 1 }, S('defs', {}, svg));
  S('stop', { offset: 0, style: 'stop-color:var(--accent-2)' }, g); S('stop', { offset: 1, style: 'stop-color:var(--accent)' }, g);
  sc.ticks.forEach((t) => {
    S('line', { x1: L, x2: W - R, y1: Y(t), y2: Y(t), class: t === 0 ? 'zero' : 'gl' }, svg);
    S('text', { x: L - 10, y: Y(t) + 3.5, 'text-anchor': 'end', class: 'ax' }, svg).textContent = pct(t);
  });
  const tip = el('div', 'tip'), td = el('div', 'd'); tip.appendChild(td);
  const rows = [['var(--accent-2)', '我的'], ['var(--bench)', '沪深300']].map((k) => { const r = el('div', 'row'), i = el('i'); i.style.background = k[0]; r.appendChild(i); const b = el('b'); r.appendChild(b); r.appendChild(el('span', null, k[1])); tip.appendChild(r); return b; });
  const diff = el('div', 'd'); tip.appendChild(diff); box.appendChild(tip);
  YEARS.forEach((d, i) => {
    const cx = L + band * (i + 0.5), x1 = cx - bw - gap / 2, x2 = cx + gap / 2;
    const grp = S('g', { class: 'yb', tabindex: 0 }, svg);
    S('rect', { x: L + band * i, y: T, width: band, height: H - T, fill: 'transparent' }, grp);
    S('path', { d: barPath(x1, bw, Y(0), Y(d.me), 4), fill: 'url(#yrg)' }, grp);
    S('path', { d: barPath(x2, bw, Y(0), Y(d.bm), 4), style: 'fill:var(--bench)' }, grp);
    const ly = [d.me, d.bm].map((v: number) => (v >= 0 ? Y(v) - 6 : Y(v) + 14));
    if ((d.me >= 0) === (d.bm >= 0) && Math.abs(ly[0] - ly[1]) < 13 && bw + gap < 36) { const far = Math.abs(d.bm) >= Math.abs(d.me) ? 1 : 0; ly[far] += d.me >= 0 ? -12 : 12; }
    [[x1, d.me], [x2, d.bm]].forEach((b, k) => { S('text', { x: b[0] + bw / 2, y: ly[k], 'text-anchor': 'middle', class: 'vlab' + (k ? ' bm' : '') }, grp).textContent = signed(b[1], 1); });
    S('text', { x: cx, y: H - 24, 'text-anchor': 'middle', class: 'ylab' }, grp).textContent = d.y + (d.ytd ? '*' : '');
    const ex = d.me - d.bm;
    S('text', { x: cx, y: H - 7, 'text-anchor': 'middle', class: 'dlab ' + (ex >= 0 ? 'win' : 'lose') }, grp).textContent = (ex >= 0 ? '跑赢 ' : '跑输 ') + Math.abs(ex).toFixed(1);
    const show = () => {
      td.textContent = d.y + (d.ytd ? ' 年初至今' : ' 年');
      rows[0].textContent = signed(d.me, 2, '%'); rows[1].textContent = signed(d.bm, 2, '%');
      diff.textContent = (ex >= 0 ? '跑赢 ' : '跑输 ') + Math.abs(ex).toFixed(2) + ' 个百分点';
      tip.style.opacity = '1'; const tw = tip.offsetWidth; let left = cx + bw + 10; if (left + tw > W) left = cx - bw - tw - 10;
      tip.style.left = Math.max(0, left) + 'px'; tip.style.top = T + 'px'; grp.classList.add('on');
    };
    const hide = () => { tip.style.opacity = '0'; grp.classList.remove('on'); };
    grp.addEventListener('pointerenter', show); grp.addEventListener('pointerleave', hide);
    grp.addEventListener('focus', show); grp.addEventListener('blur', hide);
  });
}

/* ===== 渲染 ===== */
function countUp(e: HTMLElement, to: number, dec = 0) {
  const final = to.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  if (reduce) { e.textContent = final; return; }
  let t0 = 0;
  const f = (ts: number) => { if (!t0) t0 = ts; const k = Math.min(1, (ts - t0) / 900), v = to * (1 - Math.pow(1 - k, 3)); e.textContent = k < 1 ? v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : final; if (k < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}
function big(parent: HTMLElement, v: number, dec: number, cls = 'big') {
  const d = el('div', cls); d.appendChild(el('span', 'cur', '¥')); const s = el('span'); d.appendChild(s); parent.appendChild(d); countUp(s, v, dec); return d;
}
function fact(box: HTMLElement, label: string, val: string, cls = '') {
  const d = el('div', null, label); d.appendChild(el('b', cls, val)); box.appendChild(d);
}

function renderHero(C: any, data: any) {
  $('h-asof').textContent = '截至 ' + data.asOf;
  const box = $('hero-body'); box.textContent = '';
  const h1 = el('h1', 'nw'); h1.setAttribute('aria-label', `总资产 ${fmt(C.totalAssets, 0)} 元`);
  h1.appendChild(el('span', 'cur', '¥')); const n = el('span'); h1.appendChild(n); box.appendChild(h1); countUp(n, Math.round(C.totalAssets));
  const sub = el('div', 'nw-sub');
  const item = (label: string, val: string, cls: string) => { const s = el('span', null, label); s.appendChild(el('b', cls, val)); sub.appendChild(s); };
  item('投资收益', syuan(C.profit), dir(C.profit));
  if (C.myX != null) item('年化', signed(C.myX, 1, '%'), dir(C.myX));
  if (isFinite(C.bmGain)) item('同样的钱买沪深300', syuan(C.bmGain, 0) + (C.bmX != null ? ` · 年化 ${signed(C.bmX, 1, '%')}` : ''), 'flat');
  box.appendChild(sub);
  const parts = [
    { k: 'pension', name: '养老金', v: C.accts.pension?.total || 0, c: 'var(--c1)', cls: 's1' },
    { k: 'invest', name: '理财账户', v: C.accts.invest?.total || 0, c: 'var(--c2)', cls: 's2' },
    { k: 'cash', name: '现金', v: data.cashAssets?.amount || 0, c: 'var(--c3)', cls: 's3' },
  ].filter((p) => p.v > 0);
  const tot = parts.reduce((s, p) => s + p.v, 0);
  const wrap = el('div', 'alloc3'), seg = el('div', 'seg'), leg = el('div', 'leg3');
  seg.setAttribute('role', 'img');
  seg.setAttribute('aria-label', '总资产构成：' + parts.map((p) => `${p.name} ${fmt(p.v, 0)} 元，占 ${(p.v / tot * 100).toFixed(1)}%`).join('；'));
  parts.forEach((p) => {
    const share = (p.v / tot) * 100;
    const b = el('div', p.cls); b.style.flex = `${share} 1 0`; b.tabIndex = 0; b.title = `${p.name} ${yuan(p.v)}（${share.toFixed(1)}%）`; seg.appendChild(b);
    const a = el(p.k === 'cash' ? 'span' : 'a'); if (p.k !== 'cash') a.href = `#acct-${p.k}`;
    const i = el('i'); i.style.background = p.c; a.appendChild(i); a.appendChild(document.createTextNode(p.name + ' '));
    a.appendChild(el('b', null, yuan(p.v))); a.appendChild(el('span', null, share.toFixed(1) + '%')); leg.appendChild(a);
  });
  wrap.appendChild(seg); wrap.appendChild(leg); box.appendChild(wrap);
  const toc = el('nav', 'toc'); toc.setAttribute('aria-label', '本页目录');
  [['#perf', '收益走势'], ['#acct-invest', '理财账户'], ['#acct-pension', '养老金'], ['#advice', '操作建议']].forEach(([h, t]) => { const a = el('a', null, t); a.href = h; toc.appendChild(a); });
  box.appendChild(toc);
}

type AccountMark = [string, number, number]; // date, securities value, cash

function accountPerformance(data: any, scope: string) {
  const keys = ['invest', 'pension'].filter(k => data.accounts[k] && (scope === 'all' || scope === k));
  const books = keys.map(k => {
    const book = new Map<string, AccountMark>();
    for (const point of data.accountDaily?.[k] || []) book.set(point[0], point);
    const securities = data.holdings.filter((h: any) => h.account === k).reduce((sum: number, h: any) => sum + h.amount, 0);
    book.set(data.asOf, [data.asOf, securities, data.accounts[k].cash || 0]);
    return book;
  });
  const flows = data.flows.filter((f: any) => keys.includes(f.account)).sort((a: any, b: any) => a.date.localeCompare(b.date));
  const starts = keys.map(k => flows.find((f: any) => f.account === k)?.date);
  const dates = [...new Set(books.flatMap(book => [...book.keys()]))].sort();
  const series = [];
  let previous = '', equity = 0, index = 1, flowIndex = 0;
  for (const date of dates) {
    if (books.some((book, i) => !book.has(date) && !(starts[i] && date < starts[i]))) continue;
    let securities = 0, cash = 0;
    for (const book of books) {
      const mark = book.get(date);
      if (mark) { securities += mark[1]; cash += mark[2]; }
    }
    const value = securities + cash;
    let added = 0, weighted = 0;
    while (flowIndex < flows.length && flows[flowIndex].date <= date) {
      const f = flows[flowIndex++];
      if (previous) {
        added += f.amount;
        weighted += f.amount * (day(date) - day(f.date)) / (day(date) - day(previous));
      }
    }
    const base = equity + weighted;
    const r = previous && base > 0 ? (value - equity - added) / base : 0;
    index *= 1 + r;
    series.push({date, v: securities, cash, r, cum: (index - 1) * 100});
    previous = date;
    equity = value;
  }
  const first = series[0]?.date, bmBase = first ? px(first) : NaN;
  const bmSeries = series.map(s => (px(s.date) / bmBase - 1) * 100);
  const years = [...new Set(series.map(s => s.date.slice(0, 4)))].map(y => {
    const rows = series.filter(s => s.date.startsWith(y));
    const i = series.indexOf(rows[0]);
    const from = series[Math.max(0, i - 1)].date, to = rows[rows.length - 1].date;
    return { y, me: (rows.reduce((acc, s) => acc * (1 + s.r), 1) - 1) * 100,
      bm: (px(to) / px(from) - 1) * 100, ytd: to !== y + '-12-31' };
  }).filter(y => Number.isFinite(y.bm));
  return { series, bmSeries, years, first, issues: keys.flatMap(k => data.historyDiagnostics?.[k] || []), opened: flows[0]?.date, asOf: data.asOf, dailyDates: new Set(series.map(s => s.date)) };
}

let PERF: any = null, perfBound = false;
const perfState = { mode: 'ret', range: 30 };
function drawPerf() {
  if (!PERF) return;
  const { xs, ret, val, bm, dd, bmDd, C } = PERF, last = xs.length - 1;
  const box = $('ch'), ro = $('readout'), note = $('perf-note');
  const title = $('perf-view-title');
  $('perf-main').dataset.view = perfState.mode;
  const cutoff = day(C.asOf) - (perfState.range - 1) * 864e5;
  const included = xs.flatMap((date: string, i: number) =>
    C.dailyDates.has(date) && (!perfState.range || day(date) >= cutoff) ? [i] : []);
  const cut = (values: any[]) => included.map((i: number) => values[i]);
  const ranges = cut(xs);
  const key = (box: HTMLElement, cls: string, label: string, value: string) => {
    const d = el('div');
    d.append(el('i', cls), document.createTextNode(label), el('b', null, value));
    box.appendChild(d);
  };
  const series = (my: number[], bench: number[]) => {
    const lines = [{ name: '我的', v: cut(my), main: true }];
    if (cut(bench).every(Number.isFinite)) lines.push({ name: '沪深300', v: cut(bench), main: false });
    return lines;
  };
  const shortDates = ranges.length > 0 && day(ranges.at(-1)) - day(ranges[0]) <= 182 * 864e5;
  const opts = { zero: true, left: 48, dailyDates: C.dailyDates, shortDates, fmt: (v: number) => signed(v, 1, '%'), tick: pct };
  ro.textContent = '';
  if (!ranges.length) {
    const labels: Record<string, string> = { ret: '累计收益率', val: '持仓市值', dd: '距前期最高点的回撤' };
    title.textContent = labels[perfState.mode];
    box.replaceChildren(el('p', 'note', '这个区间没有日度快照。'));
    note.textContent = '下方历史表可查看已有记录。';
    return;
  }
  if (perfState.mode === 'ret') {
    title.textContent = '累计收益率';
    key(ro, 'me', '我的', signed(ret[last], 1, '%'));
    if (Number.isFinite(bm[last])) key(ro, 'bm', '沪深300', signed(bm[last], 1, '%'));
    lineChart(box, ranges, series(ret, bm), { ...opts, label: '累计收益（时间加权）' });
    note.textContent = `账户总值含现金，外部入金、出金按到账日扣除，内部买卖不计入金。收益和沪深300 均从 ${C.first || '账户起点'} 起算。沪深300 为价格指数。`;
  } else if (perfState.mode === 'val') {
    title.textContent = '持仓市值';
    key(ro, 'me', '持仓市值', yuan(val[last]));
    lineChart(box, ranges, [{ name: '市值', v: cut(val), main: true }], { label: '持仓市值', area: true, zero: true, left: 44, dailyDates: C.dailyDates, shortDates: opts.shortDates, fmt: (v: number) => yuan(v), tick: wan });
    note.textContent = '持仓市值为所选账户各产品当日估值之和。待投资金在明细中单列，计算账户收益时计入。';
  } else {
    title.textContent = '距前期最高点的回撤';
    const visible = cut(dd) as number[];
    const min = Math.min(...visible);
    const trough = visible.indexOf(min);
    key(ro, 'me', '当前回撤', signed(dd[last], 1, '%'));
    key(ro, 'trough', '区间最深回撤', signed(min, 1, '%'));
    if (min < 0) ro.lastElementChild!.appendChild(el('small', null, ranges[trough]));
    if (Number.isFinite(bmDd[last])) key(ro, 'bm', '沪深300回撤', signed(bmDd[last], 1, '%'));
    lineChart(box, ranges, series(dd, bmDd), { ...opts, area: true, drawdown: true, label: '距前期最高点的回撤' });
    note.textContent = '回撤以百分比显示，比较当日收益净值与历史最高净值。切换区间仍沿用此前峰值。';
  }
  const lower = perfState.range ? Math.max(cutoff, day(C.opened || C.first)) : day(C.opened || C.first);
  const observed = new Set(ranges);
  const gaps: string[] = [];
  let start = '';
  for (let t = lower; t <= day(C.asOf); t += 864e5) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (!observed.has(date)) {
      if (!start) start = date;
      if (date !== C.asOf) continue;
    }
    if (start) {
      const end = observed.has(date) ? new Date(t - 864e5).toISOString().slice(0, 10) : date;
      gaps.push(start === end ? start : start + ' 至 ' + end);
      start = '';
    }
  }
  const expected = Math.round((day(C.asOf) - lower) / 864e5) + 1;
  const coverage = `已估值 ${ranges.length} / ${expected} 天。`;
  note.appendChild(el('span', 'perf-cadence',
    `${coverage} 收益基准日 ${C.first}。休市沿用最近净值。`));
  if (gaps.length) {
    const detail = el('details');
    detail.append(el('summary', null, '查看缺少估值的日期'), el('p', null, gaps.join('、')));
    const reasons: Record<string, string> = {
      'product-code': '补充基金代码', 'ambiguous-product': '核对基金份额类别',
      'share-reconciliation': '核对买卖、分红再投资或份额调整记录', 'sale-shares': '核对卖出前的份额',
      'cash-movement': '核对交易日前的现金流水', 'cash-reconciliation': '核对现金余额及进出记录',
      'awaiting-confirmation': '核对申购确认日', 'undated-position-value': '核对持仓份额或估值日',
      'execution-nav-date': '核对成交净值日期', 'amount': '核对交易金额', 'trade-type': '核对交易类型',
      'price': '核对产品历史行情',
    };
    for (const [kind, date, name, side] of C.issues) {
      detail.appendChild(el('p', null, [date, name, side, reasons[kind] || '核对实际成交日期'].filter(Boolean).join(' · ')));
    }
    note.appendChild(detail);
  }
}
function renderPerf(data: any) {
  const selector = $('perf-account') as HTMLSelectElement;
  const C = accountPerformance(data, selector.value);
  selector.onchange = () => renderPerf(data);
  const xs = C.series.map((s: any) => s.date);
  const ret = C.series.map((s: any) => s.cum), val = C.series.map((s: any) => s.v), bm = C.bmSeries;
  PERF = { xs, ret, val, bm, dd: drawdown(ret), bmDd: drawdown(bm), C };
  const box = $('ch'), yb = $('ch-yr');
  if (!perfBound) {
    perfBound = true;
    const bind = (id: string, k: 'mode' | 'range') => document.querySelectorAll<HTMLButtonElement>(`#${id} button`).forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll(`#${id} button`).forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      (perfState as any)[k] = k === 'range' ? +b.dataset.range! : b.dataset.mode; drawPerf();
    }));
    bind('mode', 'mode'); bind('range', 'range');
    let w1 = 0, w2 = 0;
    new ResizeObserver(() => { if (box.clientWidth !== w1) { w1 = box.clientWidth; drawPerf(); } }).observe(box);
    new ResizeObserver(() => { if (yb.clientWidth !== w2) { const first = !w2; w2 = yb.clientWidth; if (!first && PERF) yearChart(yb, PERF.C.years); } }).observe(yb);
  }
  drawPerf();
  yearChart(yb, C.years);
  const wins = C.years.filter((d: any) => d.me >= d.bm).length;
  $('yr-readout').textContent = '';
  const d = el('div'); d.appendChild(el('b', null, `${wins} / ${C.years.length}`)); d.appendChild(document.createTextNode('年跑赢沪深300')); $('yr-readout').appendChild(d);
  $('yr-note').textContent = `每年按时间加权计算，与沪深300 取同一时段：首年从首个可核对估值日 ${C.first || '—'} 起算，今年截至 ${C.asOf}。沪深300 为价格指数，不含分红。`;
  const tb = $('curve-table').querySelector('tbody')!; tb.textContent = '';
  for (let i = xs.length - 1; i >= 0; i--) {
    const m = xs[i];
    const tr = el('tr');
    [m, money(val[i]), money(C.series[i].cash), signed(ret[i], 2, '%'), signed(PERF.dd[i], 2, '%'), Number.isFinite(bm[i]) ? signed(bm[i], 1, '%') : '—'].forEach((t) => tr.appendChild(el('td', null, t)));
    tb.appendChild(tr);
  }
}

function renderAdvice(items: ReturnType<typeof strategyAdvice>, C: any) {
  const box = $('adv'); box.textContent = '';
  const holdings = new Map(C.accts.invest?.classes.map((c: any) => [c.id, c.act]) ?? []);
  for (const item of items) {
    const card = el('div', 'adv');
    const head = el('div', 'adv-h');
    head.append(el('b', null, item.name), el('small', null, `战略中枢 ${strategyTargets[item.id]}%`));
    const action = el('div', 'adv-act');
    action.append(el('span', null, item.target == null ? '待复核' : `策略仓位 ${item.target}%`));
    const actual = Number(holdings.get(item.id) ?? 0);
    if (C.accts.invest) action.append(el('em', null, `当前 ${actual.toFixed(1)}%`));
    const list = el('ul', 'sig');
    for (const [label, value] of item.signals) {
      const row = el('li');
      row.append(el('span', 'sl', label), el('span', 'st', value));
      list.appendChild(row);
    }
    card.append(head, action);
    if (item.signals.length) card.append(list);
    card.append(el('div', 'why', item.note));
    box.appendChild(card);
  }
}

function renderAccount(key: string, C: any, A: any) {
  const a = C.accts[key], box = $('acct-' + key);
  box.textContent = '';
  if (!a) { box.hidden = true; return; }
  const withTarget = a.classes.some((c: any) => c.target != null);
  const head = el('div', 'head'), left = el('div');
  left.appendChild(el('div', 'eb', key === 'invest' ? 'Portfolio' : 'Pension'));
  const k = el('div', 'kicker'), i = el('i'); i.style.background = `var(--c${a.color || (key === 'pension' ? 1 : 2)})`; k.appendChild(i); k.appendChild(document.createTextNode(a.name)); left.appendChild(k);
  big(left, a.total, 2); head.appendChild(left);
  const facts = el('div', 'facts');
  fact(facts, '收益', syuan(a.pnl), dir(a.pnl));
  if (a.rate != null) fact(facts, a.rateLabel, signed(a.rate, 1, '%'), dir(a.rate));
  if (a.annual) fact(facts, `${a.year} 存入`, `${fmt(a.dep, 0)} / ${fmt(a.annual, 0)}${a.dep >= a.annual ? ' ✓' : ''}`);
  head.appendChild(facts); box.appendChild(head);

  // 分组持仓表
  const advBy: Record<string, any> = {};
  if (key === 'invest') for (const d of A) advBy[d.id] = d;
  const scale = withTarget ? 50 : 100;
  const gt = el('div', 'gt'); gt.setAttribute('role', 'table'); gt.setAttribute('aria-label', a.name + '持仓');
  const hd = el('div', 'row hd'); hd.setAttribute('role', 'row');
  ['资产', withTarget ? '占比 · 目标' : '占比', '金额', '收益', '收益率', '近 1 月', '建议'].forEach((h, i) => { const c = el('div', i >= 2 && i <= 5 ? 'r' : i === 6 ? 'c-act' : '', h); c.setAttribute('role', 'columnheader'); hd.appendChild(c); });
  gt.appendChild(hd);
  const row = (o: any) => {
    const r = el('div', 'row ' + o.t); r.setAttribute('role', 'row');
    const nm = el('div', 'c-name');
    if (o.t === 'sub') nm.textContent = o.n; else { nm.appendChild(el('b', null, o.n)); if (o.s) nm.appendChild(el('small', null, o.s)); }
    r.appendChild(nm);
    const bc = el('div', 'c-bar' + (o.act == null ? ' nil' : ''));
    if (o.act != null) {
      const bar = el('div', 'bar'); bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${o.n} 占 ${o.act.toFixed(1)}%` + (o.tgt != null ? `，目标 ${o.tgt}%` : ''));
      if (o.act > 0) { const f = el('i', o.cash ? 'cash' : null); f.style.width = Math.min(100, (o.act / scale) * 100) + '%'; bar.appendChild(f); }
      if (o.tgt) { const t = el('b'); t.style.left = (o.tgt / scale) * 100 + '%'; bar.appendChild(t); }
      bc.appendChild(bar);
      const cap = el('div', 'bcap'); cap.appendChild(el('em', null, o.act.toFixed(1) + '%')); cap.appendChild(el('span', null, o.tgt != null ? `目标 ${o.tgt}%` : '')); bc.appendChild(cap);
    }
    r.appendChild(bc);
    ([['amt', '金额', o.amt, (v: number) => money(v), false], ['pnl', '收益', o.pnl, (v: number) => signed(v), true], ['ret', '收益率', o.ret, (v: number) => signed(v, 2, '%'), true], ['m1', '近 1 月', o.m1, (v: number) => signed(v, 2, '%'), true]] as any[]).forEach((c) => {
      const cell = el('div', `r c-${c[0]}` + (c[2] == null ? ' nil' : '') + (c[4] && c[2] != null ? ' ' + dir(c[2]) : ''));
      cell.setAttribute('data-l', c[1]); cell.setAttribute('role', 'cell');
      if (c[2] != null) cell.appendChild(document.createTextNode(c[3](c[2])));
      r.appendChild(cell);
    });
    const act = el('div', 'c-act' + (o.pill ? '' : ' nil'));
    if (o.gap) act.appendChild(el('div', 'g', o.gap));
    if (o.pill) act.appendChild(el('span', 'pill' + (o.go ? ' go' : ''), o.pill));
    r.appendChild(act); gt.appendChild(r);
  };
  a.classes.filter((c: any) => !c.hidden).forEach((c: any) => {
    const d = advBy[c.id];
    const gapTxt = c.target == null ? '' : Math.abs(c.gap) < a.total * 0.02 ? '已达标' : c.gap > 0 ? `差 ¥${fmt(c.gap, 0)}` : `超 ¥${fmt(-c.gap, 0)}`;
    row({ t: 'cls', n: c.name, s: c.note, act: c.act, tgt: c.target, amt: c.holdings.length ? c.amt : null, pnl: c.holdings.length ? c.pnl : null, ret: c.ret, m1: c.m1, gap: gapTxt, pill: d ? d.target == null ? '待复核' : `策略 ${d.target}%` : c.holdings.length ? '持有' : '', go: d?.target != null && d.target > c.act });
    if (c.holdings.length > 1) c.holdings.forEach((h: any) => row({ t: 'sub', n: h.name, amt: h.amount, pnl: h.pnl, ret: h.ret, m1: h.m1 }));
  });
  if (a.cash) {
    let pill = '待投', go = false;
    row({ t: 'cls', cash: true, n: a.cashName || '待投现金', s: a.cashNote, act: (a.cash / a.total) * 100, amt: a.cash, pill, go });
  }
  (a.extra || []).forEach((x: any) => row({ t: 'fee', n: x.name, s: x.note, pnl: x.pnl }));
  row({ t: 'total', n: '合计', amt: a.total, pnl: a.pnl });
  box.appendChild(gt);
  const keys = el('div', 'gkeys');
  const kk = (cls: string, t: string) => { const s = el('span'); s.appendChild(el('i', cls)); s.appendChild(document.createTextNode(t)); keys.appendChild(s); };
  kk('k1', withTarget ? '当前占比（占账户总值）' : '占账户总值'); if (withTarget) kk('k2', '目标'); kk('k3', '现金');
  keys.appendChild(el('span', null, '产品收益率 = 持有收益 ÷ 成本；近 1 月按你的持仓算，买入不满 1 月的就是买入以来；账户收益看右上角'));
  box.appendChild(keys);
  // 折叠：历年收益与交易记录
  const trades = a.trades || [];
  if (trades.length || a.yearly) {
    const det = el('details', 'more');
    det.appendChild(el('summary', null, (a.yearly ? '历年收益与' : '') + `交易记录（${trades.length} 条）`));
    const inner = el('div', 'more-in' + (a.yearly ? ' more-grid' : ''));
    if (a.yearly) {
      const w = el('div'); w.appendChild(el('div', 'sub-h', '历年收益'));
      const t = el('table', 'yr'), th = el('thead'), tr = el('tr'); tr.appendChild(el('th', null, '产品'));
      a.yearly.cols.forEach((c: string) => tr.appendChild(el('th', null, c))); th.appendChild(tr); t.appendChild(th);
      const tb = el('tbody');
      a.yearly.rows.forEach((r: any[]) => { const tr2 = el('tr'); tr2.appendChild(el('td', null, r[0])); r.slice(1).forEach((v) => tr2.appendChild(el('td', v == null ? 'muted' : dir(v), v == null ? '—' : signed(v, 2, '%')))); tb.appendChild(tr2); });
      t.appendChild(tb); w.appendChild(t); inner.appendChild(w);
    }
    const w2 = el('div'); if (a.yearly) w2.appendChild(el('div', 'sub-h', '交易记录'));
    const t2 = el('table', 'trades'), th2 = el('thead'), tr3 = el('tr');
    ['日期', '标的', '买卖', '金额'].forEach((h) => tr3.appendChild(el('th', null, h))); th2.appendChild(tr3); t2.appendChild(th2);
    const tb2 = el('tbody');
    trades.forEach((x: any) => {
      const tr4 = el('tr', x.muted ? 'gone' : null); tr4.appendChild(el('td', null, x.date));
      const nm = el('td', null, x.name); if (x.note) nm.appendChild(el('small', null, x.note)); tr4.appendChild(nm);
      tr4.appendChild(el('td', null, x.side || '')); tr4.appendChild(el('td', null, x.amount)); tb2.appendChild(tr4);
    });
    t2.appendChild(tb2); w2.appendChild(t2); inner.appendChild(w2); det.appendChild(inner); box.appendChild(det);
  }
}

let lit = false;
function spotlight() {
  if (lit) return; lit = true;
  document.querySelectorAll<HTMLElement>('#app .card').forEach((c) => {
    c.addEventListener('pointermove', (e) => { const r = c.getBoundingClientRect(); c.style.setProperty('--mx', e.clientX - r.left + 'px'); c.style.setProperty('--my', e.clientY - r.top + 'px'); });
    c.addEventListener('pointerleave', () => { c.style.setProperty('--mx', '-999px'); c.style.setProperty('--my', '-999px'); });
  });
}

function render(data: any, meta: any) {
  const C = compute(data);
  const now = new Date(Date.now() + 8 * 3600000).toISOString();
  const A = strategyAdvice(PUB, now.slice(0, 10), now.slice(11, 16) >= '15:00');
  $('gate').hidden = true; $('app').hidden = false;
  ledgerData = data;
  ledgerVersion = meta.id;
  updateLedgerForm();
  renderHero(C, data);
  renderPerf(data);
  renderAdvice(A, C);
  renderAccount('invest', C, A);
  renderAccount('pension', C, A);
  spotlight();
  $('tb-info').textContent = `数据截至 ${data.asOf}` + (meta?.uploadedAt ? ` · 上传于 ${meta.uploadedAt.slice(0, 16)}（UTC）` : '') + (data.source ? ` · ${data.source}` : '');
  // 页面数据会被粒子层读取位置，渲染完通知一次尺寸变化
  window.dispatchEvent(new Event('resize'));
}

/* ===== 登录与导入 ===== */
function gate(state: 'login' | 'empty' | 'off' | 'error', text?: string) {
  $('app').hidden = true; $('gate').hidden = false;
  const form = $('login-form'), imp = $('import-box');
  form.hidden = state !== 'login'; imp.hidden = state !== 'empty';
  $('gate-title').textContent = { login: '输入口令', empty: '导入数据', off: '私人页还没开启', error: '出错了' }[state];
  $('gate-text').textContent = text || { login: '这一页只有你能看。口令只在服务器上校验，登录后 7 天内不用再输。', empty: '已经登录。', off: '需要先在 Cloudflare 里设置口令（ME_PASSWORD），再重新部署一次。', error: '请稍后刷新重试。' }[state];
  if (state === 'login') setTimeout(() => ($('pw') as HTMLInputElement).focus(), 50);
}
async function load() {
  let r: Response;
  try { r = await fetch('/api/me/data', { credentials: 'same-origin', cache: 'no-store' }); } catch { return gate('error', '网络不通，请稍后刷新。'); }
  if (r.status === 401) return gate('login');
  if (r.status === 503) return gate('off');
  if (!r.ok) return gate('error', `服务器返回 ${r.status}`);
  const j = await r.json();
  if (!j.data) return gate('empty');
  try { render(j.data, j); } catch (e) { console.error(e); gate('error', '数据格式有问题：' + (e as Error).message); }
}
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('pw') as HTMLInputElement, btn = $('login-btn') as HTMLButtonElement, msg = $('login-msg');
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '校验中…';
  try {
    const r = await fetch('/api/me/login', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { msg.className = 'msg err'; msg.textContent = j.error || '登录失败'; return; }
    pw.value = ''; msg.textContent = ''; await load();
  } catch { msg.className = 'msg err'; msg.textContent = '网络不通'; } finally { btn.disabled = false; }
});
async function upload(file: File, msg: HTMLElement) {
  msg.className = 'msg'; msg.textContent = '上传中…';
  let text = '';
  try { text = await file.text(); JSON.parse(text); } catch { msg.className = 'msg err'; msg.textContent = '这不是合法的 JSON 文件'; return; }
  const r = await fetch('/api/me/data', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...(ledgerVersion ? { 'if-match': `"${ledgerVersion}"` } : {}) }, body: text });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { msg.className = 'msg err'; msg.textContent = j.error || `上传失败（${r.status}）`; if (r.status === 401) gate('login'); return; }
  msg.className = 'msg ok'; msg.textContent = `已导入 ${j.asOf} 的数据`;
  await load();
}
$('file-first').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) upload(f, $('first-msg')); });
$('file-update').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) upload(f, $('tb-msg')); (e.target as HTMLInputElement).value = ''; });
$('logout').addEventListener('click', async () => { await fetch('/api/me/login', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); location.reload(); });

const ledgerForm = $('ledger-form') as HTMLFormElement;
const ledgerFields = ledgerForm.elements;
let ledgerData: any = null;
let ledgerVersion: number | null = null;
let entryId: string | null = null;

function ledgerField(name: string) {
  return ledgerFields.namedItem(name) as HTMLInputElement | HTMLSelectElement;
}

function updateLedgerForm() {
  if (!ledgerData) return;
  const kind = ledgerField('kind').value;
  const account = ledgerField('account') as HTMLSelectElement;
  Array.from(account.options).forEach((option) => { option.disabled = !ledgerData.accounts[option.value]; });
  if (!ledgerData.accounts[account.value]) account.value = Array.from(account.options).find((o) => !o.disabled)?.value || '';
  const product = ledgerField('product') as HTMLSelectElement;
  const selected = product.value;
  const holdings = ledgerData.holdings.filter((h: any) =>
    h.account === account.value && /^\d{6}$/.test(h.code) && Number.isFinite(h.units) && !h.pending && !h.proxy &&
    (kind !== 'sell' || h.units > 0) &&
    ledgerData.holdings.filter((other: any) => other.account === h.account && other.code === h.code).length === 1);
  product.replaceChildren(new Option(kind === 'sell' && !holdings.length ? '没有可卖出的基金' : '请选择基金', ''),
    ...holdings.map((h: any) => new Option(`${h.name} · ${h.code}`, h.code)));
  if (kind === 'buy') product.add(new Option('新增基金持仓', 'new'));
  if (Array.from(product.options).some((o) => o.value === selected)) product.value = selected;
  const category = ledgerField('classId') as HTMLSelectElement;
  const prevCategory = category.value;
  const classes = ledgerData.accounts[account.value]?.classes || [];
  category.replaceChildren(new Option('请选择分类', ''),
    ...classes.filter((c: any) => !c.hidden).map((c: any) => new Option(c.name, c.id)));
  if (Array.from(category.options).some((o) => o.value === prevCategory)) category.value = prevCategory;
  const show = (label: HTMLElement, visible: boolean) => {
    label.hidden = !visible;
    const field = label.querySelector<HTMLInputElement | HTMLSelectElement>('input, select')!;
    field.disabled = !visible;
    field.required = visible;
  };
  show($('ledger-product'), kind !== 'deposit');
  show($('ledger-units'), kind !== 'deposit');
  show($('ledger-nav'), kind === 'buy');
  document.querySelectorAll<HTMLElement>('[data-ledger-new]').forEach((label) => show(label, kind === 'buy' && product.value === 'new'));
  $('ledger-amount-label').textContent = kind === 'sell' ? '实际到账金额（元）' : kind === 'buy' ? '实际扣款金额（元）' : '入金金额（元）';
  const date = ledgerField('date') as HTMLInputElement;
  date.min = ledgerData.asOf;
  date.max = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (!date.value || date.value < date.min) date.value = date.max;
}

ledgerForm.addEventListener('input', () => { entryId = null; });
ledgerForm.addEventListener('change', updateLedgerForm);
ledgerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ledgerVersion) return;
  const button = ledgerForm.querySelector<HTMLButtonElement>('button')!;
  const message = $('ledger-msg');
  const form = new FormData(ledgerForm);
  const product = form.get('product');
  entryId ||= crypto.randomUUID();
  const entry = {
    entryId,
    kind: form.get('kind'), account: form.get('account'), date: form.get('date'),
    amount: Number(form.get('amount')), units: Number(form.get('units')), nav: Number(form.get('nav')),
    code: product === 'new' ? form.get('code') : product, name: form.get('productName'), classId: form.get('classId'),
  };
  const fields = Array.from(ledgerForm.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:not(:disabled), select:not(:disabled)'));
  button.disabled = true;
  fields.forEach((field) => { field.disabled = true; });
  message.className = 'msg';
  message.textContent = '保存中…';
  try {
    const response = await fetch('/api/me/data', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'if-match': `"${ledgerVersion}"` },
      body: JSON.stringify(entry),
    });
    const result = await response.json();
    if (!response.ok) {
      message.className = 'msg err';
      message.textContent = (response.status === 409 && result.error === 'snapshot changed')
        ? '账本刚有更新，请核对后再提交。' : result.error || '保存失败';
      if (response.status === 409) await load();
      if (response.status === 401) gate('login');
      return;
    }
    entryId = null;
    ledgerField('amount').value = '';
    ledgerField('units').value = '';
    ledgerField('nav').value = '';
    message.className = 'msg ok';
    message.textContent = '已记账';
    await load();
  } catch {
    message.className = 'msg err';
    message.textContent = '暂未收到保存结果，可直接重试。';
  } finally {
    button.disabled = false;
    fields.forEach((field) => { field.disabled = false; });
    updateLedgerForm();
  }
});

load();

