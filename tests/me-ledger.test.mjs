import { test } from 'node:test';
import assert from 'node:assert/strict';
import { investedValue, ledgerIds, recordLedgerEntry } from '../functions/_lib/me-ledger.js';
import { annualBudget, annualDeposits } from '../src/scripts/me-allocation.mjs';
import { dailyLedger } from '../src/scripts/daily-ledger.mjs';

function makeSnapshot() {
  return {
    asOf: '2026-12-31',
    accounts: {
      invest: { name: '理财账户', cash: 100, classes: [{ id: 'cn-wide', name: 'A股宽基' }], deposits: [], trades: [], extra: [] },
      pension: { name: '个人养老金', cash: 50, classes: [{ id: 'bonds', name: '国内债' }], deposits: [], trades: [], extra: [] },
    },
    holdings: [
      { account: 'invest', code: '000001', name: '示例宽基', class: 'cn-wide', units: 100, amount: 200, cost: 180, navDate: '2026-12-31', buys: [['2026-06-01', 180, 100]] },
    ],
    flows: [
      { account: 'invest', date: '2026-06-01', amount: 280 },
      { account: 'pension', date: '2026-06-01', amount: 50 },
    ],
    monthly: [['2026-12', 350]],
    accountDaily: {
      invest: [['2026-12-31', 200, 100]],
      pension: [['2026-12-31', 0, 50]],
    },
  };
}

test('跨年双账户入金正确更新现金、年度投入与 TWR', () => {
  const data = makeSnapshot();
  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';

  assert.equal(recordLedgerEntry(data, { entryId: id1, kind: 'deposit', account: 'pension', date: '2027-01-01', amount: 500 }, '2026-12-31'), '日期须介于当前账本日期与今天之间。');
  assert.equal(recordLedgerEntry(data, { entryId: id1, kind: 'deposit', account: 'pension', date: '2027-01-01', amount: 500 }, '2027-01-01'), null);
  assert.equal(recordLedgerEntry(data, { entryId: id2, kind: 'deposit', account: 'invest', date: '2027-01-01', amount: 700 }, '2027-01-01'), null);

  assert.equal(data.asOf, '2027-01-01');
  assert.equal(data.accounts.pension.cash, 550);
  assert.equal(data.accounts.invest.cash, 800);
  assert.equal(investedValue(data), 1550);
  assert.deepEqual(data.monthly.at(-1), ['2027-01', 1550]);
  assert.deepEqual(ledgerIds(data).sort(), [id1, id2]);

  const deposits = annualDeposits(data);
  assert.equal(deposits['2027'], 1200);
  assert.equal(annualBudget, 24000);

  const { series } = dailyLedger(data);
  assert.equal(series.at(-1).date, '2027-01-01');
  assert.equal(series.at(-1).r, 0);
});

test('手动买入与卖出校验现金与份额并记录已实现收益', () => {
  const data = makeSnapshot();
  assert.equal(
    recordLedgerEntry(data, { entryId: '33333333-3333-4333-8333-333333333333', kind: 'buy', account: 'invest', date: '2027-01-01', code: '000001', amount: 200, units: 100, nav: 2 }, '2027-01-01'),
    '待投资金不足，请先登记入金。',
  );
  assert.equal(
    recordLedgerEntry(data, { entryId: '44444444-4444-4444-8444-444444444444', kind: 'buy', account: 'invest', date: '2027-01-01', code: '000001', amount: 100, units: 50, nav: 2 }, '2027-01-01'),
    null,
  );
  assert.equal(data.accounts.invest.cash, 0);
  assert.equal(data.holdings[0].units, 150);

  assert.equal(
    recordLedgerEntry(data, { entryId: '55555555-5555-4555-8555-555555555555', kind: 'sell', account: 'invest', date: '2027-01-01', code: '000001', amount: 110, units: 50 }, '2027-01-01'),
    null,
  );
  assert.equal(data.accounts.invest.cash, 110);
  assert.equal(data.holdings[0].units, 100);
  assert.equal(data.accounts.invest.extra.find((x) => x.kind === 'ledger-realized')?.pnl, 16.67);
});
