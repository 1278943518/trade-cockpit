'use strict';
// 只读复核。和正式回补共用行情请求、日期和完整性检查，不写入盘中值。
const assert=require('node:assert/strict');
const M=require('../site/market');
const {series:h}=require('../site/market.json');
const {date,etf}=require('../state/etfs.json');
const S=require('./sources.cjs');
const {day,minutes}=M.bj();
const i=h.d.findLastIndex(d=>d<day && h.quality[d]?.source==='sohu');
async function test(){
  if(process.argv.includes('--snapshot')){
    const quoteDay=await S.tradingDate();
    const q=await S.snapshot(quoteDay,quoteDay<day||minutes>=905);
    console.log('Tencent',q.day,q.pool,'quotes verified without saving');
    return;
  }
  const cal=await S.calendar(M.due());
  assert(cal.includes(h.d[i]));
  console.log('Calendar confirmed through',cal.at(-1));
  const bars=await S.candles('sh510050',40);
  assert.equal(+bars.find(x=>x.day===date)?.close,etf.sh510050.prev);
  console.log('ETF close matched',date);
  if(i>=0 && Date.parse(day)-Date.parse(h.d[i])<30*86400000){
    const [record]=await S.history([h.d[i]]);
    for(const k of ['up','dn','ua','da'])assert.equal(record[k],h[k][i],k+' mismatch');
    console.log('Historical replay matched',record.day,record.pool,record.up,record.dn,record.ua,record.da);
  }
}
test().catch(e=>{console.error(e);process.exitCode=1});
