import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isolatedEnv,inputFor,createFreeResearch} from '../free-research.mjs';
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
