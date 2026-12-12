import { combine, annualBudget, annualDeposits, displayedTrades } from './me-allocation.mjs';

// 私人资产页：登录、导入数据、计算收益、绘图。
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
    const af = flows.filter((f) => f.account === key);
    const start = af[0]?.date;
    const days = start ? (day(asOf) - day(start)) / 864e5 : 0;
    const before = af.filter((f) => f.date < asOf).reduce((s, f) => s + f.amount, 0);
    let rate: number | null = null, rateLabel = '';
    if (days >= 365) { rate = xirr([...af.map((f) => [f.date, -f.amount] as [string, number]), [asOf, total]]); rateLabel = '年化'; }
    else if (before > 0) { rate = (pnl / before) * 100; rateLabel = `${Number(start.slice(5, 7))} 月建仓以来`; }
    const year = asOf.slice(0, 4);
    const dep = (a.deposits || []).filter((d: any) => d.date.startsWith(year)).reduce((s: number, d: any) => s + d.amount, 0);
    accts[key] = { key, ...a, hs, total, pnl, rate, rateLabel, dep, year };
  }
  const invTotal = (accts.invest?.total || 0) + (accts.pension?.total || 0);
  const totalAssets = invTotal;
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
  const h1 = el('h1', 'nw'); h1.setAttribute('aria-label', `两账户总值 ${fmt(C.totalAssets, 2)} 元`);
  h1.appendChild(el('span', 'cur', '¥')); const n = el('span'); h1.appendChild(n); box.appendChild(h1); countUp(n, C.totalAssets, 2);
  const sub = el('div', 'nw-sub');
  const item = (label: string, val: string, cls: string) => { const s = el('span', null, label); s.appendChild(el('b', cls, val)); sub.appendChild(s); };
  item('投资收益', syuan(C.profit), dir(C.profit));
  if (C.myX != null) item('年化', signed(C.myX, 1, '%'), dir(C.myX));
  if (isFinite(C.bmGain)) item('同样的钱买沪深300', syuan(C.bmGain, 0) + (C.bmX != null ? ` · 年化 ${signed(C.bmX, 1, '%')}` : ''), 'flat');
  if (data.cashAssets?.amount) item('账户外现金（另计）', yuan(data.cashAssets.amount,2),'flat');
  box.appendChild(sub);
  const parts = [
    { k: 'pension', name: '养老金', v: C.accts.pension?.total || 0, c: 'var(--c1)', cls: 's1' },
    { k: 'invest', name: '理财账户', v: C.accts.invest?.total || 0, c: 'var(--c2)', cls: 's2' },
  ].filter((p) => p.v > 0);
  const tot = parts.reduce((s, p) => s + p.v, 0);
  const wrap = el('div', 'alloc3'), seg = el('div', 'seg'), leg = el('div', 'leg3');
  seg.setAttribute('role', 'img');
  seg.setAttribute('aria-label', '总资产构成：' + parts.map((p) => `${p.name} ${fmt(p.v, 0)} 元，占 ${(p.v / tot * 100).toFixed(1)}%`).join('；'));
  parts.forEach((p) => {
    const share = (p.v / tot) * 100;
    const b = el('div', p.cls); b.style.flex = `${share} 1 0`; b.tabIndex = 0; b.title = `${p.name} ${yuan(p.v,2)}（${share.toFixed(1)}%）`; seg.appendChild(b);
    const a = el(p.k === 'cash' ? 'span' : 'a'); if (p.k !== 'cash') a.href = '#acct-invest';
    const i = el('i'); i.style.background = p.c; a.appendChild(i); a.appendChild(document.createTextNode(p.name + ' '));
    a.appendChild(el('b', null, yuan(p.v))); a.appendChild(el('span', null, share.toFixed(1) + '%')); leg.appendChild(a);
  });
  wrap.appendChild(seg); wrap.appendChild(leg); box.appendChild(wrap);
  const toc = el('nav', 'toc'); toc.setAttribute('aria-label', '本页目录');
  [['#perf', '收益走势'], ['#acct-invest', '合并持仓'], ['#weekly', '本周建议']].forEach(([h, t]) => { const a = el('a', null, t); a.href = h; toc.appendChild(a); });
  box.appendChild(toc);
}

type AccountMark = [string, number, number]; // date, securities value, cash

