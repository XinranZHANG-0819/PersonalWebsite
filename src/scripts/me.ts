import {dailyLedger} from './daily-ledger.mjs';
import theory from '../data/theory.json';
import {dailyWindow} from './daily-window.mjs';
import {cnStep,names,budgets,ids as strategyIds} from './strategy.mjs';
import { pageAllocation, keyFor, labels, annualBudget, annualDeposits, displayedTrades, personalTarget, tradeAction, planTrades, annualRebalance } from './me-allocation.mjs';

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
    accts[key] = {total,pnl};
  }
  const invTotal = (accts.invest?.total || 0) + (accts.pension?.total || 0);
  const totalAssets = invTotal;
  const bookProfit = (accts.invest?.pnl || 0) + (accts.pension?.pnl || 0);
  const flowSum = flows.reduce((s, f) => s + f.amount, 0);
  const profit=invTotal-flowSum;
  return { asOf, bookProfit, totalAssets, profit, flowSum };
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
  const marks=data.holdings.map((h:any)=>h.navDate).filter(Boolean).sort();
  $('h-asof').textContent = '估值 '+data.asOf+(marks.length?' · 净值 '+marks[0]+(marks[0]===marks.at(-1)?'':' 至 '+marks.at(-1)):'');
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
  box.append(el('div','note','净投入 '+yuan(C.flowSum,2)+' · 本金收益率按盈亏除以净投入计算，走势按日剔除出入金，计入首日损益。'));
  if(Math.abs(C.profit-C.bookProfit)>.02)box.append(el('p','note','流水与持仓损益未对平，收益按净投入计算，请核对已清仓损益与费用。'));
  const colors:Record<string,string>={'cn-stock':'#5184ff',balanced:'#5184ff',growth:'#9984ef','us-stock':'#36c9f1',bonds:'#19b49b',gold:'#dfa735',btc:'#f28055',cash:'#8291ae'};
  const parts=pageAllocation(data).classes.filter((g:any)=>g.amt>0)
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
  [['#perf', '收益走势'], ['#weekly', '本周建议'], ['#market','大盘行情'], ['#acct-invest', '大类资产'], ['#funds','持仓基金']].forEach(([h, t]) => { const a = el('a', null, t); a.href = h; toc.appendChild(a); });
  box.appendChild(toc);
}

function accountPerformance(data: any) {
  const {keys,flows,series}=dailyLedger(data);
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
  return { flows, series, bmSeries, years, first, issues: keys.flatMap(k => data.historyDiagnostics?.[k] || []), opened: flows[0]?.date, asOf: data.asOf, dailyDates: new Set(series.map(s => s.date)) };
}

