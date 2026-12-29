import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveSignal,analyzeAdaptive,replayAdaptive,ADAPTIVE_ID} from '../adaptive.mjs';
import {newState,enableAdaptive,step,summary} from '../engine.mjs';
const t=Date.parse('2026-12-28T15:35:00Z'),F=300000;
const fixture=(symbol,values,at=t)=>{const bars=values.map((p,i)=>({time:at-(values.length-i)*F,open:p-.06,high:p+.04,low:p-.09,close:p,volume:1000}));const price=values.at(-1);return {symbol,price,bid:price-.02,ask:price+.02,spread:.04/price,time:at,quoteKind:'ALPACA_IEX',bars}};
const stock=()=>fixture('AVGO',[100,100.07,100.12,100.19,100.23,100.29,100.38,100.39,100.40,100.56,100.42,100.65]);
const bench=()=>fixture('SPY',[101,101,100.99,100.99,101,101.01,101,100.99,100.99,101,100.99,101]);
const feed=(x=stock(),b=bench())=>({status:'CONNECTED',rows:[b],broadStatus:'CONNECTED',broadRows:[x],broadSymbols:['AVGO']});
test('V4 migration creates only one new account and preserves old state values',()=>{let old=newState();old.accounts[0].cash=456;let s=enableAdaptive(old);assert.deepEqual(s.accounts.slice(0,2),old.accounts);assert.equal(s.accounts.length,5);assert.equal(summary(s.accounts[4]).equity,500);assert.deepEqual(enableAdaptive(s),s)});
test('V4 enters a real paper-simulation position on a confirmed pullback',()=>{let s=step(enableAdaptive(newState()),feed(),t);const a=s.accounts.find(x=>x.id===ADAPTIVE_ID);assert.equal(a.positions.length,1);assert.equal(a.positions[0].strategy,'V4 trend pullback');assert.equal(a.positions[0].entryEvidence.policy,'adaptive-v5');assert.ok(a.positions[0].cost<=125);assert.ok(a.positions[0].targetNet>0);assert.equal(s.adaptiveExperiment.qualified,1)});
test('V4 refuses stale, wide or absent quotes, gaps and weak recoveries',()=>{for(const x of [{...stock(),time:t-91000},{...stock(),bid:100,ask:101},{...stock(),bars:stock().bars.slice(1)},fixture('AVGO', stock().bars.map(b=>b.close).reverse())])assert.equal(analyzeAdaptive(x,bench(),t,['AVGO']).qualified,false);assert.equal(analyzeAdaptive(stock(),null,t,['AVGO']).qualified,false)});
test('V4 stop remains active and cannot buy again on same bar',()=>{let s=step(enableAdaptive(newState()),feed(),t);let bad={...stock(),time:t+1000,price:99,bid:98.98,ask:99.02};s=step(s,feed(bad,{...bench(),time:t+1000}),t+1000);let a=s.accounts.at(-1);assert.equal(a.positions.length,0);assert.equal(a.trades.length,1);assert.ok(a.trades[0].net<0);s=step(s,feed({...stock(),time:t+2000},{...bench(),time:t+2000}),t+2000);assert.equal(s.accounts.at(-1).positions.length,0)});
test('V4 historical replay only uses prior days and next candle fills, with conservative ambiguous stop',()=>{const s=stock(),m=bench();const signal=adaptiveSignal(s.bars,m.bars);assert.ok(signal);const next={time:t,open:100.65,high:104,low:98,close:101,volume:1000};assert.deepEqual(replayAdaptive([...s.bars,next],m.bars,t+F),[]);let result=replayAdaptive([...s.bars,next],m.bars,Date.parse('2026-12-29T15:35:00Z'));assert.equal(result.length,1);assert.ok(result[0].net<0)});
test('V4 mean reversal confirms an actual reclaim after a lower low',()=>{const s=fixture('AVGO',[102,101.8,101.7,101.6,101.5,101.4,101.3,101.2,101,100.8,100.90,101.15]);const signal=adaptiveSignal(s.bars,bench().bars);assert.equal(signal?.strategy,'V4 mean reversion')});

test('V5 continuation tests a rising breakout without requiring a dip, but refuses weak volume or a falling benchmark',()=>{
 const r=fixture('AVGO',[100,100.06,100.12,100.18,100.24,100.30,100.37,100.42,100.48,100.54,100.60,100.70]);
 // Increase historical intrabar range so the extension check is meaningful.
 r.bars=r.bars.map((b,i)=>({...b,low:b.close-.18,high:b.close+.035,volume:i===11?1500:1000}));
 const b=bench();const signal=adaptiveSignal(r.bars,b.bars);
 assert.equal(signal?.strategy,'V5 relative-strength continuation');
 assert.equal(analyzeAdaptive(r,b,t,['AVGO']).qualified,true);
 const weak={...r,bars:r.bars.map((b,i)=>i===11?{...b,volume:1000}:b)};
 assert.equal(analyzeAdaptive(weak,b,t,['AVGO']).qualified,false);
 const down=fixture('SPY',[101,101,101,101,101,101,101,101,101,100.95,100.90,100.85]);
 assert.equal(analyzeAdaptive(r,down,t,['AVGO']).qualified,false);
});
