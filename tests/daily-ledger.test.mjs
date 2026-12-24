import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyLedger} from '../src/scripts/daily-ledger.mjs';
import {snapshot} from '../src/scripts/strategy.mjs';
test('首日费用不丢失，次日新增养老金不算收益，后续取现不算亏损',()=>{
 const data={asOf:'2026-01-02',accounts:{invest:{cash:5},pension:{cash:10}},
 holdings:[{account:'invest',amount:95},{account:'pension',amount:90}],
 flows:[{account:'invest',date:'2025-12-31',amount:100},{account:'pension',date:'2026-01-01',amount:100},{account:'invest',date:'2026-01-02',amount:-5}],
 accountDaily:{invest:[['2025-12-31',99,0],['2026-01-01',105,0]],pension:[['2026-01-01',90,10]]}};
 const {series}=dailyLedger(data);
 assert.equal(series[0].r,-.01);assert.equal(series[1].r,6/99);
 assert.equal(series[2].r,0);assert(Math.abs(series[2].cum-5)<1e-8);
});
test('月初跨年休市也读取上月末已确认的中位 PB，月中不改信号',()=>{
 const market={updatedAt:'2027-01-01T00:00:00Z',series:{sh000300:{points:[['2026-12-18',1],['2026-12-25',1],['2026-12-31',1]]}}};
 const samples=Array.from({length:71},(_,i)=>[new Date(Date.UTC(2021,1+i,0)).toISOString().slice(0,10),5]);
 const history={wide:[['2026-12-25',40]],temp:[['2026-12-25',24]],medianSamples:samples,leguCloses:[['2026-12-31',3]]};
 assert.equal(snapshot(market,history).state.growth,'borrow');
 market.updatedAt='2026-12-31T13:30:00Z';
 assert.equal(snapshot(market,history).state.growth,'empty');
});