function modelWindow(from:string,to:string){
  return dailyWindow(theory as Pt[],from,to);
}
let PERF: any = null, perfBound = false;
const perfState: { mode: string; range: number | 'ytd' } = { mode: 'ret', range: 7 };
function drawPerf() {
  if (!PERF) return;
  const { xs, val, C } = PERF;
  const box = $('ch'), ro = $('readout');
  const title = $('perf-view-title');
  $('perf-main').dataset.view = perfState.mode;
  const isYtd = perfState.range === 'ytd';
  const yearStart = C.asOf.slice(0, 4) + '-01-01';
  let cutoff = isYtd ? day(yearStart) : day(C.asOf) - (perfState.range as number) * 864e5;
  if (isYtd) {
    const prev = xs.findLast((d: string) => d < yearStart && C.dailyDates.has(d));
    if (prev) cutoff = day(prev);
  }
  const included = xs.flatMap((date: string, i: number) =>
    C.dailyDates.has(date) && (!perfState.range || day(date) >= cutoff) ? [i] : []);
  const cut = (values: any[]) => included.map((i: number) => values[i]);
  const ranges = cut(xs), last=ranges.length-1;
  const rebase=(values:number[])=>{
    const v=cut(values), start=included[0]===0&&(!perfState.range||(!isYtd&&day(xs[0])>cutoff))?100:100+v[0];
    return v.map((x:number)=>start>0?100*(100+x-start)/start:NaN);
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
  if(PERF.detailRange!==perfState.range){
    PERF.detailRange=perfState.range;
    $('detail-period').textContent=$('range').querySelector('[aria-pressed=true]')?.textContent||'';
    const tb=$('curve-table').querySelector('tbody')!;
    const detail=new Map(model.map((q:any)=>[q.plot,q]));
    tb.replaceChildren();
    for(let i=last;i>=0;i--){
      const idx=included[i],m=ranges[i],q:any=detail.get(m),tr=el('tr');
      [m,money(val[idx]),money(C.series[idx].cash),signed(ret[i],2,'%'),signed(dd[i],2,'%'),signed(bm[i],2,'%'),q?signed(q.ret,2,'%'):'—',q?signed(q.dd,2,'%'):'—'].forEach(t=>tr.appendChild(el('td',null,t)));
      tb.appendChild(tr);
    }
  }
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
function renderPerf(data: any,C:any) {
  const xs = C.series.map((s: any) => s.date);
  const ret = C.series.map((s: any) => s.cum), val = C.series.map((s: any) => s.v), bm = C.bmSeries;
  PERF = { xs, ret, val, bm, dd: drawdown(ret), bmDd: drawdown(bm), C };
  const box = $('ch'), yb = $('ch-yr');
  if (!perfBound) {
    perfBound = true;
    const bind = (id: string, k: 'mode' | 'range') => document.querySelectorAll<HTMLButtonElement>(`#${id} button`).forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll(`#${id} button`).forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      (perfState as any)[k] = k === 'range' ? (b.dataset.range === 'ytd' ? 'ytd' : +b.dataset.range!) : b.dataset.mode; drawPerf();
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

}

const holdingLabel=(h:any)=>h.class==='btc'||/比特币|\bBTC\b/i.test(h.name)?'比特币':h.liquid?'可用现金':
  h.name?.replace(/\s*[·•]\s*[\d,，.]+\s*股\s*$/, '');


function renderAccount(data: any, C: any, byFund=false) {
  const a = pageAllocation(data), box = $(byFund?'funds':'acct-invest');
  const audit=data.attribution?.schema===6&&data.attribution?.date&&data.attribution.date<=data.asOf?data.attribution:null;
  for(const c of a.classes){
    const j=strategyIds.indexOf(c.id);
    if(j>=0)c.target=budgets()[j];
  }
  if(byFund){
    a.name='持仓基金';
    const holdings=data.holdings.filter((h:any)=>['pension','invest'].includes(h.account)&&h.amount>0);
    a.classes=holdings.map((h:any)=>{
      const stats=audit?.funds?.[keyFor(h)];
      return {id:keyFor(h),name:holdingLabel(h),holdings:[h],
        amt:h.amount,act:a.total?100*h.amount/a.total:0,pnl:h.pnl,ret:h.cost>0?100*h.pnl/h.cost:h.ret,
        years:stats?.years,w1:stats?.w1,m1:stats?.m1,annual:stats?.annual};
    }).sort((x:any,y:any)=>y.amt-x.amt);
    const cash=Object.values(data.accounts).reduce((s:number,acc:any)=>s+(acc.cash||0),0);
    const fee=Object.values(data.accounts).flatMap((acc:any)=>acc.extra||[]).filter((x:any)=>/手续费/.test(x.name)).reduce((s:number,x:any)=>s+x.pnl,0);
    if(cash) a.classes.push({id:'cash',name:'账户现金',holdings:[{}],w1:audit?.cash?.w1,m1:audit?.cash?.m1,amt:cash,act:a.total?100*cash/a.total:0,pnl:fee,ret:cash>fee?100*fee/(cash-fee):null});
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
  const allYears=PERF.C.years.map((y:any)=>y.y).reverse();
  const pastYears=allYears.filter((y:string)=>y!==year);
  const gt = el('div', 'gt'); gt.style.setProperty('--years',String(pastYears.length)); gt.setAttribute('role', 'table'); gt.setAttribute('aria-label', a.name + '持仓');
  const hd = el('div', 'row hd'); hd.setAttribute('role', 'row');
  [byFund?'标的':'资产', withTarget ? '占比 · 预算' : '占比', '金额', '收益', '收益率', '近一周', '近一月', '今年来', '年化', ...pastYears].forEach((h, i) => { const c = el('div', i >= 2 ? 'r' : '', h); c.setAttribute('role', 'columnheader'); hd.appendChild(c); });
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
    ([['amt', '金额', o.amt, (v: number) => money(v), false], ['pnl', '收益', o.pnl, (v: number) => signed(v), true], ['ret', '收益率', o.ret, (v: number) => signed(v, 2, '%'), true], ['w1', '近一周', o.w1, (v: number) => signed(v, 2, '%'), true], ['m1', '近一月', o.m1, (v: number) => signed(v, 2, '%'), true], ['ytd', '今年来', o.years?.[year], (v: number) => signed(v, 2, '%'), true], ['annual','年化',o.annual,(v:number)=>signed(v,2,'%'),true]] as any[]).forEach((c) => {
      const cell = el('div', `r c-${c[0]}` + (c[2] == null ? ' nil' : '') + (c[4] && c[2] != null ? ' ' + dir(c[2]) : ''));
      cell.setAttribute('data-l', c[1]); cell.setAttribute('role', 'cell');
      if (c[2] != null) cell.appendChild(document.createTextNode(c[3](c[2]))); else if(o.t!=='fee') { cell.classList.remove('nil'); cell.textContent='—'; }
      r.appendChild(cell);
    });
    pastYears.forEach((y:string)=>{
      const val=o.years?.[y];
      const cell=el('div','r annual-cell '+(val==null?'muted':dir(val)),val==null?'—':signed(val,2,'%'));
      cell.setAttribute('data-l',y);cell.setAttribute('role','cell');r.append(cell);
    });
    gt.appendChild(r);
    return r;
  };
  const periodReturn=(days:number)=>{
    const start=day(data.asOf)-days*864e5;
    const rows=PERF.C.series.filter((p:any)=>day(p.date)>start);
    return rows.length?100*(rows.reduce((v:number,p:any)=>v*(1+p.r),1)-1):null;
  };
  row({ t: 'total', n: '合计', amt: a.total, pnl: C.profit, ret:C.capital,w1:periodReturn(7),m1:periodReturn(30),annual:C.myX, years:Object.fromEntries(PERF.C.years.map((y:any)=>[y.y,y.me])) });
  a.classes.filter((c: any) => !c.hidden).forEach((c: any) => {

    const main = row({ t:'cls', n:c.name, s:c.note, cash:c.id==='cash', act:c.act, tgt:c.target, amt:c.amt, pnl:c.holdings.length?c.pnl:null, ret:c.ret, w1:c.w1, m1:c.m1, annual:c.annual, years:c.years });
    if(!byFund) main.id='asset-'+c.id;
    if (byFund||!c.holdings.length) return;
    const button=el('button','holding-toggle',c.name);
    button.type='button';
    button.setAttribute('aria-expanded','false');
    main.querySelector('.c-name b').replaceWith(button);
    const children = c.holdings.map((h:any)=>{
      const detail=[h.bondType,h.ratio<1?'基金内占比 '+(h.ratio*100).toFixed(2)+'%':''].filter(Boolean).join(' · ');
      const child=row({t:'sub',n:holdingLabel(h),s:detail,amt:h.amount,pnl:h.pnl,ret:h.ret,w1:h.w1,m1:h.m1,annual:h.annual,years:h.years});
      child.hidden=true;
      return child;
    });
    button.addEventListener('click',()=>{
      const open=button.getAttribute('aria-expanded')!=='true';
      button.setAttribute('aria-expanded',String(open));
      children.forEach((child:HTMLElement)=>child.hidden=!open);
    });
  });

  if(byFund && audit) {
    for(const x of audit.closed||[]) {
      row({t:'sub closed',n:holdingLabel(x),s:'已清仓 · '+x.from+' – '+x.to,
        amt:0,pnl:x.gain,ret:x.ret,w1:x.w1,m1:x.m1,annual:x.annual,years:x.years});
    }
  }
  const scroll=el('div','allocation-scroll'); scroll.tabIndex=0; scroll.setAttribute('role','region'); scroll.setAttribute('aria-label',a.name+'明细'); scroll.append(gt);box.append(el('div','swipe-note','左右滑动查看更多 →'),scroll);
  const info=el('details','basis');
  if(!byFund){
    info.append(el('summary',null,'计算口径'),el('p',null,'合计收益率为盈亏除以净投入，近一周（7个自然日）、近月、各年及年化按时间加权净值计算。沪深300以华泰柏瑞 ETF（510300）含分红再投资收益为基准。大类按已披露持仓估算，基金内部现金计入债券，仅账户可用现金单列。兴全和中欧按 2026 年中报估算，债券合并中债、美债及其他境外债，按每日合计金额和损益计算分期收益。外债收益按子基金人民币净值估算，缺失时以同类基金代替。境内股票（含宽基、双创50、科创50及主动权益）合并计入 A 股并承担剩余损益。'));
    box.append(info);
    return;
  }
  info.append(el('summary',null,'计算口径'),el('p',null,'合计收益率为盈亏除以净投入，近一周（7个自然日）、近月、各年及年化按时间加权净值计算。单只基金近一周、近一月及各年按持有期间盈亏除以期初市值与期间买入额之和，计入卖出回款。满一年显示年化。比特币及 QQQon 按行情和汇率估值。'));
  box.append(info);

  if(!audit||audit.status!=='OK') box.append(el('p','note','部分数据尚未完成对账，请以账户明细为准。'));
  else if(audit.date<data.asOf) box.append(el('p','note','分期收益归因截至 '+audit.date+'，次日 06:00 自动更新。'));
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
    for(const y of allYears) annual.append(el('span',null,y+' 投入 ¥'+amountText(deposits[y]||0)));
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
let currentData: any = null;
let pendingEntryId: string | null = null;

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
  currentData = data;
  syncLedgerForm(data);
  renderHero(C, data);
  renderPerf(data,curve);
  renderAccount(data, C);
  renderAccount(data,C,true);
  const allocation=pageAllocation(data);
  const weekly=$('weekly'), {btc='',us=''}=weekly.dataset;
  $('week-date').textContent='持仓 '+data.asOf;
  const state=JSON.parse(weekly.dataset.state!);
  const pos=us.split(' → ')[1], outside=btc.startsWith('窗口外');
  const plan=personalTarget(state.wide,state.growth,pos,outside?false:null as any);
  const cnDetail=personalTarget(state.wide,state.growth,'中债',false)!;
  const group=(id:string)=>allocation.classes.find((c:any)=>c.id===id);
  const percent=(n:number)=>Number(n.toFixed(2))+'%';
  const fmtAmt=(n:number)=>money(Math.round(Math.abs(n)),0)+' 元';
  const rowIds=['cn-stock','bonds','us-stock','gold','btc'];
  const actualAmt=rowIds.map(id=>group(id)?.amt||0);
  const tradableAmt=rowIds.map(id=>group(id)?.tradableAmt??(group(id)?.amt||0));
  const lockedAmt=rowIds.map(id=>group(id)?.lockedAmt||0);
  const actual=rowIds.map(id=>group(id)?.act||0);
  const target=[plan?.weights[0],plan?.weights[1],pos==='中债'?0:budgets()[2],budgets()[3],outside?0:budgets()[4]];
  const rbTarget=target.every((v): v is number=>v!=null)?target:budgets();
  const cashGroup=group('cash');
  const liquidCash=cashGroup?.liquidAmt||0, fundCash=cashGroup?.lockedAmt||0;
  $('exposure-note').textContent=liquidCash>0||fundCash>0
    ? ['可用现金 '+percent(liquidCash/allocation.total*100)+'（'+fmtAmt(liquidCash)+'）→ 0%',
       fundCash>0?'基金穿透现金 '+fmtAmt(fundCash)+'（不计入可买资金）':''].filter(Boolean).join('　')
    : '';
  const gaps=[state.wideGap||state.growthGap,state.missing||!outside,!pos,false,!outside];
  const actions=weekly.querySelectorAll<HTMLElement>('[data-action]');
  const weights=weekly.querySelectorAll<HTMLElement>('[data-actual]');
  const usMatch=group('us-stock').holdings.some((h:any)=>h.amount>0&&(pos==='QQQ'?/纳斯达克|纳指|QQQ/i:/标普|SPY/i).test(h.name));
  const yearInfo=actions[5].closest('tr')!.querySelector('.week-info')!;
  const forms=weekly.querySelectorAll('form');
  const yearForm=forms[1];
  if(yearForm){
    names.forEach((_,i)=>{
      const inp=yearForm.querySelector<HTMLInputElement>(`input[name="v${i}"]`);
      if(inp) inp.value=String(Math.round(actualAmt[i]));
    });
  }
  const reviewTarget=(amounts:number[], targetW:number[])=>{
    if(amounts.length!==5||amounts.some(x=>!Number.isFinite(x)||x<0))return null;
    const sum=amounts.reduce((a,b)=>a+b,0);
    if(!sum||!Number.isFinite(sum))return null;
    const changes=targetW.map((w,i)=>w*sum/100-amounts[i]);
    const max=Math.max(...changes.map(x=>Math.abs(x)))*100/sum;
    return {max,changes,trigger:max>=10-1e-9};
  };
  const showYear=(customAmounts?:number[])=>{
    if(customAmounts){
      const r=reviewTarget(customAmounts,rbTarget);
      yearInfo.textContent='试算余额\n按当前目标仓位（≥10%）';
      if(!r){actions[5].textContent='待填余额';weights[5].textContent='待核对';return;}
      const lines=r.changes.map((x:number,i:number)=>Math.round(Math.abs(x))>0?names[i]+(x>0?' 买入 ':' 卖出 ')+fmtAmt(x):'').filter(Boolean);
      actions[5].textContent=r.trigger?'触发再平衡\n'+lines.join('\n'):'—';
      const sum=customAmounts.reduce((a,b)=>a+b,0);
      weights[5].replaceChildren(el('small',null,'最大偏离 '+Number(r.max.toFixed(2))+' 个百分点'),...customAmounts.flatMap((v,i)=>v===0&&rbTarget[i]===0?[]:[el('small',null,names[i]+' '+percent(v/sum*100)+' → '+(r.trigger?percent(rbTarget[i]):'不变'))]));
      return;
    }
    const rb=annualRebalance(allocation,rbTarget);
    yearInfo.textContent='实盘持仓 · '+data.asOf+'\n按当前目标仓位（≥10%）';
    if(!rb){actions[5].textContent='待核对';weights[5].textContent='待核对';return;}
    const lines=rb.actions.map((a:any,i:number)=>a.adjust?names[i]+(a.side==='buy'?' 买入 ':' 卖出 ')+fmtAmt(a.absYuan):'').filter(Boolean);
    actions[5].textContent=rb.trigger&&lines.length?'触发再平衡\n'+lines.join('\n'):'—';
    const items=rb.amounts.flatMap((v:number,i:number)=>v===0&&rbTarget[i]===0?[]:[el('small',null,names[i]+' '+percent(rb.actualPct[i])+' → '+(rb.trigger?percent(rbTarget[i]):'不变'))]);
    if(rb.cash>0) items.push(el('small',null,'可用现金 '+percent(rb.cash/rb.total*100)+' → 0%'));
    weights[5].replaceChildren(el('small',null,'最大可调偏离 '+Number(rb.max.toFixed(2))+' 个百分点'),...items);
  };
  showYear();
  const tradePlan=target.every((v): v is number=>v!=null)?planTrades(allocation,target):null;
  actions.forEach((node,j)=>{
    if(j===5)return;
    const pending=!!gaps[j]||!allocation.total||target[j]==null;
    const goal=target[j];
    weights[j].textContent=(allocation.total?percent(actual[j]):'—')+' → '+(pending||goal==null?'待核对':percent(goal));
    if(j===0&&!pending){
      const detail=['低波红利 '+percent(cnDetail.dividend)+' · 宽基/双创50 '+percent(cnDetail.widePct),'财通 '+percent(cnDetail.growthPct)];
      if(lockedAmt[0]>0&&allocation.total) detail.push('含持有期锁定 '+percent(lockedAmt[0]/allocation.total*100));
      weights[j].append(el('small',null,detail.join('\n')));
    }
    if(pending){node.textContent='信号待核对';return;}
    const act=tradePlan?tradePlan.actions[j]:tradeAction(actualAmt[j],goal!,allocation.total,{tradableAmt:tradableAmt[j]})!;
    if(j!==0&&act.lockedCapped&&lockedAmt[j]>0&&allocation.total){
      weights[j].append(el('small',null,'含持有期锁定 '+percent(lockedAmt[j]/allocation.total*100)));
    }
    if(act.cashCapped&&act.adjust){
      weights[j].append(el('small',null,'按可用资金买至 '+percent(act.feasiblePct)));
    }
    const op=act.side==='buy'?'买入 '+fmtAmt(act.absYuan):'卖出 '+fmtAmt(act.absYuan);
    if(!act.adjust){
      node.textContent=(j===2&&pos!=='中债'&&actualAmt[2]>0&&!usMatch)?'换仓至 '+pos:'—';
      return;
    }
    if(j===0||j===1||j===4){
      node.textContent=op;
    }else if(j===2){
      if(pos==='中债') node.textContent=op+'\n转中债';
      else if(act.side==='buy') node.textContent='买入 '+pos+' '+fmtAmt(act.absYuan);
      else node.textContent=op+(usMatch?'\n保留 '+pos:'\n核对标的 · '+pos);
    }else{
      node.textContent=op+'\n转中债';
    }
  });
  const saved=Array.from(actions,a=>a.textContent);
  const showTrials=()=>{
    const [cn,yr]=[...forms].map(f=>f.querySelector('output')!.value);
    actions.forEach((cell,j)=>{
      if(j===5)return;
      cell.textContent=saved[j];
      const change=yr.split(' ｜ ').find(t=>t.startsWith(names[j]+' '));
      if(change)cell.append(el('small','scenario','年末试算 · '+change.slice(names[j].length+1)));
      if(j===0&&cn)cell.append(el('small','scenario','试算 · '+cn));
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
        const values=names.map((_,i)=>Number(f.get('v'+i)));showYear(values); const r=reviewTarget(values,rbTarget);
        output.value=!r?'请输入有效余额':!r.trigger?'不操作 · 最大偏离 '+r.max.toFixed(1)+' 个百分点':
          r.changes.map((x:number,j:number)=>Math.round(Math.abs(x))>0?names[j]+(x>0?' 买入 ':' 卖出 ')+fmtAmt(x):'').filter(Boolean).join(' ｜ ');
      }
      showTrials();
    };
  });
  spotlight();
  // 页面数据会被粒子层读取位置，渲染完通知一次尺寸变化
  window.dispatchEvent(new Event('resize'));
}

/* ===== 手动记账 ===== */
function beijingToday() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}
function makeEntryId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function eligibleHoldings(data: any, account: string) {
  const rows = (data?.holdings || []).filter((h: any) => h.account === account && h.code);
  const counts = new Map<string, number>();
  for (const h of rows) counts.set(h.code, (counts.get(h.code) || 0) + 1);
  return rows.filter((h: any) => counts.get(h.code) === 1 && Number.isFinite(h.units) && Number.isFinite(h.cost) && !h.pending && !h.proxy);
}
function setLedgerOpen(open: boolean) {
  const panel = $('ledger-panel'), btn = $('ledger-toggle');
  panel.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) setTimeout(() => ($('l-amount') as HTMLInputElement).focus(), 20);
}
function updateLedgerFields() {
  if (!currentData) return;
  const kind = ($('l-kind') as HTMLSelectElement).value;
  const account = ($('l-account') as HTMLSelectElement).value;
  const holdingSel = $('l-holding') as HTMLSelectElement;
  const classSel = $('l-class') as HTMLSelectElement;
  const unitsEl = $('l-units') as HTMLInputElement;
  const navEl = $('l-nav') as HTMLInputElement;
  const codeEl = $('l-code') as HTMLInputElement;
  const nameEl = $('l-name') as HTMLInputElement;
  const isTrade = kind !== 'deposit';
  const isBuy = kind === 'buy';

  $('l-trade-fields').hidden = !isTrade;
  $('l-nav-wrap').hidden = !isBuy;

  const list = eligibleHoldings(currentData, account);
  const prevHolding = holdingSel.value;
  holdingSel.replaceChildren();
  for (const h of list) {
    const opt = document.createElement('option');
    opt.value = h.code;
    opt.textContent = `${h.name}（${h.code} · ${h.units} 份）`;
    holdingSel.appendChild(opt);
  }
  if (isBuy) {
    const opt = document.createElement('option');
    opt.value = '__new__';
    opt.textContent = '+ 新增基金';
    holdingSel.appendChild(opt);
  } else if (!list.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '当前账户无可记账持仓';
    opt.disabled = true;
    opt.selected = true;
    holdingSel.appendChild(opt);
  }
  if ([...holdingSel.options].some(o => o.value === prevHolding && !o.disabled)) holdingSel.value = prevHolding;

  const isNewFund = isBuy && holdingSel.value === '__new__';
  $('l-new-fund').hidden = !isNewFund;
  const prevClass = classSel.value;
  classSel.replaceChildren();
  for (const c of (currentData.accounts?.[account]?.classes || []).filter((x: any) => !x.hidden)) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name;
    classSel.appendChild(opt);
  }
  if ([...classSel.options].some(o => o.value === prevClass)) classSel.value = prevClass;

  holdingSel.required = isTrade;
  unitsEl.required = isTrade;
  navEl.required = isBuy;
  codeEl.required = isNewFund;
  nameEl.required = isNewFund;
  classSel.required = isNewFund;

  const acc = currentData.accounts?.[account];
  const today = beijingToday();
  const picked = list.find((h: any) => h.code === holdingSel.value);
  const parts = [`当前待投资金 ${yuan(acc?.cash || 0, 2)}`];
  if (kind === 'sell' && picked) parts.push(`可卖份额 ${picked.units}`);
  parts.push(`可记日期 ${currentData.asOf} 至 ${today}`);
  $('l-hint').textContent = parts.join(' · ');
}
function syncLedgerForm(data: any) {
  $('ledger-toggle').hidden = false;
  const accSel = $('l-account') as HTMLSelectElement;
  const prevAcc = accSel.value;
  const keys = ['invest', 'pension'].filter(k => data.accounts?.[k]);
  accSel.replaceChildren();
  for (const k of keys) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = data.accounts[k].name || (k === 'pension' ? '个人养老金' : '理财账户');
    accSel.appendChild(opt);
  }
  if (keys.includes(prevAcc)) accSel.value = prevAcc;

  const dateEl = $('l-date') as HTMLInputElement;
  const today = beijingToday();
  dateEl.min = data.asOf;
  dateEl.max = today;
  if (!dateEl.value || dateEl.value < data.asOf || dateEl.value > today) {
    dateEl.value = today >= data.asOf ? today : data.asOf;
  }
  updateLedgerFields();
}

