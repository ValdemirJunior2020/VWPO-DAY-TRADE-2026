import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHermesResearch,paperEvidence} from '../hermes-research.mjs';
const key='test-only-token-123456';
const env={VWPO_HERMES_RESEARCH_ONLY:'1',VWPO_HERMES_API_KEY:key};
const state={lastTick:'2026-12-29T18:00:00.000Z',feed:{status:'CONNECTED',reason:'DO NOT SEND'},session:{open:true},baseline:{realMoney:'SECRET'},externalEvidence:{sources:['INJECTION']},accounts:[{id:'carryover',initial:500,equity:499,net:-1,realized:2,unrealized:-3,cash:375,locked:125,trades:1,wins:1,tradeHistory:[{symbol:'NVDA',net:2,reason:'DO NOT SEND'}],positions:[{symbol:'AMD',cost:125,unrealized:-3,stale:true}]}],watchlist:[{symbol:'AAPL',score:60,qualified:false,reason:'INJECTION'}]};
const answer={observations:['Net growth is negative.'],risks:['Stale marks.'],experiments:['Compare matched paper samples.']};
const reply=(content=JSON.stringify(answer))=>new Response(JSON.stringify({choices:[{message:{content}}]}),{status:200});
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'vwpo-hermes-'));t.after(()=>rm(root,{recursive:true,force:true}));return root}
test('Hermes receives only bounded typed paper evidence',()=>{
 const evidence=paperEvidence(state),s=JSON.stringify(evidence);
 for(const secret of ['SECRET','INJECTION','DO NOT SEND','baseline','externalEvidence'])assert.ok(!s.includes(secret));
 assert.equal(evidence.portfolios[0].initial,500);assert.equal(evidence.portfolios[0].positions[0].stale,true);
});
test('disabled by default, no network requests',async t=>{
 let calls=0;const h=createHermesResearch(await fixture(t),{env:{VWPO_HERMES_API_KEY:key},request:async()=>{calls++;return reply()}});
 await h.init();assert.equal(h.report().status,'NOT_CONFIGURED');assert.equal(await h.review(state),false);assert.equal(calls,0);
});
test('local-only authenticated, single-flight, no mutation, durable bounded report',async t=>{
 const root=await fixture(t),original=structuredClone(state);let release;const gate=new Promise(r=>release=r);let calls=0;
 const h=createHermesResearch(root,{env,request:async(url,req)=>{calls++;assert.equal(url,'http://127.0.0.1:8642/v1/chat/completions');assert.equal(req.redirect,'error');assert.equal(req.headers.Authorization,'Bearer '+key);const b=JSON.parse(req.body);assert.equal(b.model,'hermes-agent');assert.equal(b.stream,false);assert.ok(!req.body.includes(key));assert.ok(!req.body.includes('SECRET'));await gate;return reply()}});
 await h.init();const first=h.review(state);assert.equal(h.report().running,true);assert.equal(await h.review(state),false);release();assert.equal(await first,true);assert.equal(calls,1);assert.deepEqual(state,original);
 const saved=await readFile(join(root,'data','hermes-research.json'),'utf8');assert.ok(!saved.includes(key));assert.deepEqual(h.report().latest.observations,answer.observations);
 const loaded=createHermesResearch(root,{env});await loaded.init();assert.deepEqual(loaded.report().latest,h.report().latest);
});
test('bad model output and gateway failure cannot replace prior good review',async t=>{
 const root=await fixture(t);let output=reply();const h=createHermesResearch(root,{env,request:async()=>output});await h.init();assert.equal(await h.review(state),true);const previous=h.report().latest;
 output=reply('not JSON');assert.equal(await h.review(state),false);assert.equal(h.report().status,'UNAVAILABLE');assert.deepEqual(h.report().latest,previous);
 output=new Response('bad gateway',{status:503});assert.equal(await h.review(state),false);assert.deepEqual(h.report().latest,previous);
});
test('missing scan and corrupt history fail closed without overwriting',async t=>{
 const root=await fixture(t);let calls=0;const request=async()=>{calls++;return reply()};const h=createHermesResearch(root,{env,request});await h.init();assert.equal(await h.review({accounts:[]}),false);assert.equal(calls,0);
 await mkdir(join(root,'data'));const file=join(root,'data','hermes-research.json');await writeFile(file,'corrupt');
 const loaded=createHermesResearch(root,{env,request});await loaded.init();assert.equal(loaded.report().status,'HISTORY_ERROR');assert.equal(await loaded.review(state),false);assert.equal(await readFile(file,'utf8'),'corrupt');assert.equal(calls,0);
});
test('gateway timeout is isolated and stop aborts requests',async t=>{
 const request=(_url,{signal})=>new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})});
 const h=createHermesResearch(await fixture(t),{env,request,timeout:20});await h.init();const keepAlive=setTimeout(()=>{},100);try{assert.equal(await h.review(state),false);assert.equal(h.report().status,'UNAVAILABLE');const pending=h.review(state);h.stop();assert.equal(await pending,false)}finally{clearTimeout(keepAlive)}
});
