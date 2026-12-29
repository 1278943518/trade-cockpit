'use strict';
const https = require('node:https');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const M = require('../site/market.js');
const codeText=fs.readFileSync('site/stock_codes.js','utf8');
const codes=JSON.parse(codeText.slice(codeText.indexOf('['),codeText.lastIndexOf(']')+1));
assert(codes.length===5226 && new Set(codes).size===5226 && codes.every(c=>/^(sh|sz)\d{6}$/.test(c)));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const qq='https://gu.qq.com/';
const sina='https://finance.sina.com.cn/';
function get(url,referer){
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{headers:{'User-Agent':'Mozilla/5.0','Referer':referer}},res=>{
      if(res.statusCode!==200){
        res.resume();
        reject(Object.assign(Error(new URL(url).hostname+' HTTP '+res.statusCode),{status:res.statusCode}));
        return;
      }
      const data=[];
      res.on('data',part=>data.push(part));
      res.on('error',reject);
      res.on('end',()=>resolve(Buffer.concat(data).toString('latin1')));
    });
    req.on('error',reject);
    req.setTimeout(18000,()=>req.destroy(Error('quote timeout')));
  });
}
async function retry(fn){
  try{return await fn()}catch(e){
    if([403,429,500].includes(e.status))throw e;
    await pause(850);return fn();
  }
}
async function candles(code,n){
  const url='https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol='+code+'&scale=240&ma=no&datalen='+n;
  return retry(async()=>{
    const a=JSON.parse(await get(url,sina));
    assert(Array.isArray(a)&&a.length && a.every((x,i)=>M.validDay(x.day)&&(!i||a[i-1].day<x.day)));
    return a;
  });
}
async function tradingDate(){
  const raw=await retry(()=>get('https://qt.gtimg.cn/q=sh000001',qq));
  const stamp=raw.split('~')[30];
  assert(/^\d{14}$/.test(stamp),'Index quote date missing');
  const indexDay=stamp.slice(0,4)+'-'+stamp.slice(4,6)+'-'+stamp.slice(6,8);
  assert(M.validDay(indexDay)&&indexDay<=M.bj().day);
  return indexDay;
}
async function calendar(through){
  const [left,right]=await Promise.allSettled([
    candles('sh000001',800).then(a=>a.map(x=>x.day)),
    retry(async()=>{
      const j=JSON.parse(await get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000001,day,,,800,',qq));
      const a=j.data.sh000001;
      return (a.day||a.qfqday).map(row=>Array.isArray(row)?row[0]:row.split(',')[0]);
    })
  ]);
  const calendars=[left,right].filter(x=>x.status==='fulfilled').map(x=>x.value.filter(d=>d<=through))
    .filter(a=>a.length>=260 && a.every((d,i)=>M.validDay(d)&&(!i||a[i-1]<d)));
  assert(calendars.length,'No valid market calendar');
  if(calendars.length===2){
    const common=calendars.map(a=>a.filter(d=>d>=calendars[0][0] && d>=calendars[1][0]));
    assert.deepEqual(common[0],common[1],'Index calendar mismatch');
  } else assert.equal(calendars[0].at(-1),through,'Need two sources to confirm a weekday closure');
  const last=calendars[0].at(-1);
  if(last<through){
    assert(Date.parse(through)-Date.parse(last)<15*86400000,'Calendar is stale');
    const indexDay=await tradingDate();
    assert(indexDay===last||indexDay>through,'Index trading day is absent from history');
  }
  return calendars[0];
}
async function snapshot(day,final){
  const quotes=[];
  for(let i=0;i<codes.length;i+=400){
    const group=codes.slice(i,i+400);
    const result=await retry(async()=>{
      const txt=await get('https://qt.gtimg.cn/q='+group.join(','),qq);
      const map=new Map();
      for(const match of txt.matchAll(/v_([a-z]{2}\d{6})="([^"]*)"/g)){
        assert(!map.has(match[1]));map.set(match[1],match[2]);
      }
      assert.equal(map.size,group.length);
      return group.map(c=>M.quote(c,map.get(c),day,final));
    });
    quotes.push(...result);
    await pause(90);
  }
  return M.aggregate(day,'tencent',quotes);
}
async function batch(list,days){
  const number=d=>d.replaceAll('-','');
  const endpoint='https://q.stock.sohu.com/hisHq?code='+list.map(c=>'cn_'+c.slice(2)).join(',')+
    '&start='+number(days[0])+'&end='+number(days.at(-1))+'&stat=0&order=D&period=d';
  let result;
  await pause(400);
  try{
    result=await retry(async()=>JSON.parse(await get(endpoint,'https://q.stock.sohu.com/cn/'+list[0].slice(2)+'/lshq.shtml')));
  }catch(e){
    if(e.status!==500||list.length===1)throw e;
    const mid=Math.ceil(list.length/2);
    const first=await batch(list.slice(0,mid),days);
    return first.concat(await batch(list.slice(mid),days));
  }
  if(list.length===1 && result && !Array.isArray(result) && Object.keys(result).length===0)
    result=[{code:'cn_'+list[0].slice(2),status:0,hq:[]}];
  assert(Array.isArray(result) && result.length===list.length,'Incomplete history batch');
  return result;
}
function direction(row){
  const num=x=>/^[-+]?\d+(\.\d+)?$/.test(String(x))?Number(x):NaN;
  const close=num(row[2]),chg=num(row[3]),pct=num(String(row[4]).replace(/%$/,''));
  const amount=Math.round(100*num(row[8]))*100, ret=chg/(close-chg);
  assert(close>0 && close>chg && num(row[7])>0 && Number.isSafeInteger(amount) && amount>0 &&
    ret>=-.9 && ret<=4 && Math.abs(ret*100-pct)<=.03,'Invalid historical turnover or price');
  return [ret>.0001?1:ret<-.0001?-1:0,amount];
}
async function history(days){
  assert(days.length && days.at(-1)<M.bj().day);
  const quotes=days.map(()=>[]);
  for(let i=0;i<codes.length;i+=100){
    const group=codes.slice(i,i+100);
    const returned=await batch(group,days);
    const pool=new Map(group.map(c=>['cn_'+c.slice(2),c]));
    for(const rec of returned){
      const code=pool.get(rec.code);
      assert(code && rec.status===0 && Array.isArray(rec.hq),'Wrong security or missing history');
      pool.delete(rec.code);
      const rows=new Map(rec.hq.map(row=>[row[0],row]));
      assert(rows.size===rec.hq.length);
      const missing=days.filter(d=>!rows.has(d));
      if(missing.length){
        const n=Math.ceil((Date.parse(M.bj().day)-Date.parse(missing[0]))/86400000)+12;
        const cross=await candles(code,n);
        assert(cross.some(x=>x.day<missing[0]) && cross.every(x=>x.volume!=null && +x.volume>=0 &&
          !(missing.includes(x.day)&&+x.volume>0)),'Cannot confirm historical non-trading dates');
        await pause(100);
      }
      days.forEach((d,k)=>quotes[k].push(rows.has(d)?direction(rows.get(d)):[null,0]));
    }
    assert.equal(pool.size,0);
  }
  return days.map((d,i)=>M.aggregate(d,'sohu',quotes[i]));
}
module.exports={tradingDate,calendar,snapshot,history,candles,direction};
