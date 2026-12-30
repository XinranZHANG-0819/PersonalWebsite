import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dailyWindow} from '../src/scripts/daily-window.mjs';
const data=JSON.parse(readFileSync(new URL('../src/data/theory.json',import.meta.url)));
test('daily ledger and interval base',()=>{
 assert(data.length>=3240);
 assert(data.every(([d,n],i)=>n>0&&Number.isFinite(n)&&(!i||data[i-1][0]<d)));
 const q=dailyWindow(data,'2023-01-09','2026-12-18');
 assert.equal(q[0].ret,0);assert.equal(q[0].dd,0);
 assert(q.length>950);
 assert(Math.abs(q.at(-1).ret-100*(29.512907/16.283482-1))<1e-8);
});
test('month-internal peak, drawdown and recovery',()=>{
 const a=[['2024-01-01',100],['2024-01-02',120],['2024-01-05',90],['2024-01-31',125]];
 const s=dailyWindow(a,'2024-01-01','2024-01-31');
 assert.deepEqual(s.map(p=>p.dd),[0,0,-25,0]);
 assert.equal(s.at(-1).ret,25);
 assert.equal(dailyWindow(a,'2024-01-05','2024-01-31')[0].dd,0);
 assert.equal(dailyWindow(a,'2024-02-01','2024-02-10').length,0);
});
test('annual endpoints compound to the whole period',()=>{
 let factor=1;
 for(let y=2023;y<=2026;y++){
  const end=dailyWindow(data,y===2023?'2023-01-09':(y-1)+'-12-31',y===2026?'2026-12-18':y+'-12-31').at(-1);
  factor*=1+end.ret/100;
 }
 assert(Math.abs(factor-29.512907/16.283482)<1e-10);
});
