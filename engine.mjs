import {randomUUID} from 'node:crypto';
import {session,nextSettlement} from './calendar.mjs';
import {SYMBOLS,fresh,validateBars,usableForExit} from './market-data.mjs';
import {analyze,analyzeBroad,BROAD_ENTRY_POLICY,indicators,rollingEvidence} from './strategies.mjs';
import {ADAPTIVE_ID,ADAPTIVE_POLICY,analyzeAdaptive,replayReport} from './adaptive.mjs';
import {HYBRID_ID,HYBRID_RULES,hybridPlan,updateHybridProtection,pairedReport} from './hybrid-stop.mjs';
export {ADAPTIVE_ID,HYBRID_ID};
export const INITIAL=500, MODEL_SLIPPAGE=.0005, COST=.01;
const round=n=>Math.round(n*100)/100, qtyFloor=n=>Math.floor(n*1e6)/1e6;
function account(id){return {id,initial:INITIAL,cash:INITIAL,unsettled:[],positions:[],trades:[],marks:{},daily:[],high:INITIAL,drawdown:0,entries:{},equity:INITIAL,realized:0,lastAction:'Waiting for qualified data',lastSignal:null,entryBars:{}}}
export function newState(){return {version:1,paused:false,createdAt:new Date().toISOString(),lastTick:null,session:null,feed:{status:'WAITING',reason:'Awaiting first scan'},watchlist:[],charts:{},accounts:[account('carryover'),account('intraday')],events:[],research:{status:'WAITING',agents:[]},baseline:null}}
export const BROAD_IDS=['broad-carryover','broad-intraday'];
export const isBroad=a=>BROAD_IDS.includes(a.id)||a.id===ADAPTIVE_ID||a.id===HYBRID_ID;
export function enableAdaptive(state){const s=enableBroad(state);if(!s.accounts.some(a=>a.id===ADAPTIVE_ID))s.accounts.push(account(ADAPTIVE_ID));return s;}
export function enableHybrid(state){const s=enableAdaptive(state);if(!s.accounts.some(a=>a.id===HYBRID_ID))s.accounts.push(account(HYBRID_ID));return s;}
export function enableBroad(state){
 const s=structuredClone(state);
 for(const id of BROAD_IDS)if(!s.accounts.some(a=>a.id===id))s.accounts.push(account(id));
 return s;
}
export function broadConfig(cfg){return {...cfg,maxPosition:Math.min(125,cfg.maxPosition),maxDailyEntries:4,maxPositions:3}}
function event(s,now,kind,detail){s.events.push({time:new Date(now).toISOString(),kind,detail});if(s.events.length>2000)s.events.splice(0,s.events.length-2000)}
export function release(a,date){const due=a.unsettled.filter(x=>x.date!==null&&x.date<=date);a.cash=round(a.cash+due.reduce((n,x)=>n+x.amount,0));a.unsettled=a.unsettled.filter(x=>x.date===null||x.date>date)}
export function equity(a){return round(a.cash+a.unsettled.reduce((s,x)=>s+x.amount,0)+a.positions.reduce((s,p)=>s+p.qty*(a.marks[p.symbol]?.bid??p.entry)*(1-MODEL_SLIPPAGE)-COST,0))}
export function summary(a,now=Date.now()){
  const pos=a.positions.map(p=>{const m=a.marks[p.symbol],mark=m?.bid??null,net=mark===null?null:round(p.qty*mark*(1-MODEL_SLIPPAGE)-COST-p.cost);return {...p,mark,unrealized:net,markTime:m?.time??null,stale:!m||now-m.time>90000,holdingHours:(now-p.openedAt)/3600000}});
  const wins=a.trades.filter(t=>t.net>0),losses=a.trades.filter(t=>t.net<0),grossWin=wins.reduce((s,t)=>s+t.net,0),grossLoss=-losses.reduce((s,t)=>s+t.net,0);
  return {id:a.id,initial:a.initial,cash:a.cash,unsettled:round(a.unsettled.reduce((s,x)=>s+x.amount,0)),equity:equity(a),net:round(equity(a)-a.initial),realized:round(a.realized),unrealized:pos.some(p=>p.unrealized===null)?null:round(pos.reduce((s,p)=>s+p.unrealized,0)),invested:round(pos.reduce((s,p)=>s+p.cost,0)),locked:round(pos.filter(p=>p.unrealized!==null&&p.unrealized<0).reduce((s,p)=>s+p.cost,0)),positions:pos,trades:a.trades.length,wins:wins.length,winRate:a.trades.length?wins.length/a.trades.length:null,averageWin:wins.length?round(grossWin/wins.length):null,averageLoss:losses.length?round(-grossLoss/losses.length):null,profitFactor:grossLoss?grossWin/grossLoss:null,drawdown:a.drawdown,averageHoldingHours:a.trades.length?a.trades.reduce((s,x)=>s+(x.closedAt-x.openedAt)/3600000,0)/a.trades.length:null,lastAction:a.lastAction,history:a.daily,tradeHistory:a.trades.slice(-100)};
}
function mark(a,row){if(!a.marks[row.symbol]||row.time>a.marks[row.symbol].time)a.marks[row.symbol]={bid:row.bid,time:row.time}}
function buy(a,c,row,now,ss,config){
 a.entryBars??={};const signalBar=c.metrics.last.time;if(a.positions.length>=(config.maxPositions??1)||a.positions.some(p=>p.symbol===row.symbol)||a.entries[ss.date]>=config.maxDailyEntries||a.cash<=1||a.entryBars[row.symbol]>=signalBar)return false;
 const price=row.ask*(1+MODEL_SLIPPAGE),max=Math.min(config.maxPosition,a.cash),hybrid=a.id===HYBRID_ID;
 const plan=hybrid?hybridPlan(row.bars,now,price,row.bid,max):null;
 if(hybrid&&!plan?.qty)return false;
 const qty=hybrid?plan.qty:qtyFloor((max-COST)/price);
 const adaptive=a.id===ADAPTIVE_ID&&c.entryEvidence?.policy===ADAPTIVE_POLICY;
 const active=isBroad(a)&&c.entryEvidence?.active===true;
 if((active||adaptive)&&max<50)return false;
 if(!(qty>0)||qty*price<1)return false;
 const cost=hybrid?plan.cost:Math.ceil((qty*price+COST)*100-1e-8)/100;
 if(cost>a.cash||cost>config.maxPosition)return false;
 a.cash=round(a.cash-cost);a.positions.push({id:randomUUID(),symbol:row.symbol,qty,entry:price,cost,openedAt:now,openedDate:ss.date,strategy:c.strategy,stop:hybrid?plan.stop:adaptive?price*(1-c.entryEvidence.riskPct/100):Math.max(.01,price-c.metrics.atr*1.5,active?price*.9925:0),targetNet:hybrid?plan.targetNet:adaptive?round(cost*c.entryEvidence.targetPct/100):active?round(cost*.005):config.targetNet,quoteKind:row.quoteKind,...(c.entryEvidence?{entryEvidence:c.entryEvidence}:{}),bestNet:null,lastObserved:row.time,...(hybrid?{hybridRisk:plan,breakEvenActivated:false}:{})});
 a.entries[ss.date]=(a.entries[ss.date]||0)+1;a.entryBars[row.symbol]=signalBar;a.lastAction='Simulated BUY '+row.symbol+' · '+c.strategy;a.lastSignal=c.strategy;return true;
}
function checkExit(a,p,row,now,ss,config,allowed){
 const normal=fresh(row,now,allowed)&&!row?.exitOnlyReason;
 const degraded=a.id.endsWith('intraday')&&usableForExit(row,now,allowed)&&(!isBroad(a)||row.quoteKind==='ALPACA_IEX');
 if(!row||(!normal&&!degraded)||row.time<=p.lastObserved)return null;
 p.lastObserved=row.time;
 const proceeds=Math.floor((p.qty*row.bid*(1-MODEL_SLIPPAGE)-COST)*100+1e-8)/100,net=round(proceeds-p.cost);
 p.bestNet=Math.max(p.bestNet??-Infinity,net);
 const hybrid=a.id===HYBRID_ID;
 if(hybrid)updateHybridProtection(p,net);
 let reason=hybrid&&config.hybridHalt?'Hybrid daily loss halt':null;
 if(!reason&&config.trailing){
    if(net>=p.targetNet&&p.bestNet>=p.targetNet&&net<=Math.max(p.targetNet,p.bestNet*.7))reason='Trailing profit';
 }else if(!reason&&net>=p.targetNet)reason='Net profit target';
 if(a.id.endsWith('intraday')&&!reason){if(ss.date!==p.openedDate)reason='Unresolved close from prior session';else if(ss.minute>=ss.closeMinute-5)reason='Intraday session close';else if(row.bid<=p.stop)reason=hybrid?(p.breakEvenActivated?'Hybrid break-even stop':'Hybrid ATR structure stop'):'Intraday ATR stop';else if(hybrid&&now-p.openedAt>=HYBRID_RULES.maxHoldingMs)reason='Hybrid 45-minute time exit';else if(a.id===ADAPTIVE_ID&&now-p.openedAt>=75*60000)reason='Adaptive time exit'}
 if(!reason)return null;
 const settlement=nextSettlement(ss.date);
 const trade={id:p.id,symbol:p.symbol,qty:p.qty,entry:p.entry,exit:row.bid*(1-MODEL_SLIPPAGE),cost:p.cost,proceeds,net,strategy:p.strategy,openedAt:p.openedAt,closedAt:now,reason,settlement,fillType:'LOCAL_SIMULATION',...(!normal?{exitOnly:true,exitOnlyReason:row.exitOnlyReason??'ENTRY_SPREAD_OR_PRICE_GATE'}:{}),...(p.entryEvidence?{entryEvidence:p.entryEvidence}:{}),quoteKind:row.quoteKind,...(hybrid?{hybridRisk:p.hybridRisk,finalStop:p.stop,breakEvenActivated:p.breakEvenActivated}:{})};
 a.trades.push(trade);a.realized=round(a.realized+net);a.unsettled.push({date:settlement,amount:proceeds});a.positions=a.positions.filter(x=>x.id!==p.id);a.lastAction='Simulated SELL '+p.symbol+' · '+reason;return trade;
}
export function config(env=process.env){
 const x=Number(env.VWPO_MAX_POSITION??125),n=Number(env.VWPO_TARGET_NET??1);
 return {maxPosition:Number.isFinite(x)?Math.max(1,Math.min(INITIAL,x)):125,targetNet:Number.isFinite(n)?Math.max(.01,Math.min(50,n)):1,maxDailyEntries:2,trailing:env.VWPO_TRAILING==='1',enabledStrategies:null}
}
function daily(a,date){const row={date,equity:a.equity,realized:a.realized};if(a.daily.at(-1)?.date===date)a.daily[a.daily.length-1]=row;else a.daily.push(row)}
export function step(state,feed,now=Date.now(),cfg=config()){
 const s=structuredClone(state),ss=session(now);s.session=ss;s.lastTick=new Date(now).toISOString();
 s.feed={source:feed.source,kind:feed.kind,status:feed.status,reason:feed.reason,rows:feed.rows?.length??0,exitOnlyQuotes:feed.exitRows?.length??0,historyStatus:feed.historyStatus??null};
 const rows=(feed.rows||[]).filter(r=>SYMBOLS.includes(r.symbol)&&fresh(r,now)&&ss.open);
 for(const r of rows){const old=s.charts[r.symbol]?.bars??[];r.bars=validateBars([...old,...r.bars],now);s.charts[r.symbol]={symbol:r.symbol,price:r.price,time:r.time,quoteKind:r.quoteKind,bars:r.bars}}
 const bench=rows.find(r=>r.symbol==='VOO')||rows.find(r=>r.symbol==='SPY'),bm=bench?indicators(bench,now):null;
 const trend=bm?(bm.e9>=bm.e21?'UP':'DOWN'):null;
 const qualify=(input,allowed,broader=false,benchmark=null)=>input.map(r=>broader?analyzeBroad(r,now,benchmark,allowed):analyze(r,now,trend,allowed)).map(c=>{
   if(Array.isArray(cfg.enabledStrategies)&&!cfg.enabledStrategies.includes(c.strategy)){const next=c.strategies.filter(x=>x.qualified&&cfg.enabledStrategies.includes(x.name)).sort((a,b)=>b.score-a.score)[0];return {...c,qualified:c.qualified&&!!next,strategy:next?.name??null,score:next?.score??0,reason:next?.reason??'Strategy disabled'}}return c
 }).sort((a,b)=>Number(b.qualified)-Number(a.qualified)||b.score-a.score);
 const candidates=qualify(rows,SYMBOLS);
 s.watchlist=SYMBOLS.map(symbol=>{const c=candidates.find(x=>x.symbol===symbol);const r=rows.find(x=>x.symbol===symbol);return c?{...c,price:r.price,time:r.time}:{symbol,qualified:false,score:0,reason:'No fresh eligible quote',price:null,time:null}}).sort((a,b)=>Number(b.qualified)-Number(a.qualified)||b.score-a.score);
 const approved=Array.isArray(feed.broadSymbols)?feed.broadSymbols:[];
 const held=[...new Set(s.accounts.filter(isBroad).flatMap(a=>a.positions.map(p=>p.symbol)))];
 const broadAllowed=[...new Set([...approved,...held])];
 const broadRows=(feed.broadRows||[]).filter(r=>broadAllowed.includes(r.symbol)&&r.quoteKind==='ALPACA_IEX'&&fresh(r,now,broadAllowed)&&ss.open&&session(r.time).open&&session(r.time).date===ss.date);
 for(const r of broadRows){const old=s.charts[r.symbol]?.quoteKind==='ALPACA_IEX'?s.charts[r.symbol].bars:[];const bars=validateBars([...old,...r.bars],now);r.bars=bars;if(!rows.some(x=>x.symbol===r.symbol&&x.quoteKind!=='ALPACA_IEX'))s.charts[r.symbol]={symbol:r.symbol,price:r.price,time:r.time,quoteKind:r.quoteKind,bars}}
 const broadBenchmarkRows=[...broadRows,...rows].filter(r=>r.quoteKind==='ALPACA_IEX'&&['VOO','SPY'].includes(r.symbol)&&fresh(r,now));
 const broadBench=broadBenchmarkRows.find(r=>r.symbol==='VOO'&&indicators(r,now))||broadBenchmarkRows.find(r=>r.symbol==='SPY'&&indicators(r,now))||broadBenchmarkRows.find(r=>rollingEvidence(r,now,['VOO','SPY']))||null;
 const broadCandidates=qualify(broadRows.filter(r=>approved.includes(r.symbol)),[...new Set([...broadAllowed,...SYMBOLS])],true,broadBench);
 const hybridEnabled=s.accounts.some(a=>a.id===HYBRID_ID),adaptiveEnabled=s.accounts.some(a=>a.id===ADAPTIVE_ID)||hybridEnabled;
 // Same benchmark priority as historical replay; broad V3 remains unchanged.
 const adaptiveBench=broadBenchmarkRows.find(r=>r.symbol==='SPY')||broadBenchmarkRows.find(r=>r.symbol==='VOO')||null;
 const adaptiveCandidates=adaptiveEnabled?broadRows.filter(r=>approved.includes(r.symbol)).map(r=>analyzeAdaptive(r,adaptiveBench,now,broadAllowed)).sort((a,b)=>Number(b.qualified)-Number(a.qualified)||b.score-a.score):[];
 if(adaptiveEnabled){s.adaptiveExperiment={policy:ADAPTIVE_POLICY,at:s.lastTick,qualified:adaptiveCandidates.filter(c=>c.qualified).length,candidates:approved.map(symbol=>{const c=adaptiveCandidates.find(x=>x.symbol===symbol);return c?{symbol,qualified:c.qualified,score:c.score,reason:c.reason}:{symbol,qualified:false,score:0,reason:'No eligible IEX entry quote'};}),decisions:[]};if(ss.open&&(s.adaptiveReplay?.entryPolicy!==ADAPTIVE_POLICY||!s.adaptiveReplay?.at||now-Date.parse(s.adaptiveReplay.at)>=15*60000)){s.adaptiveReplay={...replayReport(s.charts,now),entryPolicy:ADAPTIVE_POLICY,at:s.lastTick}}}
 if(hybridEnabled){s.hybridExperiment={policy:HYBRID_RULES.policy,at:s.lastTick,rules:HYBRID_RULES,qualified:adaptiveCandidates.filter(c=>c.qualified).length,decisions:[]};if(ss.open&&(s.hybridReplay?.entryPolicy!==ADAPTIVE_POLICY||!s.hybridReplay?.at||now-Date.parse(s.hybridReplay.at)>=15*60000))s.hybridReplay={...pairedReport(s.charts,now),entryPolicy:ADAPTIVE_POLICY};}
 const audit={policy:BROAD_ENTRY_POLICY,at:s.lastTick,approvedPool:feed.broadPoolSize??0,requested:approved.length,fresh:broadRows.length,exitOnlyQuotes:feed.broadExitRows?.length??0,qualified:broadCandidates.filter(c=>c.qualified).length,reason:feed.broadReason??'Broad experiment awaiting eligible data',candidates:approved.map(symbol=>{const c=broadCandidates.find(c=>c.symbol===symbol);return c?{symbol,qualified:c.qualified,score:c.score,reason:c.reason,strategy:c.strategy,entryEvidence:c.entryEvidence,price:broadRows.find(r=>r.symbol===symbol)?.price??null}:{symbol,qualified:false,score:0,reason:'No fresh eligible IEX quote',price:null}}),accounts:[]};
 for(const a of s.accounts){
  const hybrid=a.id===HYBRID_ID,adaptive=a.id===ADAPTIVE_ID,broad=isBroad(a),acfg=(adaptive||hybrid)?{...broadConfig(cfg),maxPositions:2,maxDailyEntries:4,trailing:false}:broad?broadConfig(cfg):cfg,arows=broad?broadRows:rows,acandidates=(adaptive||hybrid)?adaptiveCandidates:broad?broadCandidates:candidates,allowed=broad?broadAllowed:SYMBOLS;
  if(hybrid&&ss.tradingDay&&a.hybridDaily?.date!==ss.date)a.hybridDaily={date:ss.date,baseline:equity(a),halted:false};
  release(a,ss.date);for(const r of arows)mark(a,r);
  // Keep held symbols priced by the latest valid actual bid even when
  // the quote fails entry requirements. No quote from another feed.
  const exitCandidates=(broad?[...(feed.broadExitRows||[]),...(feed.broadRows||[])]:[...(feed.exitRows||[]),...(feed.rows||[])]).filter(r=>a.positions.some(p=>p.symbol===r.symbol)&&usableForExit(r,now,allowed)&&(!broad||r.quoteKind==='ALPACA_IEX'));
  for(const r of exitCandidates)mark(a,r);
  const updateHalt=()=>{if(hybrid&&ss.open&&a.hybridDaily){a.hybridDaily.net=round(equity(a)-a.hybridDaily.baseline);if(a.hybridDaily.net<=-HYBRID_RULES.dailyLoss)a.hybridDaily.halted=true;acfg.hybridHalt=a.hybridDaily.halted;}};
  updateHalt();
  const decisions=[];
  let sold=false;
  if(ss.open&&!s.paused){
   for(const p of [...a.positions]){
    const normal=arows.find(r=>r.symbol===p.symbol);
    const degraded=a.id.endsWith('intraday')?exitCandidates.filter(r=>r.symbol===p.symbol).sort((x,y)=>y.time-x.time)[0]:null;
    const r=degraded&&(!normal||degraded.time>normal.time)?degraded:normal;
    const t=checkExit(a,p,r,now,ss,acfg,allowed);if(t){sold=true;event(s,now,'SELL',a.id+' '+t.symbol+' '+t.net.toFixed(2)+' USD simulated'+(t.exitOnly?' · exit-only bid':''))}
   }
   updateHalt();
  }
  if(ss.open&&!s.paused&&(broad?feed.broadStatus==='CONNECTED':feed.status==='CONNECTED')){
   for(const c of acandidates.filter(x=>x.qualified)){
    const r=arows.find(r=>r.symbol===c.symbol);
    let reason=hybrid&&a.hybridDaily?.halted?'Hybrid daily loss halt':hybrid&&a.positions.some(p=>!arows.some(x=>x.symbol===p.symbol))?'Hybrid held quote unavailable':(adaptive||hybrid)&&a.trades.some(t=>t.symbol===c.symbol&&now-t.closedAt<30*60000)?'Adaptive re-entry cooldown':sold?'Exit completed this tick':ss.minute>=ss.closeMinute-20?'Entry window closed':a.positions.length>=(acfg.maxPositions??1)?'Position limit':a.positions.some(p=>p.symbol===c.symbol)?'Already held':(a.entries[ss.date]||0)>=acfg.maxDailyEntries?'Daily entry limit':a.cash<=1?'Insufficient settled cash':(a.entryBars?.[c.symbol]??0)>=c.metrics.last.time?'Already used completed signal bar':null;
    if(!reason&&hybrid){const p=hybridPlan(r.bars,now,r.ask*(1+MODEL_SLIPPAGE),r.bid,Math.min(acfg.maxPosition,a.cash));if(!p.qty)reason=p.reason;}
    if(!reason){if(buy(a,c,r,now,ss,acfg)){event(s,now,'BUY',a.id+' '+c.symbol+' · '+c.strategy);reason='Simulated BUY'}else reason='Sizing or cash gate'}
    decisions.push({symbol:c.symbol,reason});
    // Preserve original one-entry-per-tick and candidate-selection behavior.
    if(!broad)break;
   }
  }else if(broad)decisions.push({symbol:null,reason:s.paused?'Paused':!ss.open?'Market closed':'No verified feed'});
  if(hybrid){s.hybridExperiment.decisions=decisions;s.hybridExperiment.daily=a.hybridDaily??null;}else if(adaptive)s.adaptiveExperiment.decisions=decisions;else if(broad)audit.accounts.push({id:a.id,decisions});
  if(a.positions.length&&a.id.endsWith('intraday')&&!ss.open)a.lastAction='Unclosed intraday position: waiting for next verified session/quote; no invented fill';
  a.equity=equity(a);a.high=Math.max(a.high,a.equity);a.drawdown=Math.max(a.drawdown,(a.high-a.equity)/a.high);
  if(ss.tradingDay)daily(a,ss.date);
 }
 if(s.accounts.some(isBroad)){s.broadExperiment=audit;if(ss.open)s.broadAuditHistory=[...(s.broadAuditHistory??[]),audit].slice(-500)}
 // Keep the visible watchlist bounded and include expanded candidates for chart selection.
 s.watchlist.push(...audit.candidates.filter(c=>!SYMBOLS.includes(c.symbol)).map(c=>({...c,metrics:broadCandidates.find(x=>x.symbol===c.symbol)?.metrics,strategies:broadCandidates.find(x=>x.symbol===c.symbol)?.strategies,time:broadRows.find(r=>r.symbol===c.symbol)?.time??null})));
 const keepCharts=new Set([...SYMBOLS,...held,...approved,...Object.keys(s.charts).sort((a,b)=>(s.charts[b].time??0)-(s.charts[a].time??0)).slice(0,160)]);
 s.charts=Object.fromEntries(Object.entries(s.charts).filter(([key])=>keepCharts.has(key)));
 s.research={status:feed.status==='CONNECTED'?'OBSERVED':'WAITING',agents:[
  {name:'Market intelligence',status:trend??'UNAVAILABLE',detail:bm?'Benchmark EMA trend from completed bars':'Awaiting benchmark'},
  {name:'Technical analyst',status:candidates.length?'COMPLETE':'WAITING',detail:candidates.find(x=>x.qualified)?.strategy??'No qualified setup'},
  {name:'Entry investigator',status:candidates.some(x=>x.qualified)?'QUALIFIED':'NO TRADE',detail:candidates[0]?.reason??'Data unavailable'},
  {name:'Risk guardian',status:s.paused?'PAUSED':ss.open?'GUARDED':'CLOSED',detail:'Freshness, long-only allowlist, cash and exposure gates'},
  {name:'Fundamental & news',status:'NOT WIRED',detail:'No verified news/fundamental feed configured; no claims fabricated'}
 ]};
 return s;
}
export function publicState(s,now=Date.now()){return {...s,accounts:s.accounts.map(a=>summary(a,now)),settings:{...config(),broad:broadConfig(config())},mode:'LOCAL PAPER SIMULATION · NO BROKER ORDERS'}}




