import fs from 'node:fs';
import {weekly} from '../src/scripts/me-weekly.mjs';
const read = name => JSON.parse(fs.readFileSync(new URL('../src/data/'+name+'.json',import.meta.url),'utf8'));
const data = JSON.parse(fs.readFileSync(0,'utf8'));
const result = weekly(data,read('markets'),read('indicators'),read('portfolio'),new Date().toISOString());
const targets = result.items.map(x=>x.target);
if (targets.every(Number.isFinite) && targets.reduce((a,b)=>a+b,0)!==100) throw Error('目标权重未对平');
process.stdout.write(JSON.stringify(result));
