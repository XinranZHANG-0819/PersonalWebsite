import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pageAllocation,equityBucket,isLockedHolding,personalTarget,tradeAction,annualRebalance} from '../src/scripts/me-allocation.mjs';

test('穿透后 A 股合并计入单一分类，其他资产不挪入 A 股',()=>{
 const holdings=['017386','001480','159781','588000','563020','159263','518850'].map(code=>({account:'invest',code,amount:100,cost:100,pnl:0}));
 const {classes,total}=pageAllocation({holdings,accounts:{invest:{cash:15}},asOf:'2026-12-21'});
 const find=id=>classes.find(x=>x.id===id);
 assert.equal(equityBucket({name:'华夏科创板50ETF'}),'growth');
 assert(!find('balanced') && !find('growth'));
 assert.equal(find('cn-stock').name,'A 股');
 assert.equal(find('cn-stock').target,35);
 assert.deepEqual(find('cn-stock').holdings.map(x=>x.code).sort(),['001480','017386','159263','159781','563020','588000']);
 assert(find('cn-stock').lockedAmt>0 && find('cn-stock').tradableAmt<find('cn-stock').amt);
 assert.equal(find('cash').amt,15);
 assert.equal(find('cash').lockedAmt,0);
 assert(find('bonds').amt>35 && find('bonds').holdings.some(h=>h.bondType==='外债') && find('gold').amt>100);
 assert.equal(find('bonds').target,35);
 assert.equal(find('gold').target,0);
 assert(Math.abs(classes.reduce((v,x)=>v+x.amt,0)-total)<.005);
});

test('A股含 8.75% 中证低波红利长期持有，各状态目标权重合计 100%',()=>{
 assert.deepEqual(personalTarget('half','empty','QQQ',false).weights,[17.5,57.5,25,0,0]);
 assert.deepEqual(personalTarget('empty','empty','中债',false).weights,[8.75,91.25,0,0,0]);
 assert.deepEqual(personalTarget('full','full','QQQ',true).weights,[35,35,25,0,5]);
 assert.deepEqual(personalTarget('all','all','QQQ',true).weights,[61.25,8.75,25,0,5]);
 for(const a of ['empty','locked','sold','half','full','borrow','all'])
  for(const b of ['empty','locked','sold','half','full','borrow','all']){
   const r=personalTarget(a,b,'SPY',true);
   assert.equal(r.weights.reduce((x,y)=>x+y),100);
   assert(r.weights[1]>=0);
  }
});

test('交易建议 5% 以内及养老金锁定期卖不出时均不调整，超 5% 可卖部分给出金额',()=>{
 assert.equal(isLockedHolding({code:'017386',name:'兴全安泰积极养老五年 Y'}),true);
 assert.equal(isLockedHolding({code:'017381',name:'鹏华养老 2045 三年 Y'}),true);
 assert.equal(isLockedHolding({code:'001480',name:'财通成长优选混合 A'}),false);

 const hold=tradeAction(16000,17.5,100000);
 assert.equal(hold.adjust,false);
 assert.equal(hold.side,'hold');

 // A股超配但锁定期占 38000、可卖仅 2000 (<5%) -> 不建议卖出
 const lockedHold=tradeAction(40000,17.5,100000,{tradableAmt:2000});
 assert.equal(lockedHold.lockedCapped,true);
 assert.equal(lockedHold.adjust,false);
 assert.equal(lockedHold.side,'hold');

 // A股超配且可卖 8000 (>=5%) -> 最多只建议卖出可卖部分 8000
 const cappedSell=tradeAction(40000,17.5,100000,{tradableAmt:8000});
 assert.equal(cappedSell.lockedCapped,true);
 assert.equal(cappedSell.adjust,true);
 assert.equal(cappedSell.side,'sell');
 assert.equal(cappedSell.absYuan,8000);

 const buy=tradeAction(3000,25,100000);
 assert.equal(buy.adjust,true);
 assert.equal(buy.side,'buy');
 assert.equal(buy.absYuan,22000);
});