$('ledger-toggle').addEventListener('click', () => setLedgerOpen($('ledger-panel').hidden));
$('ledger-close').addEventListener('click', () => setLedgerOpen(false));
$('ledger-form').addEventListener('input', () => { pendingEntryId = null; });
$('l-kind').addEventListener('change', () => { pendingEntryId = null; updateLedgerFields(); });
$('l-account').addEventListener('change', () => { pendingEntryId = null; updateLedgerFields(); });
$('l-holding').addEventListener('change', () => { pendingEntryId = null; updateLedgerFields(); });
$('ledger-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentData || snapshotVersion == null) return;
  const kind = ($('l-kind') as HTMLSelectElement).value;
  const account = ($('l-account') as HTMLSelectElement).value;
  const date = ($('l-date') as HTMLInputElement).value;
  const amount = Number(($('l-amount') as HTMLInputElement).value);
  const btn = $('l-submit') as HTMLButtonElement;
  const msg = $('l-msg');
  const payload: Record<string, any> = { entryId: (pendingEntryId ||= makeEntryId()), kind, account, date, amount };

  if (kind !== 'deposit') {
    const holding = ($('l-holding') as HTMLSelectElement).value;
    if (!holding) { msg.className = 'msg err'; msg.textContent = '请先选择标的。'; return; }
    payload.units = Number(($('l-units') as HTMLInputElement).value);
    if (kind === 'buy') {
      payload.nav = Number(($('l-nav') as HTMLInputElement).value);
      if (holding === '__new__') {
        payload.code = ($('l-code') as HTMLInputElement).value.trim();
        payload.name = ($('l-name') as HTMLInputElement).value.trim();
        payload.classId = ($('l-class') as HTMLSelectElement).value;
      } else {
        payload.code = holding;
      }
    } else {
      payload.code = holding;
    }
  }

  const accName = currentData.accounts?.[account]?.name || (account === 'pension' ? '个人养老金' : '理财账户');
  const kindLabel = { deposit: '入金', buy: '买入', sell: '卖出' }[kind] || kind;
  btn.disabled = true; msg.className = 'msg'; msg.textContent = '保存中…';
  try {
    const r = await fetch('/api/me/data', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'if-match': `"${snapshotVersion}"` },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      msg.className = 'msg err';
      msg.textContent = j.error || `保存失败（${r.status}）`;
      if (r.status === 401) gate('login');
      else if (r.status === 409) { pendingEntryId = null; await load(); }
      return;
    }
    pendingEntryId = null;
    ($('l-amount') as HTMLInputElement).value = '';
    ($('l-units') as HTMLInputElement).value = '';
    ($('l-nav') as HTMLInputElement).value = '';
    ($('l-code') as HTMLInputElement).value = '';
    ($('l-name') as HTMLInputElement).value = '';
    await load();
    msg.className = 'msg ok';
    msg.textContent = `已记录 ${date} ${accName} ${kindLabel} ${yuan(amount, 2)}`;
  } catch {
    msg.className = 'msg err';
    msg.textContent = '网络不通，请重试（防重标识已保留，不会重复入账）。';
  } finally {
    btn.disabled = false;
  }
});

/* ===== 登录与导入 ===== */
function gate(state: 'login' | 'empty' | 'off' | 'error', text?: string) {
  currentData = null; snapshotVersion = null; pendingEntryId = null;
  $('ledger-toggle').hidden = true; $('ledger-toggle').setAttribute('aria-expanded', 'false');
  $('ledger-panel').hidden = true;
  ($('ledger-form') as HTMLFormElement).reset();
  $('l-msg').textContent = '';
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

