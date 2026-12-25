// GET /api/me/data   读取最新一份资产数据（需要登录，或 ME_UPLOAD_TOKEN）
// PUT /api/me/data   上传一份新数据（登录后在页面上导入，或用 ME_UPLOAD_TOKEN 自动上传）；保留最近 60 份
import { hasDailyValuationIdentity } from '../../_lib/me-actions.js';
import { investedValue, ledgerIds, recordLedgerEntry } from '../../_lib/me-ledger.js';
import { fail, sameOrigin } from '../../_lib/util.js';
import { configured, hasSession, hasUploadToken, meDb, validateData, privJson } from '../../_lib/me.js';

const MAX_BYTES = 300 * 1024;

export async function onRequestGet({ request, env }) {
  if (!configured(env)) return privJson({ error: 'not configured' }, 503);
  // 登录后的页面，或带 ME_UPLOAD_TOKEN 的每日自动更新任务（先读最新一份，再改写上传）
  if (!(await hasSession(request, env)) && !(await hasUploadToken(request, env)) && !(await hasDailyValuationIdentity(request))) return privJson({ error: 'login required' }, 401);
  const db = await meDb(env);
  const row = await db.prepare('SELECT id, as_of, data, created_at FROM me_snapshots ORDER BY id DESC LIMIT 1').first();
  if (!row) return privJson({ data: null });
  const data = JSON.parse(row.data);
  data.daily = await restoreDaily(db, row.id, data);
  const archive = [];
  if (new URL(request.url).searchParams.get('history') === 'positions') {
    // Only authenticated valuation clients request the position history.
    const rows = await db.prepare(`SELECT data FROM me_snapshots WHERE id IN
      (SELECT MAX(id) FROM me_snapshots WHERE id <= ? GROUP BY as_of) ORDER BY as_of`).bind(row.id).all();
    for (const item of rows.results) {
      const { asOf, accounts, holdings, flows } = JSON.parse(item.data);
      archive.push({ asOf, accounts, holdings, flows });
    }
  }
  return privJson({ id: row.id, uploadedAt: row.created_at, data, ...(archive.length ? { archive } : {}) });
}

export async function onRequestPut({ request, env }) {
  if (!configured(env)) return privJson({ error: 'not configured' }, 503);
  const bySession = sameOrigin(request) && (await hasSession(request, env));
  const byLegacy = !bySession && await hasUploadToken(request, env);
  if (!bySession && !byLegacy) {
    if (!(await hasDailyValuationIdentity(request))) return privJson({ error: 'login required' }, 401);
    if (!request.headers.has('if-match')) return privJson({ error: 'snapshot version required' }, 428);
  }
  const text = await request.text();
  if (text.length > MAX_BYTES) return fail('数据太大', 413);
  let d;
  try { d = JSON.parse(text); } catch { return fail('不是合法的 JSON'); }
  const correction = d?.kind === 'cash-deposit-correction' ? addHistoricalDeposit :
    d?.kind === 'btc-purchase-correction' ? addHistoricalBtcPurchases : null;
  if (correction) {
    if (!bySession) return privJson({ error: '请登录后导入历史补录。' }, 401);
    if (!request.headers.has('if-match')) return privJson({ error: 'snapshot version required' }, 428);
  } else {
    const bad = validateData(d);
    if (bad) return fail(bad);
  }
  const db = await meDb(env);
  const previous = await db.prepare('SELECT id, data FROM me_snapshots ORDER BY id DESC LIMIT 1').first();
  const version = request.headers.get('if-match');
  if (version && version !== `"${previous?.id}"`) return privJson({ error: 'snapshot changed' }, 409);
  const old = previous ? JSON.parse(previous.data) : null;
  if (correction) {
    if (!old) return privJson({ error: '请先导入初始账本。' }, 409);
    const input = d;
    d = structuredClone(old);
    const result = correction(d, input);
    if (result === 'duplicate') return privJson({ ok: true, id: previous.id, asOf: old.asOf, duplicate: true });
    if (result) return fail(result);
    return saveSnapshot(db, previous, old, d);
  }
  if (!bySession && old && d.asOf < old.asOf) {
    // One-time transition from the Dec 25 run-date snapshot to the Dec 24 close.
    // Keep the old snapshot in history and retain the version and ledger checks.
    const closeMigration = !byLegacy && version && old.asOf === '2026-12-25' &&
      d.asOf === '2026-12-24' && Date.now() < Date.parse('2026-12-26T00:00:00+08:00') &&
      old.source?.startsWith('2026-12-25 自动估值') && d.source?.startsWith('2026-12-24 自动估值') &&
      JSON.stringify(old.flows) === JSON.stringify(d.flows) &&
      old.flows.every(f => f.date <= d.asOf) &&
      Object.keys(old.accounts).every(k => {
        const trades = old.accounts[k].trades || [];
        return trades.every(t => !t.date || t.date <= d.asOf) &&
          JSON.stringify(trades) === JSON.stringify(d.accounts[k]?.trades || []);
      });
    if (!closeMigration) return privJson({ error: 'older snapshot' }, 409);
  }
  const ids = new Set(ledgerIds(d));
  const previousIds = ledgerIds(old);
  if (previousIds.length && (!version || previousIds.some((id) => !ids.has(id)))) {
    return privJson({ error: '请从最新账本开始更新并保留已有手动记录。' }, 409);
  }
  return saveSnapshot(db, previous, old, d);
}