test('年度再平衡与交易建议按可用现金约束，基金内部现金计入债券',()=>{
 const allocation=pageAllocation({
  asOf:'2027-01-01',
  accounts:{invest:{cash:25000},pension:{cash:15000}},
  holdings:[
   {account:'pension',code:'017386',name:'兴全安泰积极养老五年 Y',class:'fof',amount:50000,cost:50000,pnl:0},
   {account:'invest',code:'161119',name:'中债',class:'cn-bond',amount:5000,cost:5000,pnl:0},
   {account:'invest',code:'QQQon',name:'纳指100',class:'us-stock',amount:5000,cost:5000,pnl:0},
  ],
 });
 const cashGrp=allocation.classes.find(c=>c.id==='cash');
 // 基金内部现金已并入债券，现金类仅包含两账户可用现金 40000
 assert.equal(cashGrp.amt,40000);
 assert.equal(cashGrp.liquidAmt,40000);
 assert.equal(cashGrp.lockedAmt,0);

 const targetW=personalTarget('half','empty','QQQ',false).weights; // [17.5, 57.5, 25, 0, 0]
 const rb=annualRebalance(allocation,targetW);
 assert.equal(rb.total,100000);
 assert.equal(rb.cash,40000);
 assert.equal(rb.trigger,true);
 // A股全部来自锁定期 FOF，卖不出 -> 不建议卖出
 assert.equal(rb.actions[0].adjust,false);
 // 美股目标 25%，现有 5% -> 优先买入 20000
 assert.equal(rb.actions[2].adjust,true);
 assert.equal(rb.actions[2].side,'buy');
 assert.equal(rb.actions[2].absYuan,20000);
 // 债券仅吸收剩余可用现金 20000（绝不超买到 40000+）
 assert.equal(rb.actions[1].adjust,true);
 assert.equal(rb.actions[1].side,'buy');
 assert.equal(rb.actions[1].absYuan,20000);
 assert.equal(rb.actions[1].cashCapped,true);
 // 总买入严格 <= 可用现金 + 卖出回款
 const totalBuy=rb.actions.filter(a=>a.side==='buy').reduce((s,a)=>s+a.absYuan,0);
 assert(totalBuy<=rb.cash+rb.totalSell);
 // 比特币目标 0%（窗口外）-> 不建议买入
 assert.equal(rb.actions[4].adjust,false);
});
test('七天窗口剔除期初日涨幅并计入期间新增的申购本金',()=>{
 const rows=Array.from({length:9},(_,i)=>['2026-12-'+(12+i),[80,100,101,101,151,153,154,155,156][i],0]);
 const data={asOf:'2026-12-20',accounts:{invest:{cash:0}},accountDaily:{invest:rows},flows:[{amount:130,account:'invest'}],holdings:[{code:'159781',name:'双创50',amount:156,cost:130,pnl:26,account:'invest'}]};
 const days={invest:Object.fromEntries(rows.map(([d,v],i)=>[d,{'159781':[v,i===0?80:i===4?50:0]}]))};
 const out=JSON.parse(execFileSync(process.execPath,['scripts/attribution.mjs'],{input:JSON.stringify({data,days,trades:[],prices:{}})}));
 for (const x of [out.funds['invest|159781'],out.groups.growth,out.products['invest|159781']['cn-stock']]){assert.equal(x.w1,4);assert.equal(x.weekGain,6);}
});

test('债券合计按成本及每日盈亏归并，境外债不再单列',()=>{
 const rows=Array.from({length:8},(_,i)=>['2026-12-'+(12+i),400+i*2,0]);
 const holdings=[['a','cn-bond',100,121],['b','us-bond',300,293]].map(([code,cls,cost,amount])=>({account:'invest',code,name:code,class:cls,cost,amount,pnl:amount-cost}));
 const data={asOf:'2026-12-19',accounts:{invest:{cash:0}},accountDaily:{invest:rows},flows:[{amount:400,account:'invest'}],holdings};
 const days={invest:Object.fromEntries(rows.map(([d],i)=>[d,{a:[100+i*3,i?0:100],b:[300-i,i?0:300]}]))};
 data.attribution=JSON.parse(execFileSync(process.execPath,['scripts/attribution.mjs'],{input:JSON.stringify({data,days,trades:[],prices:{}})}));
 const {classes}=pageAllocation(data),b=classes.find(c=>c.id==='bonds');
 assert(!classes.some(c=>['cn-bond','us-bond'].includes(c.id)));
 assert.equal(b.weekGain,14);
 assert.deepEqual([b.amt,b.act,b.target,b.pnl,Number(b.ret.toFixed(8)),b.w1,b.m1,b.years['2026']],[414,100,35,14,3.5,3.5,3.5,3.5]);
});

test('手动记账推进 asOf 后仍保留最近一次分期归因数据并合并新流水',()=>{
 const data={
  asOf:'2027-01-01',
  accounts:{invest:{cash:1000,trades:[{date:'2027-01-01',name:'待投资金',side:'入金',amount:'1,000.00'}]}},
  holdings:[{account:'invest',code:'161119',name:'中债',class:'cn-bond',amount:5000,cost:4800,pnl:200}],
  flows:[{account:'invest',date:'2026-06-01',amount:4800},{account:'invest',date:'2027-01-01',amount:1000}],
  attribution:{
   schema:6,date:'2026-12-31',status:'OK',
   groups:{bonds:{w1:0.5,m1:1.2,annual:4.1,years:{'2026':4.1}}},
   products:{},funds:{},
   trades:[{date:'2026-06-01',source:'理财',name:'中债',side:'买入',amount:4800}],
  },
 };
 const {classes,trades}=pageAllocation(data);
 const b=classes.find(c=>c.id==='bonds');
 assert.equal(b.w1,0.5);
 assert.equal(b.m1,1.2);
 assert.equal(b.years['2026'],4.1);
 assert.equal(trades[0].date,'2027-01-01');
 assert.equal(trades[1].date,'2026-06-01');
});

