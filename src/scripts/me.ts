import theory from '../data/theory.json';
import {dailyWindow} from './daily-window.mjs';
import {landing,review,cnStep,names,budgets, ids as strategyIds} from './strategy.mjs';
import { combine, keyFor, labels, annualBudget, annualDeposits, displayedTrades } from './me-allocation.mjs';

// 私人资产页：登录、导入数据、计算收益、绘图。
// 所有文字都用 textContent 写入；个人数据只来自 /api/me/data（需要登录），不在页面源码里。

type Pt = [string, number];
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
  if (!Number.isFinite(v)) return "—"; if (Math.abs(v) < Math.pow(10, -d) / 2) return (0).toFixed(d) + suf;
  return (v > 0 ? '+' : MINUS) + fmt(v, d) + suf;
}
const yuan = (v: number, d = 0) => (v < 0 ? MINUS : '') + '¥' + fmt(v, d);
const syuan = (v: number, d = 2) => (v > 0 ? '+' : v < 0 ? MINUS : '') + '¥' + fmt(v, d);
const dir = (v: number | null | undefined) => (v == null ? '' : Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down');
const day = (s: string) => Date.parse(s + 'T00:00:00Z');
/* ===== 行情 ===== */
let CSI: Pt[] = [];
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
  const flows = data.flows.filter((f:any)=>['invest','pension'].includes(f.account)&&data.accounts[f.account]&&f.date<=asOf).sort((a, b) => (a.date < b.date ? -1 : 1));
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
  const bookProfit = (accts.invest?.pnl || 0) + (accts.pension?.pnl || 0);
  const flowSum = flows.reduce((s, f) => s + f.amount, 0);
  const profit=invTotal-flowSum;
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
  return { asOf, bookProfit, accts, totalAssets, invTotal, profit, flowSum, myX, bmVal, bmGain: bmVal - flowSum, bmX, series, bmSeries, years, first, dailyDates: new Set<string>((data.daily || []).map(([date]: Pt) => date)) };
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
  if(o.model)all.push(...o.model.map((p:any)=>p.value));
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
  let lastLabel = '', labelX=-100;
  for (const i of labelIndices) {
    const date = xs[i];
    const label = o.shortDates ? date.slice(5) : date.slice(0, 7);
    if (label === lastLabel || X(i)-labelX<54 || (i<n-1 && X(n-1)-X(i)<54)) continue;
    labelX=X(i);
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
      if (s.main) p.setAttribute('stroke', `url(#${id}l)`); else p.style.stroke = s.color || 'var(--bench)';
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
  if(ends.length===3){
    let y=-12;
    for(const e of ends){e.ly=y=Math.max(y+16,e.y)}
    if(y>H-B) for(const e of ends)e.ly-=y-(H-B);
  }
  ends.forEach((e) => {
    S('circle', { cx: X(n - 1), cy: e.y, r: 6, style: 'fill:var(--card-solid)' }, svg);
    S('circle', { cx: X(n - 1), cy: e.y, r: 4, style: 'fill:' + (e.s.main ? mainEnd : e.s.color || 'var(--bench)') }, svg);
    S('text', { x: X(n - 1) + 11, y: (e.ly ?? e.y) + 4, class: 'endlab' + (e.s.main ? '' : ' bm') }, svg).textContent = o.fmt(e.s.v[n - 1]);
  });
  const model=o.model||[];
  const modelX=(d:string)=>L+(day(d)-times[0])/(times[n-1]-times[0])*(W-L-R);
  if(model.length>1 && n>1){
    const path=model.map((p:any,i:number)=>(i?'L':'M')+modelX(p.plot)+' '+Y(p.value)).join(' ');
    S('path',{d:path,class:'ln theory-line',style:'stroke:var(--series2);stroke-width:1.7'},svg);
    const end=model.at(-1);
    S('circle',{cx:modelX(end.plot),cy:Y(end.value),r:3.5,style:'fill:var(--series2)'},svg);
    svg.setAttribute('aria-label',svg.getAttribute('aria-label')+' 理论组合截至 '+model.at(-1).date+' '+o.fmt(model.at(-1).value));
  }
  const hv = S('line', { y1: T, y2: H - B, class: 'hv', visibility: 'hidden' }, svg);
  const dots = series.map((s) => { const g = S('g', { visibility: 'hidden' }, svg); S('circle', { r: 6, style: 'fill:var(--card-solid)' }, g); S('circle', { r: 4, style: 'fill:' + (s.main ? mainEnd : s.color || 'var(--bench)') }, g); return g; });
  const tip = el('div', 'tip'), td = el('div', 'd'); tip.appendChild(td);
  const trs = series.map((s) => { const r = el('div', 'row'), i = el('i'); i.style.background = s.main ? mainEnd : s.color || 'var(--bench)'; r.appendChild(i); const b = el('b'); r.appendChild(b); r.appendChild(el('span', null, s.name)); tip.appendChild(r); return b; });
  const byDate=new Map<string,any>(model.map((p:any)=>[p.plot,p]));
  const indicator=S('circle',{r:4,style:'fill:var(--series2)',visibility:'hidden'},svg);
  const modelTip=el('div','d');
  if(model.length)tip.appendChild(modelTip);
  box.appendChild(tip);
  let cur = n - 1;
  const show = (i: number) => {
    cur = i; const x = X(i);
    hv.setAttribute('visibility', 'visible'); hv.setAttribute('x1', x); hv.setAttribute('x2', x);
    series.forEach((s, k) => { dots[k].setAttribute('visibility', 'visible'); dots[k].setAttribute('transform', `translate(${x},${Y(s.v[i])})`); trs[k].textContent = o.fmt(s.v[i]); });
    if(model.length){
      const q=byDate.get(xs[i]);
      indicator.setAttribute('visibility',q?'visible':'hidden');
      if(q){indicator.setAttribute('cx',String(x));indicator.setAttribute('cy',String(Y(q.value)))}
      modelTip.textContent=q?'理论组合 '+o.fmt(q.value)+(q.date===xs[i]?'':' · '+q.date):'理论组合 当日无净值';
    }
    td.textContent = xs[i]; tip.style.opacity = '1';
    const tw = tip.offsetWidth; let left = x + 14; if (left + tw > W) left = x - tw - 14;
    tip.style.left = Math.max(0,left) + 'px'; tip.style.top = T + 'px';
  };
  const hide = () => { indicator.setAttribute('visibility','hidden'); hv.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.style.opacity = '0'; };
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
  const all = [0]; YEARS.forEach((d) => all.push(d.me, Number.isFinite(d.bm)?d.bm:0, d.model??0));
  const amn = Math.min(...all), amx = Math.max(...all), pad = (amx - amn) * 0.14;
  const sc = nice(amn < 0 ? amn - pad : amn, amx > 0 ? amx + pad : amx, 4);
  const Y = (v: number) => T + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * (H - T - B);
  const band = (W - L - R) / n, bw = Math.min(22, band * .23), gap = Math.min(9, band * .05);
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '年度收益对比：' + YEARS.map((d) => `${d.y}${d.ytd ? '（年初至今）' : ''} 我的 ${signed(d.me, 2, '%')}，沪深300 ${signed(d.bm, 2, '%')}，理论组合 ${d.model==null?'暂无':signed(d.model,1,'%')}`).join('；') }, box);
  const g = S('linearGradient', { id: 'yrg', x1: 0, x2: 0, y1: 0, y2: 1 }, S('defs', {}, svg));
  S('stop', { offset: 0, style: 'stop-color:var(--accent-2)' }, g); S('stop', { offset: 1, style: 'stop-color:var(--accent)' }, g);
  sc.ticks.forEach((t) => {
    S('line', { x1: L, x2: W - R, y1: Y(t), y2: Y(t), class: t === 0 ? 'zero' : 'gl' }, svg);
    S('text', { x: L - 10, y: Y(t) + 3.5, 'text-anchor': 'end', class: 'ax' }, svg).textContent = pct(t);
  });
  const tip = el('div', 'tip'), td = el('div', 'd'); tip.appendChild(td);
  const rows = [['var(--accent-2)', '我的'], ['var(--bench)', '沪深300'], ['var(--series2)','理论组合']].map((k) => { const r = el('div', 'row'), i = el('i'); i.style.background = k[0]; r.appendChild(i); const b = el('b'); r.appendChild(b); r.appendChild(el('span', null, k[1])); tip.appendChild(r); return b; });
  const diff = el('div', 'd'); tip.appendChild(diff); box.appendChild(tip);
  YEARS.forEach((d, i) => {
    const cx = L + band * (i + 0.5), x2 = cx - bw/2, x1 = x2-bw-gap, x3=x2+bw+gap;
    const grp = S('g', { class: 'yb', tabindex: 0 }, svg);
    S('rect', { x: L + band * i, y: T, width: band, height: H - T, fill: 'transparent' }, grp);
    S('path', { d: barPath(x1, bw, Y(0), Y(d.me), 4), fill: 'url(#yrg)' }, grp);
    if(Number.isFinite(d.bm))S('path', { d: barPath(x2, bw, Y(0), Y(d.bm), 4), style: 'fill:var(--bench)' }, grp);
    if(d.model!=null)S('path',{d:barPath(x3,bw,Y(0),Y(d.model),4),style:'fill:var(--series2)'},grp);
    if(band>=124) [d.me,d.bm,d.model].forEach((v,k)=>{
      if(Number.isFinite(v))S('text',{x:[x1,x2,x3][k]+bw/2,y:Y(v)+(v>=0?-6:14),'text-anchor':'middle',class:'vlab'},grp).textContent=signed(v,1);
    });
    S('text', { x: cx, y: H - 24, 'text-anchor': 'middle', class: 'ylab' }, grp).textContent = d.y + (d.ytd ? '*' : '');
    const ex = d.me - d.bm;
    S('text', { x: cx, y: H - 7, 'text-anchor': 'middle', class: 'dlab ' + (ex >= 0 ? 'win' : 'lose') }, grp).textContent = !Number.isFinite(ex) ? "—" : (ex >= 0 ? '跑赢 ' : '跑输 ') + Math.abs(ex).toFixed(1);
    const show = () => {
      td.textContent = d.y + (d.ytd ? ' 年初至今' : ' 年');
      rows[0].textContent = signed(d.me, 2, '%'); rows[1].textContent = signed(d.bm, 2, '%');
      rows[2].textContent=d.model==null?'—':signed(d.model,2,'%');
      if(d.model!=null) td.textContent+=' · 理论 '+d.modelFrom.slice(2)+' 至 '+d.modelTo.slice(2);
      diff.textContent = !Number.isFinite(ex) ? "—" : (ex >= 0 ? '跑赢 ' : '跑输 ') + Math.abs(ex).toFixed(2) + ' 个百分点';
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
  const h1 = el('h1', 'nw'); h1.setAttribute('aria-label', `总资产 ${fmt(C.totalAssets, 2)} 元`);
  h1.appendChild(el('span', 'cur', '¥')); const n = el('span'); h1.appendChild(n); box.appendChild(h1); countUp(n, C.totalAssets, 2);
  const sub = el('div', 'nw-sub');
  const item = (label: string, val: string, cls: string) => { const s = el('span', null, label); s.appendChild(el('b', cls, val)); sub.appendChild(s); };
  item('投资收益', syuan(C.profit), dir(C.profit));
  if(C.capital!=null)item('本金收益率',signed(C.capital,2,'%'),dir(C.capital));
  if (C.cumulative!=null) item('时间加权收益率',signed(C.cumulative,2,'%'),dir(C.cumulative));
  if (C.myX!=null) item('时间加权年化',signed(C.myX,2,'%'),dir(C.myX));
  box.appendChild(sub);
  box.append(el('div','note','净投入 '+yuan(C.flowSum,2)+' · 本金收益率按盈亏除以净投入计算，走势按日剔除出入金。'));
  if(Math.abs(C.profit-C.bookProfit)>.02)box.append(el('p','note','流水与持仓损益未对平，收益按净投入计算，请核对已清仓损益与费用。'));
  const colors:Record<string,string>={'cn-stock':'#5184ff','us-stock':'#36c9f1','cn-bond':'#19b49b','us-bond':'#9cb8e9',gold:'#dfa735',btc:'#f28055',cash:'#8291ae'};
  const parts=combine(data).classes.filter((g:any)=>g.amt>0)
    .sort((a:any,b:any)=>b.amt-a.amt)
    .map((g:any)=>({k:g.id,name:g.name,v:g.amt,c:colors[g.id]}));

  const tot = parts.reduce((s, p) => s + p.v, 0);
  const wrap = el('div', 'alloc3'), seg = el('div', 'seg'), leg = el('div', 'leg3');
  seg.setAttribute('role', 'img');
  seg.setAttribute('aria-label', '总资产构成：' + parts.map((p) => `${p.name} ${fmt(p.v, 0)} 元，占 ${(p.v / tot * 100).toFixed(1)}%`).join('；'));
  parts.forEach((p) => {
    const share = (p.v / tot) * 100;
    const b = el('div', 'slice'); b.style.background=p.c; b.style.flex = `${share} 1 0`; b.tabIndex = 0; b.title = `${p.name} ${yuan(p.v,2)}（${share.toFixed(1)}%）`; seg.appendChild(b);
    const a=el('a'); a.href='#asset-'+p.k;
    const i = el('i'); i.style.background = p.c; a.appendChild(i); a.appendChild(document.createTextNode(p.name + ' '));
    a.appendChild(el('b', null, yuan(p.v,2))); a.appendChild(el('span', null, share.toFixed(1) + '%')); leg.appendChild(a);
  });
  wrap.appendChild(seg); wrap.appendChild(leg); box.appendChild(wrap);
  const toc = el('nav', 'toc'); toc.setAttribute('aria-label', '本页目录');
  [['#weekly', '本周建议'], ['#market','大盘行情'], ['#perf', '收益走势'], ['#acct-invest', '大类资产'], ['#funds','持仓基金']].forEach(([h, t]) => { const a = el('a', null, t); a.href = h; toc.appendChild(a); });
  box.appendChild(toc);
}

type AccountMark = [string, number, number]; // date, securities value, cash

function accountPerformance(data: any) {
  const keys = ['invest', 'pension'].filter(k => data.accounts[k]);
  const books = keys.map(k => {
    const book = new Map<string, AccountMark>();
    for (const point of data.accountDaily?.[k] || []) if(point[0]<=data.asOf)book.set(point[0], point);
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
    const samples=modelWindow(from,to), last=samples.at(-1);
    return { y, model:last?.ret, modelFrom:samples[0]?.date, modelTo:last?.date, me: (rows.reduce((acc, s) => acc * (1 + s.r), 1) - 1) * 100,
      bm: (px(to) / px(from) - 1) * 100, ytd: to !== y + '-12-31' };
  });
  return { series, bmSeries, years, first, issues: keys.flatMap(k => data.historyDiagnostics?.[k] || []), opened: flows[0]?.date, asOf: data.asOf, dailyDates: new Set(series.map(s => s.date)) };
}

function modelWindow(from:string,to:string){
  return dailyWindow(theory as Pt[],from,to);
}
let PERF: any = null, perfBound = false;
const perfState = { mode: 'ret', range: 0 };
function drawPerf() {
  if (!PERF) return;
  const { xs, val, C } = PERF;
  const box = $('ch'), ro = $('readout');
  const title = $('perf-view-title');
  $('perf-main').dataset.view = perfState.mode;
  const cutoff = day(C.asOf) - perfState.range * 864e5;
  const included = xs.flatMap((date: string, i: number) =>
    C.dailyDates.has(date) && (!perfState.range || day(date) >= cutoff) ? [i] : []);
  const cut = (values: any[]) => included.map((i: number) => values[i]);
  const ranges = cut(xs), last=ranges.length-1;
  const rebase=(values:number[])=>{
    const v=cut(values), start=100+v[0];
    return v.map((x:number)=>start>0?100*(x-v[0])/start:NaN);
  };
  const ret=rebase(PERF.ret), bm=rebase(PERF.bm);
  const dd=drawdown(ret), bmDd=drawdown(bm);
  const key = (box: HTMLElement, cls: string, label: string, value: string) => {
    const d = el('div');
    d.append(el('i', cls), document.createTextNode(label), el('b', null, value));
    box.appendChild(d);
  };
  const series = (my: number[], bench: number[]) => {
    const lines = [{ name: '我的', v: my, main: true }];
    if (bench.every(Number.isFinite)) lines.push({ name: '沪深300', v: bench, main: false });
    return lines;
  };
  const shortDates = ranges.length > 0 && day(ranges.at(-1)) - day(ranges[0]) <= 182 * 864e5;
  const opts = { zero: true, left: 48, dailyDates: C.dailyDates, shortDates, fmt: (v: number) => signed(v, 1, '%'), tick: pct };
  ro.textContent = '';
  $('theory-note').hidden=perfState.mode==='val';
  const model=ranges.length>1?modelWindow(ranges[0],ranges[last]):[];
  const modelLine=(field:'ret'|'dd')=>{
    const end=model.at(-1);
    key(ro,'theory',field==='dd'?'理论回撤':'理论组合',end?signed(end[field],2,'%'):'—');
    $('model-dates').textContent=end?'本区间理论数据 '+model[0].date+' 至 '+end.date+'。':'本区间日净值不足。';
    return model.map(p=>({...p,value:p[field]}));
  };
  if (!ranges.length) {
    const labels: Record<string, string> = { ret: '累计收益率', val: '账户总值', dd: '区间回撤' };
    title.textContent = labels[perfState.mode];
    box.replaceChildren(el('p', 'note', '这个区间没有日度快照。'));
    return;
  }
  if (perfState.mode === 'ret') {
    title.textContent = '时间加权收益率';
    key(ro, 'me', '我的', signed(ret[last], 2, '%'));
    if (Number.isFinite(bm[last])) key(ro, 'bm', '沪深300（含分红）', signed(bm[last], 2, '%'));
    lineChart(box, ranges, series(ret, bm), { ...opts, model:modelLine('ret'), label: '累计收益（时间加权）' });
  } else if (perfState.mode === 'val') {
    title.textContent = '账户总值';
    key(ro, 'me', '账户总值', yuan(cut(val)[last],2));
    lineChart(box, ranges, [{ name: '市值', v: cut(val), main: true }], { label: '账户总值', area: true, zero: true, left: 44, dailyDates: C.dailyDates, shortDates: opts.shortDates, fmt: (v: number) => yuan(v,2), tick: wan });
  } else {
    title.textContent = '区间回撤';
    const visible = dd;
    const min = Math.min(...visible);
    key(ro, 'me', '当前回撤', signed(dd[last], 1, '%'));
    key(ro, 'trough', '区间最深回撤', signed(min, 1, '%'));
    if (Number.isFinite(bmDd[last])) key(ro, 'bm', '沪深300（含分红）回撤', signed(bmDd[last], 1, '%'));
    lineChart(box, ranges, series(dd, bmDd), { ...opts, model:modelLine('dd'), area: true, drawdown: true, label: '区间回撤' });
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
  const compared=C.years.filter((d:any)=>Number.isFinite(d.bm)); const wins = compared.filter((d: any) => d.me >= d.bm).length;
  $('yr-readout').textContent = '';
  const d = el('div'); d.appendChild(el('b', null, `${wins} / ${compared.length}`)); d.appendChild(document.createTextNode('年跑赢沪深300')); $('yr-readout').appendChild(d);
  $('yr-readout').appendChild(el('small','note','跑赢 / 跑输均相对沪深300，点柱查看三项收益。'));
  const tb = $('curve-table').querySelector('tbody')!; tb.textContent = '';
  const detail=new Map(modelWindow(xs[0],xs.at(-1)).map((q:any)=>[q.date,q]));
  for (let i = xs.length - 1; i >= 0; i--) {
    const m = xs[i];
    const tr = el('tr');
    const q:any=detail.get(m);
    [m, money(val[i]), money(C.series[i].cash), signed(ret[i], 2, '%'), signed(PERF.dd[i], 2, '%'), Number.isFinite(bm[i]) ? signed(bm[i], 1, '%') : '—',q?signed(q.ret,2,'%'):'—',q?signed(q.dd,2,'%'):'—'].forEach((t) => tr.appendChild(el('td', null, t)));
    tb.appendChild(tr);
  }
}

const holdingLabel=(h:any)=>h.class==='btc'||/比特币|\bBTC\b/i.test(h.name)?'比特币':h.liquid?'可用现金':
  h.name?.replace(/\s*[·•]\s*[\d,，.]+\s*股\s*$/, '');


function renderAccount(data: any, C: any, byFund=false) {
  const a = combine(data), box = $(byFund?'funds':'acct-invest');
  for(const c of a.classes){
    const j=strategyIds.indexOf(c.id);
    if(j>=0)c.target=budgets()[j];
  }
  if(byFund){
    a.name='持仓基金';
    const audit=data.attribution?.date===data.asOf?data.attribution:null;
    const holdings=data.holdings.filter((h:any)=>['pension','invest'].includes(h.account)&&h.amount>0);
    a.classes=holdings.map((h:any)=>{
      const stats=audit?.funds?.[keyFor(h)];
      return {id:keyFor(h),name:holdingLabel(h),holdings:[h],
        amt:h.amount,act:a.total?100*h.amount/a.total:0,pnl:h.pnl,ret:h.cost>0?100*h.pnl/h.cost:h.ret,
        years:stats?.years,m1:stats?.m1,annual:stats?.annual};
    }).sort((x:any,y:any)=>y.amt-x.amt);
    const cash=Object.values(data.accounts).reduce((s:number,acc:any)=>s+(acc.cash||0),0);
    const fee=Object.values(data.accounts).flatMap((acc:any)=>acc.extra||[]).filter((x:any)=>/手续费/.test(x.name)).reduce((s:number,x:any)=>s+x.pnl,0);
    if(cash) a.classes.push({id:'cash',name:'账户现金',holdings:[{}],amt:cash,act:a.total?100*cash/a.total:0,pnl:fee,ret:cash>fee?100*fee/(cash-fee):null});
  }
  const deposits=annualDeposits(data), year=data.asOf.slice(0,4);
  Object.assign(a,{rate:C.myX,rateLabel:'时间加权年化'});
  box.textContent = '';
  if (!a) { box.hidden = true; return; }
  const withTarget = a.classes.some((c: any) => c.target != null);
  const head = el('div', 'head'), left = el('div');
  left.append(el('h2',null,a.name));
  if(!byFund) big(left, a.total, 2); head.appendChild(left);
  const facts = el('div', 'facts');
  fact(facts, '收益', syuan(C.profit), dir(C.profit));
  if(C.capital!=null) fact(facts,'本金收益率',signed(C.capital,2,'%'),dir(C.capital));
  if (a.rate != null) fact(facts, a.rateLabel, signed(a.rate, 2, '%'), dir(a.rate));
  const amountText=(n:number)=>money(n,Number.isInteger(n)?0:2);
  fact(facts,year+' 总投入 / 预算（元）',amountText(deposits[year]||0)+' / '+amountText(annualBudget));
  if(!byFund) head.appendChild(facts); box.appendChild(head);


  // 分组持仓表
  const scale = Math.max(50, ...a.classes.map((g:any)=>g.act));
  const years=PERF.C.years.map((y:any)=>y.y).reverse();
  const gt = el('div', 'gt'); gt.style.setProperty('--years',String(years.length)); gt.setAttribute('role', 'table'); gt.setAttribute('aria-label', a.name + '持仓');
  const hd = el('div', 'row hd'); hd.setAttribute('role', 'row');
  [byFund?'标的':'资产', withTarget ? '占比 · 五资产预算' : '占比', '金额', '收益', '收益率', '近 1 月', '年化', ...years].forEach((h, i) => { const c = el('div', i >= 2 ? 'r' : '', h); c.setAttribute('role', 'columnheader'); hd.appendChild(c); });
  gt.appendChild(hd);
  const row = (o: any) => {
    const r = el('div', 'row ' + o.t); r.setAttribute('role', 'row');
    const nm = el('div', 'c-name');
    if (o.t === 'sub') { const wrap=el('div'); wrap.append(el('div',null,o.n)); if(o.s) wrap.append(el('small',null,o.s)); nm.append(wrap); } else { nm.appendChild(el('b', null, o.n)); if (o.s) nm.appendChild(el('small', null, o.s)); }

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
    ([['amt', '金额', o.amt, (v: number) => money(v), false], ['pnl', '收益', o.pnl, (v: number) => signed(v), true], ['ret', '收益率', o.ret, (v: number) => signed(v, 2, '%'), true], ['m1', '近 1 月', o.m1, (v: number) => signed(v, 2, '%'), true], ['annual','年化',o.annual,(v:number)=>signed(v,2,'%'),true]] as any[]).forEach((c) => {
      const cell = el('div', `r c-${c[0]}` + (c[2] == null ? ' nil' : '') + (c[4] && c[2] != null ? ' ' + dir(c[2]) : ''));
      cell.setAttribute('data-l', c[1]); cell.setAttribute('role', 'cell');
      if (c[2] != null) cell.appendChild(document.createTextNode(c[3](c[2]))); else if(o.t!=='fee') { cell.classList.remove('nil'); cell.textContent='—'; }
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
  const cutoff=day(data.asOf)-30*864e5;
  const recent=PERF.C.series.filter((p:any)=>day(p.date)>cutoff);
  const m1=recent.length?100*(recent.reduce((v:number,p:any)=>v*(1+p.r),1)-1):null;
  row({ t: 'total', n: '合计', amt: a.total, pnl: C.profit, ret:C.capital,m1,annual:C.myX, years:Object.fromEntries(PERF.C.years.map((y:any)=>[y.y,y.me])) });
  a.classes.filter((c: any) => !c.hidden).forEach((c: any) => {

    const main = row({ t:'cls', n:c.name, s:c.note, cash:c.id==='cash', act:c.act, tgt:c.target, amt:c.amt, pnl:c.holdings.length?c.pnl:null, ret:c.ret, m1:c.m1, annual:c.annual, years:c.years });
    if(!byFund) main.id='asset-'+c.id;
    if (byFund||!c.holdings.length) return;
    const button=el('button','holding-toggle',c.name);
    button.type='button';
    button.setAttribute('aria-expanded','false');
    main.querySelector('.c-name b').replaceWith(button);
    const children = c.holdings.map((h:any)=>{
      const detail=h.ratio<1?'基金内占比 '+(h.ratio*100).toFixed(2)+'%':'';
      const child=row({t:'sub',n:holdingLabel(h),s:detail,amt:h.amount,pnl:h.pnl,ret:h.ret,m1:h.m1,annual:h.annual,years:h.years});
      child.hidden=true;
      return child;
    });
    button.addEventListener('click',()=>{
      const open=button.getAttribute('aria-expanded')!=='true';
      button.setAttribute('aria-expanded',String(open));
      children.forEach((child:HTMLElement)=>child.hidden=!open);
    });
  });

  if(byFund && data.attribution?.date===data.asOf) {
    for(const x of data.attribution.closed||[]) {
      row({t:'sub closed',n:holdingLabel(x),s:'已清仓 · '+x.from+' – '+x.to,
        amt:0,pnl:x.gain,ret:x.ret,m1:x.m1,annual:x.annual,years:x.years});
    }
  }
  const scroll=el('div','allocation-scroll'); scroll.tabIndex=0; scroll.setAttribute('role','region'); scroll.setAttribute('aria-label',a.name+'明细'); scroll.append(gt);box.append(el('div','swipe-note','左右滑动查看更多 →'),scroll);
  const info=el('details','basis');
  if(!byFund){
    info.append(el('summary',null,'计算口径'),el('p',null,'合计收益率为盈亏除以净投入，近月、各年及年化按时间加权净值计算。沪深300以华泰柏瑞 ETF（510300）含分红再投资收益为基准。大类按已披露持仓估算，基金现金超过 5% 单列。兴全和中欧按 2026 年中报估算，外债包括美国国债及其他境外债券。外债收益按子基金人民币净值估算，缺失时以同类基金代替。中股承担剩余损益。'));
    box.append(info);
    return;
  }
  info.append(el('summary',null,'计算口径'),el('p',null,'合计收益率为盈亏除以净投入，近月、各年及年化按时间加权净值计算。单只基金近 1 月及各年按持有期间盈亏除以期初市值与期间买入额之和，计入卖出回款。满一年显示年化。比特币及 QQQon 按行情和汇率估值。'));
  box.append(info);

  if(data.attribution?.status!=='OK'||data.attribution?.date!==data.asOf||data.attribution?.schema!==6) box.append(el('p','note','部分数据尚未完成对账，请以账户明细为准。'));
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
    ['日期','标的','类型','金额（元）'].forEach(t=>hr.append(el('th',null,t)));
    hd.append(hr);
    for(const x of trades) {
      const tr=el('tr');
      const name=String(holdingLabel(x)||'账户现金').replace(/\s*·.*$/,'').replace(/（(?:两笔|第.+单)）/,'').replace(/^黄金9999.*$/,'华夏黄金 ETF');
      [x.date,name,x.side,Number.isFinite(amount(x.amount))?money(amount(x.amount)):x.amount].forEach(v=>tr.append(el('td',null,v)));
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
  CSI=data.attribution?.benchmark||[];
  const C = compute(data);
  const curve=accountPerformance(data);
  const cumulative=curve.series.at(-1)?.cum;
  const duration=(day(data.asOf)-day(curve.first))/864e5;
  const annual=duration>=365&&cumulative!=null?100*(Math.pow(1+cumulative/100,365/duration)-1):null;
  Object.assign(C,{cumulative,myX:annual,capital:C.flowSum>0?100*C.profit/C.flowSum:null});

  $('gate').hidden = true; $('app').hidden = false;
  snapshotVersion = meta.id;
  renderHero(C, data);
  renderPerf(data);
  renderAccount(data, C);
  renderAccount(data,C,true);
  const allocation=combine(data);
  const weekly=$('weekly'), {btc='',us=''}=weekly.dataset;
  $('week-date').textContent='持仓 '+data.asOf;
  const state=JSON.parse(weekly.dataset.state!);
  const pos=us.split(' → ')[1], outside=btc.startsWith('窗口外');
  const plan=landing(state.wide,state.growth,pos,outside?false:null);
  const cnBase=landing(state.wide,state.growth,'中债',false)!.cn;
  const [wide,growth]=weekly.dataset.labels!.split(' / ');
  const group=(id:string)=>allocation.classes.find((c:any)=>c.id===id);
  const cn=group('cn-stock').holdings;
  const share=(arr:any[])=>allocation.total?arr.reduce((x,h)=>x+h.amount,0)*100/allocation.total:0;
  const w=share(cn.filter((h:any)=>/沪深\s*300|双创\s*50|科创创业/.test(h.name)||['159781','510300'].includes(h.code)));
  const g=share(cn.filter((h:any)=>h.code==='001480'||/财通成长优选/.test(h.name)));
  const other=group('cn-stock').act-w-g;
  $('exposure-note').textContent=other>.005?'另有 '+other.toFixed(2)+'% A股敞口未归入指定标的，含其他基金穿透持仓。':'';
  const percent=(n:number)=>Number(n.toFixed(2))+'%';
  const actual=[w,g,...strategyIds.slice(1).map(group).map((c:any)=>c.act)];
  const target=[cnBase[0]+cnBase[1],cnBase[2],plan?.weights[1],pos==='中债'?0:20,15,0];
  const gaps=[state.wideGap,state.growthGap,state.missing||!outside,!pos,false,!outside];
  const actions=weekly.querySelectorAll<HTMLElement>('[data-action]');
  const weights=weekly.querySelectorAll<HTMLElement>('[data-actual]');
  const advice=['宽基'+wide,'成长'+growth,'底仓及暂存款',pos==='中债'?'转中债':'持有 '+pos,'继续持有',actual[5]>0?'清仓转中债':'保持空仓'];
  actions[6].closest('tr')!.querySelector('.week-info')!.textContent=(state.year-1)+' 年末五个逻辑账户 · 最大绝对偏离 ≥10 个百分点触发';
  const showYear=(amounts?:number[])=>{
    const r=amounts?review(amounts):null;
    actions[6].textContent=!r?'待填上年末余额':r.trigger?'全部调回预算':'不调仓';
    weights[6].textContent=!r?'待核对':('最大偏离 '+percent(r.max)+(r.trigger?' → 0%':''));
    if(r&&amounts){
      const sum=amounts.reduce((a,b)=>a+b,0);
      weights[6].replaceChildren(...amounts.map((v,i)=>el('small',null,names[i]+' '+percent(v/sum*100)+' → '+(r.trigger?percent(budgets()[i]):'不变'))));
    }
  };
  showYear();
  actions.forEach((node,j)=>{
    if(j===6)return;
    const pending=!!gaps[j]||!allocation.total;
    const goal=target[j];
    node.textContent=pending?'信号待核对':advice[j];
    weights[j].textContent=(allocation.total?percent(actual[j]):'—')+' → '+(pending||goal==null?'待核对':percent(goal));
  });
  const saved=Array.from(actions,a=>a.textContent);
  const forms=weekly.querySelectorAll('form');
  const showTrials=()=>{
    const [cn,yr]=[...forms].map(f=>f.querySelector('output')!.value);
    actions.forEach((cell,j)=>{
      if(j===6)return;
      cell.textContent=saved[j];
      const change=j>=2?yr.split(' ｜ ').find(t=>t.startsWith(names[j-1]+' ')):null;
      if(change)cell.append(el('small','scenario','年末试算 · '+change.slice(names[j-1].length+1)));
      if(j===(cn.startsWith('科技成长')?1:0)&&cn)cell.append(el('small','scenario','试算 · '+cn));
    });
  };
  forms.forEach((form,index)=>{
    const output=form.querySelector('output')!;
    form.oninput=()=>{output.value='';if(index)showYear();showTrials()};
    form.onsubmit=e=>{
      e.preventDefault();
      const f=new FormData(form);
      if(!index){
        const result=cnStep(f.get('position'),Number(f.get('pb')),Number(f.get('temp')));
        output.value=String(f.get('kind'))+' · '+(result==='保持原仓位'?'不操作':result);
      }else{
        const values=names.map((_,i)=>Number(f.get('v'+i)));showYear(values); const r=review(values);
        output.value=!r?'请输入有效余额':!r.trigger?'不操作 · 最大偏离 '+r.max.toFixed(1)+' 个百分点':
          r.changes.map((x:number,j:number)=>Math.abs(x)<.005?'':names[j]+(x>0?' 补仓 ':' 减仓 ')+yuan(Math.abs(x),2)).filter(Boolean).join(' ｜ ');
      }
      showTrials();
    };
  });
  spotlight();
  // 页面数据会被粒子层读取位置，渲染完通知一次尺寸变化
  window.dispatchEvent(new Event('resize'));
}

/* ===== 登录与导入 ===== */
function gate(state: 'login' | 'empty' | 'off' | 'error', text?: string) {
  $('owner-tools').hidden = state !== 'empty';
  $('weekly').querySelectorAll('[data-actual],[data-action],#week-date,#exposure-note,output').forEach(node=>node.textContent='');
  $('weekly').querySelectorAll('form').forEach(f=>f.reset());
  $('weekly').querySelectorAll('details').forEach(d=>d.open=false);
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
  $('owner-tools').hidden = false;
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

window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
$('logout').addEventListener('click', async () => { await fetch('/api/me/login', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); location.reload(); });

load();

