import test from 'node:test';
import assert from 'node:assert/strict';
import {newState,enableBroad,step,summary} from '../engine.mjs';
import {fresh,alpacaSnapshot} from '../market-data.mjs';
const t=Date.parse('2026-12-28T15:35:00Z'),bar=(time,p,v=1000)=>({time,open:p-.1,high:p+.05,low:p-.13,close:p,volume:v});
const c=[];
for(let i=0;i<25;i++)c.push(bar(Date.parse('2026-12-24T15:15:00Z')+i*300000,100+(i%2?.15:-.12)+i*.005));
for(let i=0;i<12;i++)c.push(bar(Date.parse('2026-12-28T14:30:00Z')+i*300000,100+(i%2?.2:-.15)+i*.02));
c.push(bar(t-300000,100.75,2500));
const row=(symbol,at=t,price=100.75)=>({symbol,time:at,price,bid:price-.02,ask:price+.02,spread:.0004,bars:structuredClone(c),quoteKind:'ALPACA_IEX'});
const feed=(symbols=['AVGO','JPM','COST','ORCL'],rows=symbols.map(x=>row(x)))=>({status:'CONNECTED',rows:[row('VOO')],broadStatus:'CONNECTED',broadRows:rows,broadSymbols:symbols});
test('migration preserves original balances and is idempotent',()=>{const original=newState();original.accounts[0].cash=321;const s=enableBroad(original);assert.deepEqual(s.accounts.slice(0,2),original.accounts);assert.deepEqual(s.accounts.slice(2).map(a=>summary(a).equity),[500,500]);assert.deepEqual(enableBroad(s),s)});
test('broad experiment buys approved new symbols independently with bounded exposure',()=>{const s=step(enableBroad(newState()),feed(),t);for(const a of s.accounts.slice(2)){assert.equal(a.positions.length,3);assert.equal(new Set(a.positions.map(p=>p.symbol)).size,3);assert.ok(a.positions.every(p=>p.cost<=125));assert.ok(a.cash>=125);assert.equal(a.entries['2026-12-28'],3)}assert.ok(s.accounts.slice(0,2).every(a=>a.positions.every(p=>p.symbol==='VOO')));assert.equal(s.broadExperiment.qualified,4);assert.ok(s.broadExperiment.accounts.every(a=>a.decisions.some(d=>d.reason==='Position limit')))});
test('unapproved, stale, non-IEX and closed quotes cannot buy',()=>{const f=feed(['AVGO','JPM','COST'],[row('UNAPPROVED'),row('AVGO',t-100000),{...row('JPM'),quoteKind:'ALPACA_SIP'},row('COST',t-300000)]);assert.ok(step(enableBroad(newState()),f,t).accounts.slice(2).every(a=>!a.positions.length));assert.equal(fresh(row('AVGO'),t),false)});
test('held symbols can exit after rotating out; intraday exits on loss',()=>{const s=step(enableBroad(newState()),feed(['AVGO']),t);const f=feed([], [row('AVGO',t+1000,95)]);const v=step(s,f,t+1000);assert.equal(v.accounts[2].positions.length,1);assert.equal(v.accounts[3].positions.length,0);assert.ok(v.accounts[3].trades[0].net<0)});
test('paused broad experiment cannot buy',()=>{const s=enableBroad(newState());s.paused=true;assert.ok(step(s,feed(),t).accounts.slice(2).every(a=>!a.positions.length))});
test('expanded snapshot makes only GETs to fixed paper/data origins',async()=>{const calls=[];const adapter=async(url,o)=>{calls.push([url,o.method]);return {ok:true,json:async()=>url.endsWith('/account')?{status:'ACTIVE',id:'test'}:url.endsWith('/clock')?{is_open:true}:url.includes('/quotes/')?{quotes:{AVGO:{bp:100.73,ap:100.77,t:new Date(t).toISOString()}}}:{bars:{AVGO:c.map(b=>({t:new Date(b.time).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close,v:b.volume}))}}}};const d=await alpacaSnapshot(t,{VWPO_ALPACA_KEY:'x',VWPO_ALPACA_SECRET:'y'},adapter,['AVGO']);assert.equal(d.rows[0].symbol,'AVGO');assert.ok(calls.every(([url,method])=>method==='GET'&&/^https:\/\/(paper-api|data)\.alpaca\.markets\/v2\//.test(url)&&!url.includes('/orders')))});

const downBenchmark=()=>{const b=row('VOO');b.bars=c.map((x,i)=>bar(x.time,106-i*.12,1000));const p=b.bars.at(-1).close;return {...b,price:p,bid:p-.02,ask:p+.02}};
test('weak market permits only independently strong broad setups, original hard block remains',()=>{
 const s=step(enableBroad(newState()),{...feed(['NVDA','AVGO']),rows:[downBenchmark(),row('NVDA')]},t);
 assert.ok(s.accounts.slice(0,2).every(a=>!a.positions.length));
 assert.ok(s.accounts.slice(2).every(a=>a.positions.length===2));
 assert.ok(s.broadExperiment.candidates.every(c=>c.entryEvidence?.exception===true&&c.entryEvidence.excess15mPct>=.25));
 assert.ok(s.accounts[2].positions.every(p=>p.entryEvidence.policy==='broad-relative-strength-v2'));
});
test('weak-market exception fails closed for stale, missing or unaligned benchmark',()=>{
 for(const benchmark of [null,{...downBenchmark(),time:t-90001},{...downBenchmark(),bars:downBenchmark().bars.filter(b=>b.time<t-300000)}]){
 const s=step(enableBroad(newState()),{...feed(['AVGO']),rows:benchmark?[benchmark]:[]},t);
 assert.ok(s.accounts.slice(2).every(a=>!a.positions.length));
 }
});
test('weak market does not admit weak or stale stock signals',()=>{
 const weak={...row('AVGO'),bars:downBenchmark().bars,price:downBenchmark().price,bid:downBenchmark().bid,ask:downBenchmark().ask};
 const s=step(enableBroad(newState()),{...feed(['AVGO','JPM'],[weak,row('JPM',t-90001)]),rows:[downBenchmark()]},t);
 assert.ok(s.accounts.slice(2).every(a=>!a.positions.length));
});
test('weak-market audit preserves the entry policy on closed trades',()=>{
 const s=step(enableBroad(newState()),{...feed(['AVGO']),rows:[downBenchmark()]},t);
 const next=step(s,{...feed([], [row('AVGO',t+1000,110)]),rows:[{...downBenchmark(),time:t+1000}]},t+1000);
 assert.ok(next.accounts.slice(2).every(a=>a.trades[0].entryEvidence.exception===true));
});


const rollingRow=(symbol,prices,at=t)=>{
 const last=prices.at(-1);
 return {...row(symbol,at,last),bars:prices.map((p,i)=>bar(t-(prices.length-i)*300000,p,1000))};
};
const rollingStock=()=>rollingRow('AVGO',[100,100.04,100.08,100.10,100.16,100.21,100.26]);
const rollingMarket=()=>rollingRow('VOO',[101,100.95,100.9,100.85,100.8,100.75,100.7]);
const activeFeed=(stock=rollingStock(),market=rollingMarket())=>({...feed(['AVGO'],[stock]),rows:[market]});
test('active V3 buys a relative winner on rolling completed bars despite missing session opening bars',()=>{
 const s=step(enableBroad(newState()),activeFeed(),t);
 assert.equal(s.broadExperiment.policy,'broad-active-v3');
 assert.equal(s.broadExperiment.qualified,1);
 assert.ok(s.accounts.slice(0,2).every(a=>a.positions.length===0));
 for(const a of s.accounts.slice(2)){
  assert.equal(a.positions.length,1);
  const p=a.positions[0];
  assert.equal(p.strategy,'Active relative momentum');
  assert.equal(p.entryEvidence.policy,'broad-active-v3');
  assert.ok(p.cost<=125&&p.cost>=50);
  assert.equal(p.targetNet,Math.round(p.cost*.005*100)/100);
  assert.ok(p.stop>=p.entry*.9925);
 }
});
test('active V3 rejects weak stocks, stale quotes, missing bars, stale benchmark and unaligned benchmark',()=>{
 const stock=rollingStock(),market=rollingMarket();
 const scenarios=[
 activeFeed(rollingRow('AVGO',[101,100.95,100.9,100.87,100.8,100.75,100.7])),
 activeFeed({...stock,time:t-90001}),
 activeFeed({...stock,bars:stock.bars.filter((_,i)=>i!==2)}),
 activeFeed(stock,{...market,time:t-90001}),
 activeFeed(stock,{...market,bars:market.bars.map(b=>({...b,time:b.time-300000}))}),
 activeFeed({...stock,price:101,bid:100.98,ask:101.02}),
 ];
 for(const f of scenarios)assert.ok(step(enableBroad(newState()),f,t).accounts.slice(2).every(a=>!a.positions.length));
});
test('active V3 cannot re-enter on the same completed bar and exits at its scaled net target',()=>{
 const s=step(enableBroad(newState()),activeFeed(),t);
 const later=step(s,activeFeed({...rollingStock(),time:t+1000}),t+1000);
 assert.ok(later.accounts.slice(2).every(a=>a.positions.length===1));
 const exit=step(later,activeFeed({...rollingStock(),time:t+2000,price:102,bid:101.98,ask:102.02}),t+2000);
 assert.ok(exit.accounts.slice(2).every(a=>a.trades.length===1&&a.trades[0].net>=.6&&a.positions.length===0&&a.trades[0].fillType==='LOCAL_SIMULATION'));
});
test('active V3 retains independent intraday loss stop and profit-only carryover rules',()=>{
 const s=step(enableBroad(newState()),activeFeed(),t);
 const exit=step(s,activeFeed({...rollingStock(),time:t+2000,price:98,bid:97.98,ask:98.02}),t+2000);
 assert.equal(exit.accounts[2].positions.length,1);
 assert.equal(exit.accounts[3].positions.length,0);
 assert.ok(exit.accounts[3].trades[0].net<0);
});
