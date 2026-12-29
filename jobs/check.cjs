'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const Market=require('../site/market');
const pack=require('../site/market.json');
const etfs=require('../state/etfs.json');
const {series:h,through,nav}=pack;
const {chart,last}=Market.calculate(h);
assert(Market.validDay(through) && through>=last.day && through<=Market.bj().day);
assert(last.quality && last.quality.estimated===false);
for(const day of h.d.filter(d=>d>='2026-11-26'))assert.equal(h.quality[day]?.estimated,false,day);
assert.equal(nav.calAdd.at(-1),etfs.date);
assert(etfs.date<=last.day);
assert.equal(Object.keys(nav.etf).length,41);
assert.equal(Object.keys(etfs.etf).length,41);
assert.equal(nav.base,'2026-12-02');
assert.deepEqual(nav.calAdd,h.d.filter(d=>d>nav.base&&d<=etfs.date));
for(const [code,row] of Object.entries(nav.etf)){
  const state=etfs.etf[code];
  assert(state && Number.isFinite(state.prev) && state.prev>0 && [0,1].includes(state.held));
  for(const k of ['nav','hold']){
    assert(Object.values(state[k]).every(Number.isFinite));
    assert.equal(row[k+'Add'].length,nav.calAdd.length);
    assert.equal(state[k].last,row[k+'Add'].at(-1));
    assert(row[k+'Add'].every(x=>Number.isSafeInteger(x)&&x>0));
  }
}
assert.equal(chart.p[h.d.indexOf('2026-12-18')],75.6);
assert.equal(chart.p[h.d.indexOf('2026-12-28')],20);
for(const f of fs.readdirSync('site')){
  assert(/^[A-Za-z0-9._-]+\.(?:html|json|js|png|svg)$/.test(f));
  if(!f.endsWith('.png'))assert(!/sharecode|workbuddy|github_pat_|ghp_|PRIVATE KEY|[a-z]:\\users\\/i.test(fs.readFileSync('site/'+f,'utf8')));
}
console.log('Validated',h.d.length,'sessions. Close',last.day,'ETF valuations',etfs.date);
