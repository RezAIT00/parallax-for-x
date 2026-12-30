const assert=require('node:assert/strict');
require('../extension/core.js');
const {metrics,isSurging,MINUTE,DAY}=ViewPulse;
const now=Date.now();
const posts=Array.from({length:150},(_,i)=>({
  createdAt:now-4*DAY,
  samples:Array.from({length:500},(_,j)=>({t:now-(499-j)*2*MINUTE-i*MINUTE,views:500+j*50,spread:0}))
}));
function run(fn){
 const values=[];
 for(let k=0;k<12;k++){
  const start=performance.now();
  const n=posts.filter(fn).length;
  values.push(performance.now()-start);
  if(!n)throw Error('No live data');
 }
 return values.sort((a,b)=>a-b)[6].toFixed(2);
}
const slow=p=>metrics(p,now).signal==='Surging';
const quick=p=>isSurging(p,now);
assert.deepEqual(posts.map(quick),posts.map(slow));
console.log('Median toolbar time, ms',run(slow),run(quick));
const data=posts.map(p=>({...p,...metrics(p,now)}));
console.log('Dashboard JSON bytes',JSON.stringify(data).length,JSON.stringify(data.map(({series,...post})=>post)).length);
