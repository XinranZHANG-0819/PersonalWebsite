const roundMoney = (value) => Math.round(value * 100) / 100;
const roundUnits = (value) => Number(value.toFixed(8));
const accountKeys = ['invest', 'pension'];

export const ledgerIds = (data) => accountKeys.flatMap((key) =>
  (data?.accounts[key]?.trades || []).flatMap((trade) => trade.entryId ? [trade.entryId] : []));
export const investedValue = (data) => roundMoney(accountKeys.reduce((sum, key) =>
  sum + (data.accounts[key]?.cash || 0) + data.holdings
    .filter((holding) => holding.account === key)
    .reduce((value, holding) => value + holding.amount, 0), 0));

export function recordLedgerEntry(data, entry, today) {
  const { kind, account, date, amount, entryId, units, code, nav } = entry;
  const a = accountKeys.includes(account) ? data.accounts[account] : null;
  if (!a) return '请选择已有账户。';
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ||
      date < data.asOf || date > today) return '日期须介于当前账本日期与今天之间。';
  if (!Number.isFinite(amount) || amount <= 0 || amount !== roundMoney(amount) || amount > 1e9) return '请输入有效金额，最多两位小数。';

  let name = '待投资金';
  if (kind === 'deposit') {
    a.cash = roundMoney((a.cash || 0) + amount);
    data.flows.push({ account, date, amount });
    (a.deposits ||= []).push({ date, amount });
  } else {
    if (!['buy', 'sell'].includes(kind)) return '请选择有效的记账类型。';
    if (!Number.isFinite(units) || units <= 0 || units !== roundUnits(units) || units > 1e12) return '请输入有效份额，最多八位小数。';
    const matches = data.holdings.filter((h) => h.account === account && h.code === code);
    if (matches.length > 1) return '同一代码有多笔独立持仓，请用数据导入更新。';
    const holding = matches[0];
    if (holding && (!Number.isFinite(holding.units) || !Number.isFinite(holding.cost) || holding.pending || holding.proxy)) {
      return '这笔持仓使用估算或仍在确认中，请用数据导入更新。';
    }

    if (kind === 'buy') {
      if (amount > (a.cash || 0)) return '待投资金不足，请先登记入金。';
      if (!Number.isFinite(nav) || nav <= 0 || nav > 1e9 || !Number.isFinite(units * nav) || units * nav > 1e12) return '请输入成交确认单上的单位净值。';
      let h = holding;
      if (!h) {
        if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return '新基金需要填写六位基金代码。';
        name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!name || name.length > 80 || !a.classes?.some((c) => c.id === entry.classId && !c.hidden)) return '请填写基金名称并选择资产分类。';
        h = { account, code, name, class: entry.classId, units: 0, amount: 0, cost: 0, fee: 0, buys: [] };
        data.holdings.push(h);
      }
      name = h.name;
      h.units = roundUnits(h.units + units);
      h.cost = roundMoney(h.cost + amount);
      if (!h.navDate || h.navDate <= date) {
        h.amount = roundMoney(h.units * nav);
        h.navDate = date;
      } else {
        h.amount = roundMoney(h.amount + units * nav);
      }
      (h.buys ||= []).push([date, amount, units]);
      a.cash = roundMoney((a.cash || 0) - amount);
      h.pnl = roundMoney(h.amount - h.cost);
      h.ret = h.cost ? roundMoney(h.pnl / h.cost * 100) : null;
      h.m1 = null;
    } else {
      if (!holding || units > roundUnits(holding.units)) return '卖出份额不能超过持有份额。';
      name = holding.name;
      const remaining = roundUnits(holding.units - units);
      const fraction = remaining / holding.units;
      const remainingCost = roundMoney(holding.cost * fraction);
      const realized = roundMoney(amount - (holding.cost - remainingCost));
      const extra = a.extra ||= [];
      let realizedRow = extra.find((row) => row.kind === 'ledger-realized');
      if (!realizedRow) {
        realizedRow = { name: '已实现交易收益', kind: 'ledger-realized', pnl: 0 };
        extra.push(realizedRow);
      }
      realizedRow.pnl = roundMoney(realizedRow.pnl + realized);
      a.cash = roundMoney((a.cash || 0) + amount);
      if (remaining === 0) {
        data.holdings.splice(data.holdings.indexOf(holding), 1);
      } else {
        holding.units = remaining;
        holding.cost = remainingCost;
        holding.amount = roundMoney(holding.amount * fraction);
        holding.buys = (holding.buys || []).map(([d, cost, u]) => Number.isFinite(u)
          ? [d, cost * fraction, u * fraction] : [d, cost * fraction]);
        holding.pnl = roundMoney(holding.amount - holding.cost);
        holding.ret = holding.cost ? roundMoney(holding.pnl / holding.cost * 100) : null;
        holding.m1 = null;
      }
    }
  }
  (a.trades ||= []).unshift({ entryId, date, name, ...(kind === 'deposit' ? {} : { code, units, ...(kind === 'buy' ? { nav } : {}) }), side: { deposit: '入金', buy: '买入', sell: '卖出' }[kind],
    amount: amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });

  data.asOf = date;
  const month = date.slice(0, 7);
  const monthIndex = data.monthly.findIndex(([key]) => key === month);
  const point = [month, investedValue(data)];
  if (monthIndex === -1) data.monthly.push(point);
  else data.monthly[monthIndex] = point;
  data.source = '含手动记账，各持仓按最近可用净值估算';
  return null;
}
