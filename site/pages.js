'use strict';
(() => {
  const state = {ok:false, gap:null, last:null};
  let seq=0, loading=false, timer=null;
  const lastAsRes=()=>state.ok && state.gap?.checked ? state.last : null;
  function phase(){
    const {wd,minutes:t}=Market.bj();
    if(wd===0||wd===6)return 'weekend';
    return t<555?'night':t<565?'auction':t<570?'pre':t<690?'am':t<780?'lunch':t<900?'pm':'closed';
  }
  async function read(){
    const ctrl=new AbortController(), guard=setTimeout(()=>ctrl.abort(),20000);
    try{
      const r=await fetch('./market.json?t='+Math.floor(Date.now()/60000),{cache:'no-store',signal:ctrl.signal});
      if(!r.ok)throw Error('数据读取失败');
      const pack=await r.json(), {chart,last}=Market.calculate(pack.series);
      if(!last.quality || !Market.validDay(pack.through) || pack.through<last.day ||
        pack.through>Market.bj().day || !pack.nav?.ok)throw Error('收盘数据未通过校验');
      const current=pack.through>=Market.due();
      const reason=current?'':'最近已核验至 '+last.day+'。等待收盘行情核验及自动发布。';
      Object.assign(state,{ok:true,series:pack.series,through:pack.through,nav:pack.nav,chart,last:current?last:null,
         gap:{n:0,missing:[],checked:current,reason},date:last.day});
    } finally {clearTimeout(guard)}
  }
  function pull(cb){
    read().then(()=>cb(null),e=>{
      Object.assign(state,{ok:false,last:null,gap:null});
      cb(e.message);
    });
  }
  window.SRV={state,pull,lastAsRes,gapBar:()=>state.gap,series:()=>state.series};
  // 行情脚本只在独立沙盒运行，按批返回所需字段，不接触站点存储。
  function batch(codes){
    return new Promise((resolve,reject)=>{
      const frame=document.createElement('iframe'), id='q'+Date.now()+'_'+(++seq);
      frame.hidden=true; frame.setAttribute('sandbox','allow-scripts');
      const end=(err,data)=>{
        clearTimeout(to); window.removeEventListener('message',receive); frame.remove();
        err?reject(err):resolve(data);
      };
      const receive=e=>{
        if(e.source!==frame.contentWindow || e.data?.id!==id)return;
        const values=e.data.values;
        if(!Array.isArray(values)||values.length!==codes.length)return end(Error('行情批次不完整'));
        end(null,values);
      };
      const to=setTimeout(()=>end(Error('行情请求超时')),11500);
      window.addEventListener('message',receive);
      const url='https://qt.gtimg.cn/q='+codes.join(',')+'&_='+id;
      frame.srcdoc='<!doctype html><meta charset="utf-8"><script charset="gbk" src="'+url+'"><\/script>'+
        '<script>parent.postMessage({id:"'+id+'",values:'+JSON.stringify(codes)+'.map(c=>window["v_"+c])},"*")<\/script>';
      document.body.appendChild(frame);
    });
  }
  async function live(){
    const saved=lastAsRes();
    if(!saved)throw Error('最近收盘待核验');
    const {day,minutes}=Market.bj();
    if(!['am','pm','lunch'].includes(phase())||saved.day===day)return saved;
    const pool=window.STOCK_CODES;
    if(pool.length!==5226||new Set(pool).size!==pool.length||pool.some(c=>!/^(sz|sh)\d{6}$/.test(c)))
      throw Error('样本列表不完整');
    const parts=[];
    for(let i=0;i<pool.length;i+=400)parts.push(pool.slice(i,i+400));
    async function request(group){
      for(let attempt=0;attempt<2;attempt++){
        try{
          const values=await batch(group);
          return group.map((c,i)=>Market.quote(c,values[i],day,false));
        }catch(e){if(attempt)throw e;}
      }
    }
    const quotes=(await Promise.all(parts.map(request))).flat();
    if(!lastAsRes() || saved.day!==state.last.day || day!==Market.bj().day || !['am','pm','lunch'].includes(phase()) || Market.due()>state.through)
      throw Error('交易日已切换，等待刷新');
    const latest=Math.max(...quotes.filter(q=>q[0]!==null).map(q=>q[2]));
    if(latest<(phase()==='lunch'?690:minutes)-5)throw Error('盘中报价已过期');
    const record=Market.aggregate(day,'tencent',quotes);
    const h=JSON.parse(JSON.stringify(state.series));
    Market.append(h,record);
    const res=Market.calculate(h).last;
    res.closed=false; res.src='live';
    return res;
  }
  function refresh(_,cb) {
    if(loading)return;
    loading=true;
    live().then(r=>{loading=false;cb(null,r)},e=>{loading=false;cb(e.message)});
  }
  function autoStop(){if(timer)clearInterval(timer);timer=null}
  function autoStart(cb){
    autoStop();
    const go=()=>{if(!document.hidden&&!loading&&['am','pm'].includes(phase()))refresh({},cb)};
    if(phase()==='lunch')refresh({},cb);else go();
    timer=setInterval(go,15000);return true;
  }
  window.LIVE={refresh,phase,isQuiet:()=>!['am','pm','lunch'].includes(phase()),isAuto:()=>!!timer,
    isLoading:()=>loading,autoStart,autoStop,interval:15000};
})();
