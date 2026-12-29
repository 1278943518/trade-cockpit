'use strict';
const assert=require('node:assert/strict');
const M=require('../site/market');
const S=require('./sources.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));

function advance(t,value){
  assert(Number.isSafeInteger(value)&&value>0);
  const r=value/t.last-1;
  t.sum+=r; t.sum2+=r*r;
  t.last=value; t.n++;
  t.peak=Math.max(t.peak,value);
  t.dd=Math.min(t.dd,value/t.peak-1);
  return value;
}
function metrics(t,row,prefix){
  const cagr=(t.last/t.first)**(244/t.n)-1;
  const sd=Math.sqrt(Math.max(0,(t.sum2-t.sum*t.sum/(t.n-1))/(t.n-2))*252);
  assert(Number.isFinite(cagr)&&Number.isFinite(sd)&&Number.isFinite(t.dd));
  row[prefix+'_cagr']=Math.round(cagr*100*100)/100;
  row[prefix+'_mdd']=Math.round(t.dd*100*10)/10;
  row[prefix+'_sd']=Math.round(sd*100*10)/10;
  row[prefix+'_sh']=sd>0?Math.round((cagr-.02)/sd*100)/100 || 0:0;
  return cagr*100;
}
// 使用前一日收盘信号和当日真实开盘价。任意一只缺行情，整批保留上次净值。
async function extend(pack,state,fetchBars=S.candles){
  const {d,p}=M.calculate(pack.series).chart;
  const offset=d.indexOf(state.date)+1;
  assert(offset>0 && state.date===pack.nav.calAdd.at(-1));
  const days=d.slice(offset);
  if(!days.length)return {nav:pack.nav,state};
  const nav=structuredClone(pack.nav), next=structuredClone(state);
  const codes=Object.keys(next.etf);
  const signals=days.map((day,i)=>{
    const signal=p[offset+i-1];
    assert(Number.isFinite(signal));
    return Math.round(signal*10)/10;
  });
  async function worker(){
    while(codes.length){
      const code=codes.shift(), s=next.etf[code], row=nav.etf[code];
      assert(/^(sh|sz)\d{6}$/.test(code));
      const bars=await fetchBars(code,Math.max(40,days.length+10));
      const byDay=new Map(bars.map(b=>[b.day,b]));
      assert.equal(+byDay.get(state.date)?.close,s.prev,code+' anchor price changed');
      for(const [i,day] of days.entries()){
        const b=byDay.get(day), o=+b?.open, c=+b?.close;
        assert(o>0 && c>0 && +b.volume>0 && Number.isFinite(o+c),code+' missing price '+day);
        const signal=signals[i], now=signal<=30?1:signal>=80?0:s.held;
        let value=s.nav.last;
        if(s.held)value*=o/s.prev;
        if(s.held!==now)value*=1-.0001;
        if(now)value*=c/o;
        row.navAdd.push(advance(s.nav,Math.round(value)));
        row.holdAdd.push(advance(s.hold,Math.round(s.hold.last*c/s.prev)));
        s.prev=c; s.held=now;
      }
      const a=metrics(s.nav,row,'s'), b=metrics(s.hold,row,'h');
      row.ex_cagr=Math.round((a-b)*100)/100;
      await delay(120);
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  next.date=days.at(-1);
  nav.calAdd.push(...days);
  return {nav,state:next};
}
module.exports={extend};
