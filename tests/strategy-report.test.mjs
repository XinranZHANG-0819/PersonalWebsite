import {test} from 'node:test';
import assert from 'node:assert/strict';
import {review,cnStep,rotate,momentum,budgets} from '../src/scripts/strategy.mjs';
test('年度预算只在偏离达到十个百分点时触发',()=>{
 for(const f of [true,false])assert.equal(budgets(f).reduce((a,b)=>a+b),100);
 assert.equal(review([39.99,20.01,20,15,5]).trigger,false);
 assert.equal(review([40,20,20,15,5]).trigger,true);
 assert.deepEqual(review([45,20,20,15,0],true).changes,[-10,10,0,0,0]);
 assert.equal(review([0,0,0,0,0]),null);
});
test('入场、划转、还款和两阶段退出',()=>{
 assert.equal(cnStep('empty',20,55),'建半仓');
 assert.equal(cnStep('half',10,55),'满仓');
 assert.match(cnStep('full',5,25),/50%/);
 assert.match(cnStep('half',18,0),/100%/);
 assert.match(cnStep('all',35,20),/归还/);
 assert.match(cnStep('full',67,90),/清仓/);
 assert.match(cnStep('full',70,70),/减半/);
 assert.match(cnStep('sold',75,69),/清仓/);
});
test('月末双动量、严格大于五个百分点、缺失与月中读数',()=>{
 assert.equal(rotate('QQQ',10,5),'QQQ');
 assert.equal(rotate('QQQ',10.01,5),'SPY');
 assert.equal(rotate('SPY',0,-1),'中债');
 assert.equal(rotate('中债',0,1),'QQQ');
 const data={spyTR:{points:[['2025-12-31',100],['2026-12-31',120],['2027-01-20',70]]},qqqTR:{points:[['2025-12-31',100],['2026-12-31',110],['2027-01-20',180]]}};
 assert.equal(momentum(data,'2027-01-25').prev,'SPY');
 assert.equal(momentum(data,'2027-02-01'),null);
});

import {snapshot} from '../src/scripts/strategy.mjs';
import {readFileSync} from 'node:fs';
test('五个实盘指标分开取值，周中温度和月中 PB 不能覆盖检查日',()=>{
  const r=JSON.parse(readFileSync(new URL('../src/data/strategy-ranks.json',import.meta.url),'utf8'));
  const trim=key=>r[key].filter(([d])=>d<='2026-12-18');
  const plan=snapshot({updatedAt:'2026-12-23',demo:true},{medianSamples:trim('medianSamples'),wide:trim('wide'),temp:trim('temp').filter(([d])=>d<='2026-12-08'),growthDay:[['2026-12-18',19.82]]});
  assert.equal(plan.rows.length,5);
  assert.equal(plan.growth.at(-1)[1],43.84);
  assert.match(plan.monthText,/11-30.*49.3%/);
  assert.match(plan.wideText,/28.4%/);
  assert.match(plan.tempText,/12-04.*31.6/);
  assert.equal(plan.aligned,false);
  assert.match(plan.us,/8.40%.*6.78%/);
});
import {replay} from '../src/scripts/strategy.mjs';
test('日线不改变周五或月末持仓，缺周五温度时暂停',()=>{
 const dates=['2026-12-22','2026-12-25','2026-12-31'];
 const h={wide:[[dates[0],2],[dates[1],9]],temp:[[dates[0],92]]};
 const run=d=>replay(h,dates,new Map([[dates[2],18]]),d);
 assert.equal(run(dates[0]).wide,'half');
 assert.equal(run(dates[2]).missing,dates[1]);
 h.temp.push([dates[1],32]);
 assert.equal(run(dates[1]).wide,'full');
 assert.equal(run(dates[1]).growth,'empty');
 assert.equal(run(dates[2]).growth,'half');
});
