'use strict';
// 浏览器与收盘任务使用同一套行情校验、分位与持仓规则。
const Market = (() => {
  function bj(now = Date.now()) {
    const d = new Date(now + 8*3600000);
    return {day:d.toISOString().slice(0,10), wd:d.getUTCDay(), minutes:60*d.getUTCHours()+d.getUTCMinutes(), d};
  }
  function due(now=Date.now()){
    const {d, minutes} = bj(now);
    if (minutes < 905) d.setUTCDate(d.getUTCDate()-1);
    while([0,6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate()-1);
    return d.toISOString().slice(0,10);
  }
  const validDay = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0,10)===s;
  function check(b){
    if(!validDay(b.day) || b.pool!==5226 || !['sohu','tencent'].includes(b.source) ||
       b.estimated!==false || ![b.up,b.dn,b.flat,b.inactive].every(x=>Number.isInteger(x)&&x>=0) ||
       b.up+b.dn+b.flat+b.inactive!==b.pool || b.inactive>b.pool*.05 ||
       ![b.ua,b.da].every(x=>Number.isFinite(x)&&x>=0) || b.ua+b.da<=0)
      throw Error('市场宽度未通过完整性检查');
    return b;
  }
  function quote(code,raw,day,close){
    const f=(raw||'').split('~'), stamp=f[30], detail=(f[35]||'').split('/');
    const price=Number(f[3]), prev=Number(f[4]), amt=Number(detail[2]), ret=price/prev-1;
    if(f[2]!==code.slice(2) || !/^\d{14}$/.test(stamp) || stamp.slice(0,8)!==day.replaceAll('-','') ||
       !(price>0&&prev>0&&ret>=-.90&&ret<=4&&detail[2]&&amt>=0&&Number.isFinite(amt)&&f[37]&&
       Math.abs(amt/10000-Number(f[37]))<=1) || (amt && close && stamp.slice(8,12)<'1500'))
        throw Error('行情日期或金额未通过校验');
    return [amt===0?null:ret>.0001?1:ret<-.0001?-1:0,amt,Number(stamp.slice(8,10))*60+Number(stamp.slice(10,12))];
  }
  function aggregate(day,source,quotes){
    const b={day,source,pool:quotes.length,estimated:false,up:0,dn:0,flat:0,inactive:0,ua:0,da:0};
    for(const [sign,amount] of quotes){
      if(sign===1){b.up++;b.ua+=amount}
      else if(sign===-1){b.dn++;b.da+=amount}
      else if(sign===0)b.flat++;
      else if(sign===null)b.inactive++;
      else throw Error('涨跌方向不可用');
    }
    b.ua/=1e8; b.da/=1e8;
    return check(b);
  }
  function append(h,b){
    check(b);
    if(b.day<=h.d.at(-1)) throw Error('日期重复或倒序');
    h.d.push(b.day);
    for(const k of ['up','dn','ua','da'])h[k].push(b[k]);
    const {source,pool,estimated,flat,inactive}=b;
    h.quality[b.day]={source,pool,estimated,flat,inactive};
  }
  function calculate(h){
    const {d,up,dn,ua,da}=h, n=d.length;
    if(n<259 || [up,dn,ua,da].some(a=>a.length!==n||a.some(x=>!Number.isFinite(x)||x<0))) throw Error('宽度序列缺失');
    const ratios=[],gaps=[],p=[],changes=[];
    let held=null, position=null;
    function rank(a,i){
      const v=a[i];
      if(!Number.isFinite(v))return null;
      let count=0,m=0;
      for(let j=Math.max(0,i-249);j<=i;j++)if(Number.isFinite(a[j])){m++;if(a[j]<=v)count++}
      return m>=60?count/m*100:null;
    }
    for(let i=0;i<n;i++){
      if(!validDay(d[i])||(i&&d[i]<=d[i-1]))throw Error('交易日异常');
      const quality=h.quality[d[i]];
      if(quality)check({day:d[i],up:up[i],dn:dn[i],ua:ua[i],da:da[i],...quality});
      gaps[i]=(ua[i]/(ua[i]+da[i])-up[i]/(up[i]+dn[i]))*100;
      if(i>=9){
        let u=0,v=0,a=0,b=0;
        for(let j=i-9;j<=i;j++){u+=up[j];v+=dn[j];a+=ua[j];b+=da[j]}
        ratios[i]=u&&v&&a&&b?(u/v)/(a/b):null;
      }
      p[i]=rank(ratios,i);
      if(i<258)continue;
      if(p[i]==null)throw Error('历史窗口不完整');
      const before=held;
      if(p[i]<=30)held=true;
      if(p[i]>=80)held=false;
      if(held==null)continue;
      const changed=before!==null&&held!==before;
      const state=held?(changed?'BUY':'HOLD'):(changed?'SELL':'FLAT');
      if(changed)changes.unshift({d:d[i],act:held?'B':'S',p10:p[i]});
      position={before,target:held,state,since:!position||changed?d[i]:position.since,days:!position||changed?1:position.days+1};
    }
    if(!position)throw Error('缺历史目标仓位');
    position.changes=changes.slice(0,5);
    const i=n-1, day=d[i], p10=p[i], st=p10<=30?'B':p10>=80?'S':'N';
    const sim={st,why:'TRIN10 分位 '+p10.toFixed(1)+(st==='B'?' ≤ 30，进入买入区':st==='S'?' ≥ 80，进入卖出区':'，维持原目标'),
      flip:false,flipWhy:'',dBuyT:p10-30,dSell:80-p10};
    const sum=ua[i]+da[i];
    return {chart:{ok:true,d,p,last:day},last:{day,ts:new Date(),position,sim,quality:h.quality[day],p10,
      t10:ratios[i],pgap:rank(gaps,i),gap:gaps[i],th:{qb:30,qs:80},nUp:up[i],nDn:dn[i],
      p:up[i]/(up[i]+dn[i])*100,q:ua[i]/sum*100,amt:sum,closed:true,src:'pages'}};
  }
  return {bj,due,validDay,check,quote,aggregate,append,calculate};
})();
if(typeof module!=='undefined')module.exports=Market;
