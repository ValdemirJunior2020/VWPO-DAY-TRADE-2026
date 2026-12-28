import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assetDirectory,snapshotEvidence,rankObservations,nextDetailSymbols,createMarketUniverse} from '../market-universe.mjs';
import {chooseResearchCandidate,inputFor} from '../free-research.mjs';
const now=Date.parse('2026-12-28T17:30:00Z');
const asset=(symbol,extra={})=>({symbol,name:'Fixture '+symbol,exchange:'NASDAQ',class:'us_equity',status:'active',tradable:true,fractionable:true,...extra});
const snap={latestQuote:{t:new Date(now-1000).toISOString(),bp:100,ap:100.02},dailyBar:{t:new Date(now-3600000).toISOString(),c:100,v:100000},prevDailyBar:{t:'2026-12-24T05:00:00Z',c:98,v:200000}};
test('directory includes all active tradable listed equities, rejects OTC/crypto/inactive/unsafe symbols',()=>{
 const x=assetDirectory([asset('NVDA'),asset('ZZZ'),asset('AAPL'),asset('ZZZ'),asset('OTCX',{exchange:'OTC'}),asset('ETH',{class:'crypto'}),asset('OLD',{status:'inactive'}),asset('BAD&KEY'),asset('NOPE',{tradable:false})]);
 assert.deepEqual(x.map(a=>a.symbol),['AAPL','NVDA','ZZZ']);assert.equal(x[0].priority,true);assert.equal(x[2].priority,false);
});
test('quote states distinguish valid, missing, stale and future data; priority beats broader liquidity',()=>{
 const [a,b]=assetDirectory([asset('AAPL'),asset('ZZZ')]);
 const valid=snapshotEvidence(a,snap,now),none=snapshotEvidence(b,null,now);
 assert.equal(valid.status,'FRESH');assert.equal(valid.previousDollarVolume,19600000);assert.equal(none.status,'NO_DATA');assert.equal(none.price,null);
 const later=snapshotEvidence(a,snap,now+120000);assert.equal(later.status,'DATED');
 const future=snapshotEvidence(a,{latestQuote:{...snap.latestQuote,t:new Date(now+1000).toISOString()}},now);assert.equal(future.price,null);
 assert.equal(rankObservations([{...none,previousDollarVolume:1e12},valid])[0].symbol,'AAPL');
});
test('detail queue reserves three places for focus companies and one for wider eligible market',()=>{
 const assets=assetDirectory(['AAPL','MSFT','NVDA','ORCL','ZZZ','YYY','LOW'].map(x=>asset(x)));
 const observations=Object.fromEntries(assets.map(a=>[a.symbol,{eligibleForDeep:a.symbol!=='LOW',previousDollarVolume:1000000}]));
 const selected=nextDetailSymbols(assets,observations,{},now);
 assert.equal(selected.length,4);assert.equal(selected.filter(x=>assets.find(a=>a.symbol===x).priority).length,3);assert.ok(!selected.includes('LOW'));
 const later=nextDetailSymbols(assets,observations,Object.fromEntries(selected.map(s=>[s,{at:now}])),now+60000);
 assert.ok(later.every(s=>!selected.includes(s)));
});
test('AI queue alternates focus/broad and rotates through symbols rather than repeating',()=>{
 const candidates=['AAPL','MSFT','NVDA','ZZZ','YYY'].map(symbol=>({symbol}));
 const priority=['AAPL','MSFT','NVDA'];
 let coverage={};let x=[];
 for(let i=0;i<4;i++){const r=chooseResearchCandidate(candidates,priority,coverage,i);x.push(r.symbol);coverage[r.symbol]={lastAttempt:now+i}}
 assert.deepEqual(x.slice(0,3),priority);assert.ok(['ZZZ','YYY'].includes(x[3]));
 const s={researchUniverse:{symbols:['AAPL','MSFT','ZZZ'],priority},charts:{}};
 assert.equal(inputFor('openbb',s,now,{},3).symbol,'ZZZ');
});
test('full rolling scan covers 350 broader symbols, uses IEX only, persists coverage and isolates execution context',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-universe-'));let clock=now;const calls=[];
 const directory=[asset('AAPL'),asset('NVDA'),...Array.from({length:350},(_,i)=>asset('ZZ'+i))];
 const fetcher=async(url,opt)=>{
   const u=new URL(url);calls.push(u);
   assert.equal(opt.method,'GET');assert.equal(opt.headers['APCA-API-KEY-ID'],'paperfixture');
   if(u.hostname==='paper-api.alpaca.markets'){assert.equal(u.pathname,'/v2/assets');return Response.json(directory)}
   assert.equal(u.hostname,'data.alpaca.markets');assert.equal(u.searchParams.get('feed'),'iex');
   const symbols=u.searchParams.get('symbols').split(',');
   if(u.pathname.endsWith('/snapshots')){assert.ok(symbols.length<=100);return Response.json(Object.fromEntries(symbols.map(s=>[s,snap])))}
   assert.equal(u.pathname,'/v2/stocks/bars');assert.ok(symbols.length<=4);
   return Response.json({bars:Object.fromEntries(symbols.map(s=>[s,[]]))});
 };
 try{
  const universe=createMarketUniverse(root,{clock:()=>clock,env:{VWPO_DATA_SOURCE:'alpaca',VWPO_ALPACA_KEY:'paperfixture',VWPO_ALPACA_SECRET:'secret'},fetcher});await universe.init();
  await universe.tick();assert.equal(universe.report().counts.scannedEver,202);
  clock+=60000;await universe.tick();assert.equal(universe.report().counts.scannedEver,352);assert.equal(universe.report().cycle,1);assert.equal(universe.report(true).assets.length,352);
  assert.ok(calls.length<=8);
  const engine={charts:{},watchlist:[{symbol:'AAPL'}],accounts:[{cash:500}]};const before=structuredClone(engine);const ctx=universe.context(engine);assert.deepEqual(engine,before);assert.deepEqual(ctx.accounts,before.accounts);assert.ok(ctx.researchUniverse.symbols.includes('ZZ349'));
  const second=createMarketUniverse(root,{clock:()=>clock,env:{},fetcher});await second.init();assert.equal(second.report().counts.scannedEver,352);
 }finally{await rm(root,{recursive:true,force:true})}
});
test('rate limits back off and never invent observations; missing credentials make no requests',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-limit-'));let clock=now,calls=0;
 try{
   const fetcher=async()=>{calls++;return new Response('{}',{status:429})};
   const x=createMarketUniverse(root,{clock:()=>clock,env:{VWPO_DATA_SOURCE:'alpaca',VWPO_ALPACA_KEY:'x',VWPO_ALPACA_SECRET:'y'},fetcher});await x.init();await x.tick();assert.equal(x.report().status,'RATE_LIMITED');assert.equal(x.report().counts.scannedEver,0);
   clock+=60000;await x.tick();assert.equal(calls,1);
   clock+=300000;await x.tick();assert.equal(calls,2);
   const missing=createMarketUniverse(root,{clock:()=>clock+360000,env:{},fetcher});await missing.init();await missing.tick();assert.equal(missing.report().status,'NOT_CONFIGURED');assert.equal(calls,2);
 }finally{await rm(root,{recursive:true,force:true})}
});
