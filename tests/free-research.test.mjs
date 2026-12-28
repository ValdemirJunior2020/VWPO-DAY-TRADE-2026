import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isolatedEnv,inputFor,createFreeResearch,scoreHoldout} from '../free-research.mjs';
const time=Date.parse('2026-12-28T17:30:00Z');
const rows=Array.from({length:30},(_,i)=>({time:time-(30-i)*300000,open:100,high:101,low:99,close:100,volume:100}));
const state={charts:{NVDA:{bars:rows,quoteKind:'ALPACA_IEX'}},watchlist:[]};
test('free workers never inherit brokerage or paid inference credentials',()=>{
 const env=isolatedEnv({PATH:'test',VWPO_ALPACA_KEY:'secret',OPENAI_API_KEY:'secret',TAURIC_API_KEY:'secret',HTTP_PROXY:'https://credentials.invalid',OLLAMA_HOST:'https://paid.invalid',LANGCHAIN_TRACING_V2:'true'});
 assert.equal(env.PATH,'test');assert.equal(env.OLLAMA_HOST,'http://127.0.0.1:11434');assert.equal(env.LANGCHAIN_TRACING_V2,'false');
 for(const k of ['VWPO_ALPACA_KEY','OPENAI_API_KEY','TAURIC_API_KEY','HTTP_PROXY'])assert.equal(env[k],undefined);
});
test('forecast requires verified Alpaca data and excludes future and closed bars',()=>{
 assert.equal(inputFor('kronos',{charts:{NVDA:{bars:rows,quoteKind:'MODELED_FROM_LION_SPREAD'}}},time),null);
 const actual=inputFor('kronos',state,time);assert.equal(actual.symbol,'NVDA');assert.equal(actual.horizon.length,6);assert.ok(actual.bars.every(b=>b.time+300000<=time));
 assert.equal(inputFor('kronos',state,Date.parse('2026-12-28T22:00:00Z')),null);
});
test('TradingAgents and Nautilus jobs defer until outside the regular session',()=>{
 assert.equal(inputFor('tradingagents',state,time),null);assert.equal(inputFor('nautilus',state,time),null);
 const closed=Date.parse('2026-12-28T22:00:00Z');assert.equal(inputFor('tradingagents',state,closed).symbol,'NVDA');assert.equal(inputFor('nautilus',state,closed).bars.length,30);
});
test('missing optional environments never cause trade changes or fake result',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-free-'));let count=0;
 try{const r=createFreeResearch(root,{clock:()=>time,runner:async()=>{count++;return {status:'COMPLETE'}}});await r.init();await r.tick(state);assert.equal(count,0);assert.equal(r.report().modules.kronos.status,'NOT INSTALLED');assert.deepEqual(r.report().history,[])}finally{await rm(root,{recursive:true,force:true})}
});
test('worker results and failures are recorded separately without mutating portfolios or forwarding credentials',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-free-'));try{
 const dir=join(root,'research','.venv-kronos');await mkdir(dir,{recursive:true});await writeFile(join(dir,'.ready'),'installed');
 const before=structuredClone(state);const r=createFreeResearch(root,{clock:()=>time,runner:async()=>{throw Error('Unavailable')}});
 await r.init();await r.tick(state);assert.deepEqual(state,before);assert.equal(r.report().modules.kronos.status,'UNAVAILABLE');assert.equal(r.report().history.length,1);
 const p=JSON.parse(await readFile(join(root,'data','free-research.json'),'utf8'));assert.equal(p.history[0].module,'kronos');
 await r.tick(state);assert.equal(r.report().history.length,1);
 }finally{await rm(root,{recursive:true,force:true})}
});

