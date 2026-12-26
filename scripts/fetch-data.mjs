// 抓取行情并写入 src/data/markets.json。
//   node scripts/fetch-data.mjs          从 Yahoo Finance 抓取（需要联网）
//   node scripts/fetch-data.mjs --demo   生成示例数据（离线预览用）
// 单个品种抓取失败时，保留它上一次的数据，不会让整个看板空掉。
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'src/data/markets.config.json');
const outPath = path.join(root, 'src/data/markets.json');
const demo = process.argv.includes('--demo');

const config = JSON.parse(await readFile(configPath, 'utf8'));
let previous = { series: {} };
try { previous = JSON.parse(await readFile(outPath, 'utf8')); } catch {}

const fmtDate = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

const cutoff = new Date(Date.now() - 16*3600000).toISOString().slice(0,10);
for (const item of Object.values(previous.series)) item.points=item.points.filter(([d])=>d<=cutoff);
async function fromYahoo(symbol, adjusted = false, span='10y') {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${span}&interval=1d`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (personal-website data fetcher)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error(json?.chart?.error?.description || 'empty result');
  const adj = adjusted ? r.indicators.adjclose?.[0]?.adjclose : null;
  if (adjusted && ['SPY','QQQ'].includes(symbol) && !adj?.length) throw new Error('adjusted data unavailable');
  const closes = adj ?? r.indicators.quote[0].close;
  const points = [];
  r.timestamp.forEach((ts, i) => {
    const v = closes[i];
    if (typeof v === 'number' && Number.isFinite(v)) points.push([fmtDate(ts), Math.round(v * 1e4) / 1e4]);
  });
  if (points.length < (span==='10y'?20:2)) throw new Error('too few points');
  const history = new Map(points.filter(([d,v])=>d<=cutoff && v>0));
  if(span==='10y' && !history.has(cutoff) && !symbol.endsWith('.SS') && !symbol.endsWith('.SZ')){
    for(const range of ['1mo','5d','3mo']){
      try{
        const recent=await fromYahoo(symbol,adjusted,range);
        const overlap=recent.filter(([d])=>history.has(d)).slice(-2);
        if(overlap.length!==2 || overlap.some(([d,v])=>Math.abs(history.get(d)/v-1)>.0001))continue;
        for(const [d,v] of recent)if(!history.has(d))history.set(d,v);
        if(history.has(cutoff))break;
      }catch(e){console.warn(symbol,range,e.message)}
    }
  }
  if(symbol==='BTC-USD' && span==='10y' && !history.has(cutoff)){
    // A completed final UTC hourly bar can precede the daily archive.
    const end=Date.parse(cutoff+'T00:00:00Z')+86400000;
    if(Date.now()>=end)try{
      const resp=await fetch('https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?range=5d&interval=1h',
        {headers:{'User-Agent':'Mozilla/5.0 (personal-website data fetcher)'}});
      const bars=(await resp.json()).chart.result[0];
      if(bars.meta.symbol!=='BTC-USD')throw Error('unexpected symbol');
      const i=bars.timestamp.indexOf(end/1000-3600);
      const last=bars.indicators.quote[0].close[i];
      if(i>=0 && Number.isFinite(last)&&last>0 && bars.timestamp.at(-1)>=end/1000){
        history.set(cutoff,Math.round(last*1e4)/1e4);
        console.log('BTC-USD completed UTC hourly close',cutoff,last);
      }
    }catch(e){console.warn('BTC hourly:',e.message)}
  }
  if(symbol==='BTC-USD' && span==='10y' && !history.has(cutoff)){
    const end=Date.parse(cutoff+'T00:00:00Z')/1000+86400;
    const start=end-86400;
    const prev=history.get(fmtDate(start-86400));
    if(Date.now()/1000>=end && prev>0){
      const feeds=[
        ['Yahoo', 'https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?period1='+(start-3*86400)+'&period2='+end+'&interval=1d',json=>{
          const q=json.chart.result[0];
          if(q.meta.symbol!=='BTC-USD')throw Error('symbol mismatch');
          return q.timestamp.map((t,i)=>[t,q.indicators.quote[0].close[i]]);
        }],
        ['Coinbase','https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400',json=>json.map(row=>[row[0],row[4]])],
        ['Bitstamp','https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=86400&limit=7&exclude_current_candle=true',json=>json.data.ohlc.map(row=>[+row.timestamp,+row.close])]
      ];
      for(const [name,url,parse] of feeds){
        try{
          const res=await fetch(url,{signal:AbortSignal.timeout(12000),headers:{'User-Agent':'Mozilla/5.0 (personal-website data fetcher)'}});
          if(!res.ok)throw Error('HTTP '+res.status);
          const bars=new Map(parse(await res.json()));
          const price=bars.get(start),check=bars.get(start-86400);
          if(!Number.isFinite(check)||!Number.isFinite(price)||price<=0||Math.abs(check/prev-1)>.005||Math.abs(price/prev-1)>.3)throw Error('missing UTC close or overlap mismatch');
          history.set(cutoff,Math.round(price*1e4)/1e4);
          console.log('BTC-USD UTC completed',name,cutoff,price);
          break;
        }catch(e){console.warn('BTC-USD',name,e.message)}
      }
    }
  }
  // At 06:00 Beijing the prior UTC crypto candle is still open.
  if(symbol==='BTC-USD' && Date.now()<Date.parse(cutoff+'T00:00:00Z')+86400000)history.delete(cutoff);
  return [...history].sort(([a],[b])=>a.localeCompare(b));
}

// 确定性的伪随机，让示例数据每次生成都一样
function demoSeries(seed, start, drift, vol) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pts = [];
  const end = new Date('2026-10-05T00:00:00Z');
  let v = start;
  for (let i = 10 * 365; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 86400000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    v = Math.max(start * 0.2, v * (1 + drift + (rnd() - 0.5) * vol));
    pts.push([d.toISOString().slice(0, 10), Math.round(v * 1e4) / 1e4]);
  }
  return pts;
}
const demoParams = {
  spyTR:[51,200,.0002,.012],qqqTR:[52,120,.0003,.015],
  sh000985: [91, 4900, 0.0004, 0.016], sh000001: [11, 3000, 0.0004, 0.016], sh000300: [13, 3500, 0.0004, 0.018], sz399006: [17, 1900, 0.0003, 0.026],
  us10y: [19, 4.2, 0.0001, 0.02], spx: [23, 4500, 0.0006, 0.014], ndx: [29, 15500, 0.0007, 0.018],
  gold: [31, 2000, 0.0007, 0.012], usdcny: [37, 7.1, 0.00002, 0.003], btc: [41, 9000, 0.0016, 0.04], ief: [43, 90, 0.0001, 0.004],
};

const out = { updatedAt: new Date().toISOString(), demo, series: {} };
let failed = 0;
for (const s of config.series) {
  if (!demo && s.id==="sh000985") {
    if(previous.series[s.id])out.series[s.id]=previous.series[s.id];
    continue; // Verified against the 000985 reference close in fetch_cn.py
  }
  try {
    let points;
    if (demo) { const [seed, st, dr, vo] = demoParams[s.id]; points = demoSeries(seed, st, dr, vo); }
    else {
      // Yahoo 偶尔对个别指数只返回很少的点，重试几次
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try { points = await fromYahoo(s.symbol, !!s.adjusted); break; }
        catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1500 * attempt)); }
      }
      if (!points) throw lastErr;
    }
    const last=previous.series[s.id]?.points?.at(-1);
    if(!demo && last && points.at(-1)[0]<last[0])throw new Error('source regressed');
    out.series[s.id] = { points };
    console.log(`ok   ${s.id} (${points.length} points through ${points.at(-1)[0]})`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${s.id}: ${e.message}`);
    if (previous.series[s.id]) out.series[s.id] = previous.series[s.id];
  }
  if (!demo) await new Promise((r) => setTimeout(r, 400));
}
if (!Object.keys(out.series).length) { console.error('no data at all, not writing'); process.exit(1); }
if (!demo && previous.demo === false && failed === 0) out.demo = false;
await writeFile(outPath, JSON.stringify(out) + '\n');
console.log(`wrote ${outPath}${failed ? ` (${failed} failed, kept old data)` : ''}`);
