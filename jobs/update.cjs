'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const M=require('../site/market');
const S=require('./sources.cjs');
const {extend}=require('./nav.cjs');

async function update(pack,state,source=S,now=Date.now()){
  const h=pack.series, due=M.due(now), today=M.bj(now).day;
  assert(pack.through<=due && pack.through>=h.d.at(-1));
  if(pack.through===due && state.date===h.d.at(-1)){
    console.log('Already verified through',due);
    return {pack,state};
  }
  const cal=await source.calendar(due);
  const anchor=h.d.at(-1);
  assert(cal.includes(anchor),'Missing calendar anchor');
  const start=h.d.at(-259);
  assert(cal.includes(start),'Missing calendar history');
  assert.deepEqual(cal.filter(d=>d>=start && d<=anchor),h.d.slice(-259),'Existing trading calendar mismatch');
  const todo=cal.filter(d=>d>anchor);
  const prior=todo.filter(d=>d<today);
  const recovered=[];
  while(prior.length){
    const chunk=prior.splice(0,20);
    const records=await source.history(chunk);
    assert.deepEqual(records.map(b=>b.day),chunk);
    recovered.push(...records);
  }
  if(todo.includes(today))recovered.push(await source.snapshot(today,true));
  assert.deepEqual(recovered.map(b=>b.day),todo,'Cannot skip a trading day');
  for(const record of recovered)M.append(h,record);
  M.calculate(h);
  pack.through=due;
  console.log('Verified through',due,'added',todo.length,'trading days. Latest close',h.d.at(-1));
  if(state.date!==h.d.at(-1)){
    try{
      const result=await extend(pack,state,source.candles);
      state=result.state; pack.nav=result.nav;
      console.log('ETF close verified',state.date);
    }catch(e){
      console.warn('::warning::ETF price check incomplete. Keeping verified curves through '+state.date+' for retry.');
      console.warn('ETF check:',String(e.message).split('\n')[0].slice(0,110));
    }
  }
  return {pack,state};
}
async function run(){
  const {pack,state}=await update(require('../site/market.json'),require('../state/etfs.json'));
  fs.writeFileSync('site/market.json',JSON.stringify(pack)+'\n');
  fs.writeFileSync('state/etfs.json',JSON.stringify(state)+'\n');
}
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1});
module.exports={update};