function accountPerformance(data: any) {
  const keys = ['invest', 'pension'].filter(k => data.accounts[k]);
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
    series.push({date, v: value, cash, r, cum: (index - 1) * 100});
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
  ro.textContent = ''; note.replaceChildren();
  if (!ranges.length) {
    const labels: Record<string, string> = { ret: '累计收益率', val: '账户总值', dd: '距前期最高点的回撤' };
    title.textContent = labels[perfState.mode];
    box.replaceChildren(el('p', 'note', '这个区间没有日度快照。'));
    return;
  }
  if (perfState.mode === 'ret') {
    title.textContent = '累计收益率';
    key(ro, 'me', '我的', signed(ret[last], 1, '%'));
    if (Number.isFinite(bm[last])) key(ro, 'bm', '沪深300', signed(bm[last], 1, '%'));
    lineChart(box, ranges, series(ret, bm), { ...opts, label: '累计收益（时间加权）' });
  } else if (perfState.mode === 'val') {
    title.textContent = '账户总值';
    key(ro, 'me', '账户总值', yuan(val[last],2));
    lineChart(box, ranges, [{ name: '市值', v: cut(val), main: true }], { label: '账户总值', area: true, zero: true, left: 44, dailyDates: C.dailyDates, shortDates: opts.shortDates, fmt: (v: number) => yuan(v,2), tick: wan });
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
  const C = accountPerformance(data);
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
  const tb = $('curve-table').querySelector('tbody')!; tb.textContent = '';
  for (let i = xs.length - 1; i >= 0; i--) {
    const m = xs[i];
    const tr = el('tr');
    [m, money(val[i]), money(C.series[i].cash), signed(ret[i], 2, '%'), signed(PERF.dd[i], 2, '%'), Number.isFinite(bm[i]) ? signed(bm[i], 1, '%') : '—'].forEach((t) => tr.appendChild(el('td', null, t)));
    tb.appendChild(tr);
  }
}

function renderWeekly(report: any) {
  const box=$('weekly');
  box.replaceChildren();
  const head=el('div','head');
  head.append(el('h2',null,'本周投资建议'),el('time','week-date',report?.issue||''));
  box.append(head);
  if (!report?.items?.length) {box.append(el('p','note','等待本周数据'));return;}
  const expired=Date.now()>=Date.parse(report.issue)+7*864e5;
  const grid=el('table','week-list'),thead=el('thead'),tbody=el('tbody'),header=el('tr');
  grid.setAttribute('aria-label','本周投资建议');
  for (const label of ['类别','指标','建议','持仓 → 目标']) header.append(el('th',null,label));
  thead.append(header); grid.append(thead,tbody);
  const fmtShare=(v:number|null)=>v==null?'—':Number(v.toFixed(1))+'%';
  for(const i of report.items) {
    const gap=i.target==null||i.actual==null?null:i.target-i.actual;
    const action=expired?'已过期':gap==null?'待复核':i.target===0?(i.actual>0?'停买':'不配'):
      i.id==='gold'&&gap>0?'分季建仓':i.breach||report.annual?(gap>0.05?'补足':gap<-.05?'减配':'维持'):'维持';
    const signal=({
      'cn-stock':i.signal.replace('周五 ','').replace('五年分位','分位')+(i.target===0?' · ≤30% 建半仓':i.target!=null?' · T+2':''),
      'cn-bond':i.signal.replace('10 年期','国债 10Y'),
      'us-stock':i.signal,
      gold:'每季 3.75% · 共四季',
      btc:i.target===0?i.signal.replace(/ 至 .*/,' 起'):i.signal,
      'us-bond':i.signal.replace('10 年期','美债 10Y')+' · ≥5.15% 复评',
      cash:'美股待命资金'
    } as Record<string,string>)[i.id]||i.signal;
    const line=el('tr');
    const asset=el('th',null,i.id==='cash'?'现金':i.name);
    asset.scope='row';
    const actionCell=el('td','week-action');
    actionCell.append(el('span',i.breach&&!expired?'review':'',action));
    line.append(asset,el('td','week-info',signal),actionCell,
      el('td','week-weight',fmtShare(i.actual)+' → '+fmtShare(i.target)));
    tbody.append(line);
  }
  box.append(grid);
}

function renderAccount(data: any, C: any) {
  const a = combine(data), box = $('acct-invest');
  const deposits=annualDeposits(data), year=data.asOf.slice(0,4);
  Object.assign(a,{rate:C.myX,rateLabel:'年化'});
  box.textContent = '';
  if (!a) { box.hidden = true; return; }
  const withTarget = a.classes.some((c: any) => c.target != null);
  const head = el('div', 'head'), left = el('div');
  left.append(el('h2',null,a.name));
  big(left, a.total, 2); head.appendChild(left);
  const facts = el('div', 'facts');
  fact(facts, '收益', syuan(a.pnl), dir(a.pnl));
  if (a.rate != null) fact(facts, a.rateLabel, signed(a.rate, 1, '%'), dir(a.rate));
  const amountText=(n:number)=>money(n,Number.isInteger(n)?0:2);
  fact(facts,year+' 投入 / 预算（元）',amountText(deposits[year]||0)+' / '+amountText(annualBudget));
  head.appendChild(facts); box.appendChild(head);

  // 分组持仓表
  const scale = Math.max(50, ...a.classes.map((g:any)=>g.act));
  const years=PERF.C.years.map((y:any)=>y.y).reverse();
  const gt = el('div', 'gt'); gt.style.setProperty('--years',String(years.length)); gt.setAttribute('role', 'table'); gt.setAttribute('aria-label', a.name + '持仓');
  const hd = el('div', 'row hd'); hd.setAttribute('role', 'row');
  ['资产', withTarget ? '占比 · 长期目标' : '占比', '金额', '收益', '收益率', '近 1 月', ...years].forEach((h, i) => { const c = el('div', i >= 2 ? 'r' : '', h); c.setAttribute('role', 'columnheader'); hd.appendChild(c); });
  gt.appendChild(hd);
  const row = (o: any) => {
    const r = el('div', 'row ' + o.t); r.setAttribute('role', 'row');
    const nm = el('div', 'c-name');
    if (o.t === 'sub') { const wrap=el('div'); wrap.append(el('div',null,o.n),el('small',null,o.s)); nm.append(wrap); } else { nm.appendChild(el('b', null, o.n)); if (o.s) nm.appendChild(el('small', null, o.s)); }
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
    years.forEach((y:string)=>{
      const val=o.years?.[y];
      const cell=el('div','r annual-cell '+(val==null?'muted':dir(val)),val==null?'—':signed(val,2,'%'));
      cell.setAttribute('data-l',y);cell.setAttribute('role','cell');r.append(cell);
    });
    gt.appendChild(r);
    return r;
  };
  a.classes.filter((c: any) => !c.hidden).forEach((c: any) => {
    const hasBtcUnits = c.id === 'btc' && c.holdings.length > 0 &&
      c.holdings.every((h: any) => Number.isFinite(h.units));
    const note = hasBtcUnits
      ? `BTC · ${c.holdings.reduce((total: number, h: any) => total + h.units, 0).toLocaleString('en-US', { maximumFractionDigits: 8 })} 枚`
      : c.note;
    const main = row({ t:'cls', n:c.name, s:note, cash:c.id==='cash', act:c.act, tgt:c.target, amt:c.amt, pnl:c.holdings.length?c.pnl:null, ret:c.ret, m1:c.m1, years:c.years });
    if (!c.holdings.length) return;
    const button=el('button','holding-toggle',c.name);
    button.type='button';
    button.setAttribute('aria-expanded','false');
    main.querySelector('.c-name b').replaceWith(button);
    const children = c.holdings.map((h:any)=>{
      const detail=h.source+(h.ratio<1?' · '+(h.ratio*100).toFixed(2)+'%':'');
      const child=row({t:'sub',n:h.name,s:detail,amt:h.amount,pnl:h.pnl,ret:h.ret,m1:h.m1,years:h.years});
      child.hidden=true;
      return child;
    });
    button.addEventListener('click',()=>{
      const open=button.getAttribute('aria-expanded')!=='true';
      button.setAttribute('aria-expanded',String(open));
      children.forEach((child:HTMLElement)=>child.hidden=!open);
    });
  });
  (a.extra || []).forEach((x: any) => row({ t: 'fee', n: x.name, s: x.note, pnl: x.pnl }));
  row({ t: 'total', n: '合计', amt: a.total, pnl: a.pnl, years:Object.fromEntries(PERF.C.years.map((y:any)=>[y.y,y.me])) });
  const scroll=el('div','allocation-scroll'); scroll.append(gt);box.append(scroll);
  const info=el('details','basis');
  info.append(el('summary',null,'计算口径'),el('p',null,'基金按披露持仓估算，现金占比超过 5% 才单列。拆分收益优先按底层标的计算，缺少行情时参考同类指数或货基，剩余盈亏归主仓。总收益率按累计盈亏与投入成本计算，各年按持有期间的日收益连乘。'));
  box.append(info);
  const closed=data.attribution?.closed||[];
  if(closed.length) {
    const section=el('section','closed-products'), wrap=el('div','dwrap');
    section.append(el('h3',null,'已清仓'));
    const cols=[...new Set<string>(closed.flatMap((x:any)=>Object.keys(x.years)))].sort().reverse();
    const table=el('table','closed-table'),thead=el('thead'),hdr=el('tr'),tbody=el('tbody');
    for(const label of ['产品','持有期','收益（元）','总收益率',...cols]) hdr.append(el('th',null,label));
    thead.append(hdr);
    for(const x of closed) {
      const tr=el('tr');
      const product=el('th',null,x.name);
      product.scope='row';product.title=x.source;
      tr.append(product,el('td','period',x.from+' – '+x.to),el('td',dir(x.gain),signed(x.gain)));
      for(const r of [x.ret,...cols.map(y=>x.years[y])])
        tr.append(el('td',r==null?'':dir(r),r==null?'—':signed(r,2,'%')));
      tbody.append(tr);
    }
    table.append(thead,tbody);wrap.append(table);section.append(wrap);box.append(section);
  }
  if(data.attribution?.status!=='OK'||data.attribution?.date!==data.asOf||data.attribution?.schema!==3) box.append(el('p','note','部分数据尚未完成对账，请以账户明细为准。'));
  const trades=displayedTrades(a.trades);
  if(trades.length) {
    const det=el('details','more'), body=el('div','more-in dwrap');
    const orders=trades.filter((t:any)=>['买入','卖出'].includes(t.side));
    const amount=(v:any)=>{const [n,k='1']=String(v).replace(/[,，元¥￥\s]/g,'').split(/[xX×]/);return Math.abs(Number(n)*Number(k))};
    const sum=(side:string)=>orders.filter((x:any)=>x.side===side).reduce((n:number,t:any)=>n+amount(t.amount),0);
    det.append(el('summary',null,'历史交易 · '+orders.length+' 笔成交'));
    const summary=el('div','trade-summary');
    for(const side of ['买入','卖出']) if(Number.isFinite(sum(side))) summary.append(el('span',null,side+' '+yuan(sum(side),2)));
    const annual=el('div','funding-years');
    for(const y of years) annual.append(el('span',null,y+' 投入 ¥'+amountText(deposits[y]||0)));
    const table=el('table','trades'), hd=el('thead'), hr=el('tr'), tb=el('tbody');
    ['日期','账户','标的','类型','金额（元）'].forEach(t=>hr.append(el('th',null,t)));
    hd.append(hr);
    for(const x of trades) {
      const tr=el('tr');
      const name=String(x.name||'账户现金').replace(/\s*·.*$/,'').replace(/（(?:两笔|第.+单)）/,'').replace(/^黄金9999.*$/,'华夏黄金 ETF');
      [x.date,x.source,name,x.side,Number.isFinite(amount(x.amount))?money(amount(x.amount)):x.amount].forEach(v=>tr.append(el('td',null,v)));
      tb.append(tr);
    }
    table.append(hd,tb); body.append(table); det.append(annual,summary,body); box.append(det);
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

let snapshotVersion: number | null = null;

function render(data: any, meta: any) {
  const C = compute(data);
  $('gate').hidden = true; $('app').hidden = false;
  snapshotVersion = meta.id;
  renderHero(C, data);
  renderPerf(data);
  renderAccount(data, C);
  renderWeekly(data.weeklyReview);
  spotlight();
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
  const r = await fetch('/api/me/data', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', ...(snapshotVersion ? { 'if-match': `"${snapshotVersion}"` } : {}) }, body: text });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { msg.className = 'msg err'; msg.textContent = j.error || `上传失败（${r.status}）`; if (r.status === 401) gate('login'); return; }
  msg.className = 'msg ok'; msg.textContent = `已导入 ${j.asOf} 的数据`;
  await load();
}
$('file-first').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) upload(f, $('first-msg')); });
$('file-update').addEventListener('change', (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) upload(f, $('tb-msg')); (e.target as HTMLInputElement).value = ''; });
$('logout').addEventListener('click', async () => { await fetch('/api/me/login', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); location.reload(); });

load();

