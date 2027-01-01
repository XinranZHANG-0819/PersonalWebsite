import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pageAllocation,equityBucket,tradeAction,annualRebalance} from '../src/scripts/me-allocation.mjs';

test('穿透后 A 股合并计入单一分类，其他资产不挪入 A 股',()=>{
 const holdings=['017386','001480','159781','588000','563020','159263','518850'].map(code=>({account:'invest',code,amount:100,cost:100,pnl:0}));
 const {classes,total}=pageAllocation({holdings,accounts:{invest:{cash:15}},asOf:'2026-12-21'});
 const find=id=>classes.find(x=>x.id===id);
 assert.equal(equityBucket({name:'华夏科创板50ETF'}),'growth');
 assert(!find('balanced') && !find('growth'));
 assert.equal(find('cn-stock').name,'A 股');
 assert.equal(find('cn-stock').target,35);
 assert.deepEqual(find('cn-stock').holdings.map(x=>x.code).sort(),['001480','017386','159263','159781','563020','588000']);
 assert(find('cash').amt>15 && find('bonds').amt>0 && find('bonds').holdings.some(h=>h.bondType==='外债') && find('gold').amt>100);
 assert.equal(find('bonds').target,35);
 assert.equal(find('gold').target,0);
 assert(Math.abs(classes.reduce((v,x)=>v+x.amt,0)-total)<.005);
});

test('交易建议 5% 以内不调整，超 5% 给出具体买卖金额',()=>{
 const hold=tradeAction(16000,13.125,100000);
 assert.equal(hold.adjust,false);
 assert.equal(hold.side,'hold');

 const sell=tradeAction(45000,13.125,100000);
 assert.equal(sell.adjust,true);
 assert.equal(sell.side,'sell');
 assert.equal(sell.absYuan,31875);

 const buy=tradeAction(3000,25,100000);
 assert.equal(buy.adjust,true);
 assert.equal(buy.side,'buy');
 assert.equal(buy.absYuan,22000);

 const btcOpen=tradeAction(0,5,100000);
 assert.equal(btcOpen.adjust,true);
 assert.equal(btcOpen.side,'buy');
 assert.equal(btcOpen.absYuan,5000);
});

test('年度再平衡按实盘大类持仓计算，并计入账户现金总额',()=>{
 const allocation=pageAllocation({
  asOf:'2027-01-01',
  accounts:{invest:{cash:20000}},
  holdings:[
   {account:'invest',code:'563020',name:'沪深300',class:'cn-stock',amount:40000,cost:40000,pnl:0},
   {account:'invest',code:'161119',name:'中债',class:'cn-bond',amount:25000,cost:25000,pnl:0},
   {account:'invest',code:'QQQon',name:'纳指100',class:'us-stock',amount:10000,cost:10000,pnl:0},
   {account:'invest',code:'518850',name:'黄金ETF',class:'gold',amount:5000,cost:5000,pnl:0},
  ],
 });
 const rb=annualRebalance(allocation);
 assert.equal(rb.total,100000);
 assert.equal(rb.trigger,true);
 assert(Math.abs(rb.max-15)<0.05);
 assert(Math.abs(rb.changes.reduce((a,b)=>a+b,0)-rb.cash)<0.05);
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
