import {appendFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
// Records each scan, not just successful entries. Reasons are first reported
// failures, not a claim that all independent strategy gates were evaluated.
export function decisionRecord(state,feed){
 if(!state.session?.open||!/^\d{4}-\d{2}-\d{2}$/.test(state.session.date))return null;
 const broad=state.broadExperiment,adaptive=state.adaptiveExperiment,hybrid=state.hybridExperiment;
 const evidence=new Map();
 for(const r of [...(feed.broadExitRows||[]),...(feed.broadRows||[])]){
  if(!evidence.has(r.symbol)||r.time>=evidence.get(r.symbol).time)evidence.set(r.symbol,r);
 }
 const compact=(c,policy)=>{const r=evidence.get(c.symbol);return {policy,symbol:c.symbol,qualified:c.qualified===true,score:c.score??0,reason:String(c.reason??'Unknown').slice(0,300),quote:r?{bid:r.bid,ask:r.ask,time:r.time,kind:r.quoteKind,exitOnlyReason:r.exitOnlyReason??null}:null,signalBar:state.charts?.[c.symbol]?.bars?.at(-1)?.time??null}};
 const candidates=[...(broad?.candidates??[]).map(c=>compact(c,broad.policy)),...(adaptive?.candidates??[]).map(c=>compact(c,adaptive.policy))];
 const decisions=[...(broad?.accounts??[]),...(adaptive?[{id:'adaptive-intraday',decisions:adaptive.decisions}]:[]),...(hybrid?[{id:'hybrid-stop-intraday',decisions:hybrid.decisions}]:[])];
 return {version:1,date:state.session.date,at:state.lastTick,feed:state.feed.status,historyStatus:state.feed.historyStatus??null,candidates,decisions};
}
export function journalSummary(previous,record){
 const s=previous?.date===record.date?structuredClone(previous):{date:record.date,scans:0,policies:{},status:'PENDING'};
 s.scans++;s.status='PENDING';s.lastAt=record.at;
 for(const c of record.candidates){const p=s.policies[c.policy]??={checks:0,qualified:0,firstReasons:{}};p.checks++;if(c.qualified)p.qualified++;else p.firstReasons[c.reason]=(p.firstReasons[c.reason]??0)+1;}
 return s;
}
export async function appendDecision(root,record){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(record?.date??''))throw Error('Invalid journal date');
 const dir=join(root,'data','decisions');await mkdir(dir,{recursive:true});await appendFile(join(dir,record.date+'.ndjson'),JSON.stringify(record)+'\n','utf8');
}
