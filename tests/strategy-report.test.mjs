import {test} from 'node:test';
import assert from 'node:assert/strict';
import {review,cnStep,rotate,momentum,budgets} from '../src/scripts/strategy.mjs';
test('年度预算只在偏离达到十个百分点时触发',()=>{
 for(const f of [true,false])assert.equal(budgets(f).reduce((a,b)=>a+b),100);
 assert.deepEqual(budgets(false),[35,35,25,0,5]);
 assert.deepEqual(budgets(true),[35,40,25,0,0]);
 assert.equal(review([44.99,25.01,25,0,5]).trigger,false);
 assert.equal(review([45,25,25,0,5]).trigger,true);
 assert.deepEqual(review([45,30,25,0,0],true).changes,[-10,10,0,0,0]);
 assert.equal(review([0,0,0,0,0]),null);
});
test('入场、划转、取消 35% 中途还债与两阶段退出',()=>{
 assert.equal(cnStep('empty',20,55),'建半仓');
 assert.equal(cnStep('half',10,55),'满仓');
 assert.match(cnStep('full',5,25),/50%/);
 assert.match(cnStep('half',18,0),/100%/);
 assert.equal(cnStep('all',35,20),'保留原划转');
 assert.equal(cnStep('borrow',65,50),'保留原划转');
 assert.equal(cnStep('full',67,90),'保持原仓位');
 assert.match(cnStep('full',70,90),/清仓/);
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
  assert.match(plan.wideText,/28\.40%/);
  assert.match(plan.tempText,/前一交易日温度待更新/);
  assert.equal(plan.aligned,false);
  assert.match(plan.us,/8.40%.*6.78%/);
});
import {replay} from '../src/scripts/strategy.mjs';
test('日线不改变周五或月末持仓，缺前一交易日温度时暂停',()=>{
 const dates=['2026-12-24','2026-12-25','2026-12-31'];
 const h={wide:[[dates[0],2],[dates[1],9]],temp:[[dates[1],32]]};
 const run=d=>replay(h,dates,new Map([[dates[2],18]]),d);
 assert.equal(run(dates[0]).wide,'half');
 assert.equal(run(dates[2]).missing,dates[1]);
 h.temp.push([dates[0],92]);
 assert.equal(run(dates[1]).wide,'full');
 assert.equal(run(dates[1]).growth,'empty');
 assert.equal(run(dates[2]).growth,'half');
});
import {signal} from '../src/scripts/strategy.mjs';
test('两种退出均锁仓，极冷不得越过重启门槛，取消 35% 中途还债',()=>{
 for(const exit of [signal('sold',69,75),signal('full',70,90)]){
   assert.equal(exit.next,'locked');
   assert.equal(signal(exit.next,20.01,0).next,'locked');
   assert.equal(signal(exit.next,20,1).next,'half');
   assert.equal(signal(exit.next,5,0).next,'all');
 }
 assert.equal(signal('borrow',12,0).next,'all');
 assert.equal(signal('all',35,0).next,'all');
 assert.equal(signal('borrow',35,20).next,'borrow');
 assert.equal(signal('borrow',69.9,69.9).next,'borrow');
 assert.equal(signal('all',70,70).next,'sold');
 assert.equal(signal('borrow',70,90).next,'locked');
 assert.equal(signal('sold',70,70).next,'sold');
 assert.equal(signal('full',15,25).next,'full');
});
test('持仓转负且另一只为正时忽略缓冲',()=>{
 assert.equal(rotate('QQQ',1,-1),'SPY');
 assert.equal(rotate('SPY',-1,1),'QQQ');
 assert.equal(rotate('SPY',0,1),'SPY');
 assert.equal(rotate('QQQ',0,-1),'中债');
});
test('回放清仓后保持锁定，成长独立按月末计算',()=>{
 const d=['2026-12-25','2026-12-31','2027-01-01','2027-01-08'];
 const history={wide:[[d[0],70],[d[2],69],[d[3],21]],temp:[['2026-12-24',70],[d[0],70],[d[1],70],[d[2],0]]};
 const r=replay(history,["2026-12-24",...d],new Map([[d[1],10]]),d[3]);
 assert.equal(r.wide,'locked');assert.equal(r.growth,'full');
});
import {landing} from '../src/scripts/strategy.mjs';
test('归位后仅用自有底仓，各种信号合计均为 100%',()=>{
 assert.deepEqual(landing('half','empty','QQQ',false).weights,[13.125,61.875,25,0,0]);
 assert.deepEqual(landing('half','half','QQQ',false).weights,[17.5,57.5,25,0,0]);
 for(const four of [true,false]){
   assert.deepEqual(landing('all','all','中债',false,four).weights,[four?75:70,four?25:30,0,0,0]);
   for(const a of ['empty','locked','sold','half','full','borrow','all'])
    for(const b of ['empty','locked','sold','half','full','borrow','all']){
     const r=landing(a,b,'SPY',true,four);
     assert.equal(r.weights.reduce((x,y)=>x+y),100);
     assert.ok(r.weights[1]>=0);
     assert.equal(r.cn[0],2*r.cn[1]);
    }
 }
});
test('月末用乐咕 399006，排除月中预览和理杏仁日值',()=>{
 const r=JSON.parse(readFileSync(new URL('../src/data/strategy-ranks.json',import.meta.url),'utf8'));
 r.leguMonthEnds=[['2026-12-31',4.46]];
 r.medianDaily=[['2026-12-31',1]];
 const s=snapshot({updatedAt:'2027-01-04',demo:true,series:{sh000300:{points:[['2026-12-31',1],['2027-01-04',1]]}}},r);
 assert.equal(s.growth.some(([d])=>d==='2026-12-18'),false);
 assert.match(s.monthText,/2026-12-31/);
 assert.ok(s.growth.at(-1)[1]>1);
});

test('对称阈值与前一交易日，包括跨休市和月末',()=>{
 assert.equal(signal('half',20.01,0).next,'half');
 assert.equal(signal('borrow',23,-2).next,'borrow');
 assert.equal(signal('half',20,0).next,'all');
 assert.equal(signal('full',undefined,90).next,'full');
 const days=['2026-12-23','2026-12-25','2026-12-30','2026-12-31'];
 const history={wide:[[days[1],75]],temp:[[days[0],90],[days[1],45],[days[2],0],[days[3],90]]};
 const r=replay(history,days,new Map([[days[3],20]]),days[3]);
 assert.equal(r.wide,'locked'); assert.equal(r.growth,'all');
});