function addHistoricalDeposit(data, correction) {
  const { account, date, amount, entryId } = correction;
  const holdingAccount = ['invest', 'pension'].includes(account) ? data.accounts[account] : null;
  if (!holdingAccount || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(amount) || amount <= 0 || amount > 1e9 || Number(amount.toFixed(2)) !== amount ||
      typeof entryId !== 'string' || !/^[a-f0-9-]{36}$/.test(entryId)) return '现金补录格式不对';
  if (data.flows.some(flow => flow.account === account && flow.date === date && flow.amount === amount) ||
      ledgerIds(data).includes(entryId)) return 'duplicate';
  const history = data.accountDaily?.[account];
  if (!history?.some(row => row[0] === date) || date > data.asOf) return '补录日期须有日度估值';
  const adjustCash = value => Math.round((value + amount) * 100) / 100;
  holdingAccount.cash = adjustCash(holdingAccount.cash || 0);
  data.flows.push({ account, date, amount, entryId, backfilled: true });
  (holdingAccount.deposits ||= []).push({ date, amount });
  (holdingAccount.trades ||= []).push({
    entryId, date, name: '待投资金', side: '入金',
    amount: amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
  holdingAccount.trades.sort((a, b) => b.date.localeCompare(a.date));
  data.accountDaily[account] = history.map(row => row[0] >= date ? [row[0], row[1], adjustCash(row[2])] : row);
  data.monthly = data.monthly.map(row => row[0] >= date.slice(0, 7) ? [row[0], adjustCash(row[1])] : row);
  return null;
}

function addHistoricalBtcPurchases(data, { purchases, prices }) {
  const account = data.accounts.invest;
  const btc = data.holdings.filter(h => h.account === 'invest' && h.class === 'btc');
  const history = data.accountDaily?.invest;
  if (!account || btc.length !== 1 || !history?.length || !Array.isArray(purchases) || !purchases.length ||
      purchases.length > 31 || !prices || typeof prices !== 'object') return '比特币补录格式不对';
  const holding = btc[0];
  if (![holding.units, holding.amount, holding.cost].every(Number.isFinite)) return '现有比特币持仓缺少估值或成本';
  const dates = new Set(history.map(([date]) => date));
  const cents = value => Math.round(value * 100) / 100;
  const shares = value => Number(value.toFixed(8));
  const entryIds = new Set(ledgerIds(data));
  const tradeDates = new Set((holding.buys || []).map(([date]) => date));
  const added = [];
  for (const item of purchases) {
    const { date, cost, units, entryId } = item || {};
    if (typeof date !== 'string' || !dates.has(date) || date > data.asOf ||
        !Number.isFinite(cost) || cost <= 0 || cost > 1e9 || cost !== cents(cost) ||
        !Number.isFinite(units) || units <= 0 || units > 1e6 || units !== shares(units) ||
        typeof entryId !== 'string' || !/^[a-f0-9-]{36}$/.test(entryId)) return '补录交易格式不对或日期缺少估值';
    if (entryIds.has(entryId)) continue;
    if (tradeDates.has(date)) return '该日期已有比特币买入，请核对重复记录';
    entryIds.add(entryId);
    tradeDates.add(date);
    added.push({ date, cost, units, entryId });
  }
  if (!added.length) return 'duplicate';
  added.sort((a, b) => a.date.localeCompare(b.date));
  const first = added[0].date;
  const totals = new Map();
  let cost = 0, units = 0, index = 0;
  for (const [date, securities, cash] of history) {
    if (date < first) continue;
    while (index < added.length && added[index].date <= date) {
      cost = cents(cost + added[index].cost);
      units = shares(units + added[index++].units);
    }
    const price = prices[date];
    if (!Number.isFinite(price) || price <= 0 || price > 1e9 || cents(cash - cost) < 0) {
      return '补录区间缺少行情或现金不足';
    }
    totals.set(date, [date, cents(securities + units * price), cents(cash - cost)]);
  }
  const today = totals.get(data.asOf);
  if (!today || index !== added.length) return '补录区间缺少最新估值';
  const amount = cents(shares(holding.units + units) * prices[data.asOf]);
  const last = history.find(([date]) => date === data.asOf);
  today[1] = cents(last[1] - holding.amount + amount);
  holding.units = shares(holding.units + units);
  holding.cost = cents(holding.cost + cost);
  holding.amount = amount;
  holding.pnl = cents(amount - holding.cost);
  holding.ret = holding.cost > 0 ? cents(holding.pnl / holding.cost * 100) : null;
  holding.m1 = null;
  account.cash = today[2];
  for (const item of added) {
    (holding.buys ||= []).push([item.date, item.cost, item.units]);
    (account.trades ||= []).push({
      entryId: item.entryId, date: item.date, name: holding.name, side: '买入',
      units: item.units, cost: item.cost, backfilledBtc: true,
      amount: item.cost.toFixed(2), note: '成交金额为估算，数量已扣除 BTC 手续费',
    });
  }
  account.trades.sort((a, b) => b.date.localeCompare(a.date));
  data.accountDaily.invest = history.map(row => totals.get(row[0]) || row);
  const monthlyAdjustments = new Map();
  for (const row of history) {
    const corrected = totals.get(row[0]);
    if (corrected) monthlyAdjustments.set(row[0].slice(0, 7), cents(corrected[1] + corrected[2] - row[1] - row[2]));
  }
  data.monthly = data.monthly.map(([month, value]) => [month, cents(value + (monthlyAdjustments.get(month) || 0))]);
  return null;
}

export async function onRequestPost({ request, env }) {
  if (!configured(env)) return privJson({ error: 'not configured' }, 503);
  if (request.headers.get('origin') !== new URL(request.url).origin || !(await hasSession(request, env))) {
    return privJson({ error: '请登录后记账。' }, 401);
  }
  const text = await request.text();
  if (text.length > 4096) return privJson({ error: '记账请求太大。' }, 413);
  let entry;
  try { entry = JSON.parse(text); } catch { return privJson({ error: '记账格式有误。' }, 400); }
  if (!entry || typeof entry.entryId !== 'string' || !/^[a-f0-9-]{36}$/.test(entry.entryId)) {
    return privJson({ error: '记账格式有误。' }, 400);
  }
  const db = await meDb(env);
  const previous = await db.prepare('SELECT id, data FROM me_snapshots ORDER BY id DESC LIMIT 1').first();
  if (!previous) return privJson({ error: '请先导入初始账本。' }, 409);
  const old = JSON.parse(previous.data);
  if (ledgerIds(old).includes(entry.entryId)) return privJson({ ok: true, id: previous.id, asOf: old.asOf });
  if (request.headers.get('if-match') !== `"${previous.id}"`) {
    return privJson({ error: '账本已更新，请核对最新数据后再提交。' }, 409);
  }
  const d = structuredClone(old);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const bad = recordLedgerEntry(d, entry, today);
  if (bad) return privJson({ error: bad }, 400);
  return saveSnapshot(db, previous, old, d);
}

// Earlier versions kept full snapshots in D1 without copying them into the daily series.
async function restoreDaily(db, latestId, data, previous) {
  const daily = new Map(previous?.daily || []);
  const priorEntries = new Set((previous?.flows || []).map(flow => flow.entryId));
  for (const flow of data.flows) {
    if (!flow.backfilled || !flow.entryId || priorEntries.has(flow.entryId)) continue;
    for (const [date, total] of daily) {
      if (date >= flow.date) daily.set(date, Math.round((total + flow.amount) * 100) / 100);
    }
  }
  const previousBtcTrades = new Set((previous?.accounts.invest?.trades || []).map(t => t.entryId));
  if (previous && (data.accounts.invest?.trades || []).some(t => t.backfilledBtc && !previousBtcTrades.has(t.entryId))) {
    const oldMarks = new Map((previous.accountDaily?.invest || []).map(([date, value, cash]) => [date, value + cash]));
    for (const [date, value, cash] of data.accountDaily?.invest || []) {
      if (daily.has(date) && oldMarks.has(date)) daily.set(date, Math.round((daily.get(date) + value + cash - oldMarks.get(date)) * 100) / 100);
    }
  }
  for (const [date, value] of data.daily || []) if (!daily.has(date)) daily.set(date, value);
  const archive = await db.prepare(`
    SELECT as_of, data FROM me_snapshots
    WHERE id IN (
      SELECT MAX(id) FROM me_snapshots WHERE id <= ? AND as_of < ? GROUP BY as_of
    )
    ORDER BY as_of DESC LIMIT 60
  `).bind(latestId, data.asOf).all();
  for (const row of archive.results) {
    if (!daily.has(row.as_of)) daily.set(row.as_of, investedValue(JSON.parse(row.data)));
  }
  daily.set(data.asOf, investedValue(data));
  return [...daily].filter(([date]) => date <= data.asOf)
    .sort(([a], [b]) => a.localeCompare(b)).slice(-3660);
}

async function saveSnapshot(db, previous, old, d) {
  d.daily = await restoreDaily(db, previous?.id || 0, d, old);
  // Retain per-account history across manual entries and older imports.
  const history = d.accountDaily ||= {};
  for (const key of ['invest', 'pension']) {
    const points = new Map();
    for (const row of [...(old?.accountDaily?.[key] || []), ...(history[key] || [])]) {
      if (Array.isArray(row) && row.length === 3 && row[0] < d.asOf &&
          Number.isFinite(row[1]) && Number.isFinite(row[2])) points.set(row[0], row);
    }
    if (d.accounts[key]) {
      const holdings = d.holdings.filter(h => h.account === key).reduce((sum, h) => sum + h.amount, 0);
      points.set(d.asOf, [d.asOf, Math.round(holdings * 100) / 100, d.accounts[key].cash || 0]);
    }
    history[key] = [...points.values()].sort((a, b) => a[0].localeCompare(b[0]));
  }
  const encoded = JSON.stringify(d);
  if (new TextEncoder().encode(encoded).length > MAX_BYTES) return fail('数据太大', 413);
  const row = await db.prepare(`INSERT INTO me_snapshots (as_of, data)
    SELECT ?, ? WHERE COALESCE((SELECT MAX(id) FROM me_snapshots), 0) = ? RETURNING id`)
    .bind(d.asOf, encoded, previous?.id || 0).first();
  if (!row) return privJson({ error: 'snapshot changed' }, 409);
  await db.prepare('DELETE FROM me_snapshots WHERE id NOT IN (SELECT id FROM me_snapshots ORDER BY id DESC LIMIT 60)').run();
  return privJson({ ok: true, id: row.id, asOf: d.asOf }, 201);
}
