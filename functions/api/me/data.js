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
  const cashCorrection = d?.kind === 'cash-deposit-correction' ? d : null;
  if (cashCorrection) {
    if (!bySession) return privJson({ error: '请登录后导入现金补录。' }, 401);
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
  if (cashCorrection) {
    if (!old) return privJson({ error: '请先导入初始账本。' }, 409);
    d = structuredClone(old);
    const result = addHistoricalDeposit(d, cashCorrection);
    if (result === 'duplicate') return privJson({ ok: true, id: previous.id, asOf: old.asOf, duplicate: true });
    if (result) return fail(result);
    return saveSnapshot(db, previous, old, d);
  }
  if (!bySession && old && d.asOf < old.asOf) return privJson({ error: 'older snapshot' }, 409);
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
