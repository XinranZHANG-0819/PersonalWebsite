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
