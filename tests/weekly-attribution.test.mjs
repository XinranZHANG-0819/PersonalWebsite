import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pageAllocation,equityBucket} from '../src/scripts/me-allocation.mjs';

test('穿透后拆分股票，其他资产不挪入A股',()=>{
 const holdings=['017386','001480','159781','588000','563020','159263','518850'].map(code=>({account:'invest',code,amount:100,cost:100,pnl:0}));
 const {classes,total}=pageAllocation({holdings,accounts:{invest:{cash:15}},asOf:'2026-12-21'});
 const find=id=>classes.find(x=>x.id===id);
 assert.equal(equityBucket({name:'华夏科创板50ETF'}),'growth');
 assert.deepEqual(find('balanced').holdings.map(x=>x.code).sort(),['017386','159263','563020']);
 assert.deepEqual(find('growth').holdings.map(x=>x.code).sort(),['001480','159781','588000']);
 assert(find('growth').amt<300 && find('growth').amt>280);
 assert(find('cash').amt>15 && find('bonds').amt>0 && find('bonds').holdings.some(h=>h.bondType==='外债') && find('gold').amt>100);
 assert.equal(find('balanced').target,17.5);
 assert.equal(find('growth').target,17.5);
 assert.equal(find('bonds').target,35);
 assert.equal(find('gold').target,0);
 assert(Math.abs(classes.reduce((v,x)=>v+x.amt,0)-total)<.005);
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