const closedTime=Date.parse('2026-12-28T22:00:00Z');
const historicalRows=Array.from({length:40},(_,i)=>({time:time+3600000-(40-i)*300000,open:100+i/10,high:102+i/10,low:99+i/10,close:100+i/10,volume:100}));
const closedState={charts:{NVDA:{bars:historicalRows,quoteKind:'ALPACA_IEX'}}};
test('Kronos closed-session evaluation seals the six target candles before inference',()=>{
 const input=inputFor('kronos',closedState,closedTime);
 assert.equal(input.mode,'HISTORICAL_HOLDOUT');assert.equal(input.bars.length,34);assert.equal(input.horizon.length,6);
 assert.ok(input.bars.every(b=>b.time+300000<=input.asOf));
 assert.equal(input.asOf,input.horizon[0]);assert.deepEqual(input.holdoutActuals,historicalRows.slice(-6).map(b=>b.close));
 assert.equal(inputFor('kronos',closedState,closedTime,{NVDA:{lastHoldoutEnd:input.holdoutEnd}}),null);
 const gapped=structuredClone(closedState);gapped.charts.NVDA.bars.splice(-3,1);
 assert.equal(inputFor('kronos',gapped,closedTime),null);
});
test('holdout accuracy compares forecasts with the last-close baseline; rejects incomplete or misaligned output',()=>{
 const input=inputFor('kronos',closedState,closedTime);
 const predictions=input.horizon.map((t,i)=>({candleStart:new Date(t).toISOString(),close:input.holdoutActuals[i]}));
 const result=scoreHoldout(input,{status:'COMPLETE',forecasts:predictions});
 assert.equal(result.evaluation.mae,0);assert.ok(result.evaluation.naiveLastCloseMae>0);assert.equal(result.evaluation.directionAccuracy,1);
 assert.equal(result.mode,'HISTORICAL_HOLDOUT');
 assert.equal(scoreHoldout(input,{status:'COMPLETE',forecasts:predictions.slice(1)}).status,'UNAVAILABLE');
 assert.equal(scoreHoldout(input,{status:'COMPLETE',forecasts:predictions.map(f=>({...f,close:NaN}))}).status,'UNAVAILABLE');
});
test('holdout actuals stay out of the worker input and scored results persist without duplicate holdouts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-holdout-'));let n=0,now=closedTime;
 try{
 const dir=join(root,'research','.venv-kronos');await mkdir(dir,{recursive:true});await writeFile(join(dir,'.ready'),'installed');
 const r=createFreeResearch(root,{clock:()=>now,runner:async(m,input)=>{
   n++;assert.equal(input.holdoutActuals,undefined);assert.equal(input.holdoutEnd,undefined);
   assert.ok(input.bars.every(b=>b.time+300000<=input.asOf));
   return {status:'COMPLETE',forecasts:input.horizon.map(t=>({candleStart:new Date(t).toISOString(),close:input.bars.at(-1).close}))};
 }});
 await r.init();await r.tick(closedState);assert.equal(n,1);
 assert.equal(r.report().history[0].evaluation.mae,r.report().history[0].evaluation.naiveLastCloseMae);
 now+=600000;await r.tick(closedState);assert.equal(n,1);
 const r2=createFreeResearch(root,{clock:()=>now,runner:async()=>{n++;throw Error('duplicate')}});
 await r2.init();await r2.tick(closedState);assert.equal(n,1);
 }finally{await rm(root,{recursive:true,force:true})}
});

test('bounded-agent migration retries once outside session without resetting old research or portfolios',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alpaca-bounded-'));let calls=0;
 try{
 const dir=join(root,'research','.venv-tradingagents');await mkdir(dir,{recursive:true});await writeFile(join(dir,'.ready'),'installed');
 await mkdir(join(root,'data'),{recursive:true});
 await writeFile(join(root,'data','free-research.json'),JSON.stringify({modules:{tradingagents:{adapterRevision:'native-ollama-v1',lastAttempt:closedTime-1000}},history:[{module:'tradingagents',status:'UNAVAILABLE'}],coverage:{tradingagents:{NVDA:{attempts:4,completed:0,lastAttempt:closedTime-1000}}}}));
 const options={clock:()=>closedTime,runner:async(m,input)=>{calls++;assert.equal(m.key,'tradingagents');return {status:'COMPLETE',adapterRevision:'native-ollama-v2-bounded'}}};
 const r=createFreeResearch(root,options);await r.init();await r.tick(closedState);
 assert.equal(calls,1);assert.equal(r.report().history.length,2);assert.equal(r.report().coverageSummary.tradingagents.rounds,5);
 assert.equal(r.report().modules.tradingagents.adapterRevision,'native-ollama-v2-bounded');
 const again=createFreeResearch(root,options);await again.init();await again.tick(closedState);
 assert.equal(calls,1);
 }finally{await rm(root,{recursive:true,force:true})}
});
