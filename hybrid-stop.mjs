import {session} from './calendar.mjs';
import {FIVE,validateBars} from './market-data.mjs';
import {adaptiveSignal} from './adaptive.mjs';
export const HYBRID_ID='hybrid-stop-intraday';
export const HYBRID_RULES=Object.freeze({policy:'hybrid-atr-structure-v1',atrBars:14,atrMultiple:1.5,riskBudget:.50,targetNet:.75,breakEvenTrigger:.525,maxHoldingMs:45*60000,dailyLoss:2.5,maxPosition:125,minPosition:50});
const cents=x=>Math.round(x*100)/100, ceil=x=>Math.ceil(x*100-1e-8)/100, floor=x=>Math.floor(x*100+1e-8)/100;
export function proceedsAt(qty,bid,slippage=.0005,fee=.01){return floor(qty*bid*(1-slippage)-fee)}
export function hybridPlan(raw,now,entry,bid,maxPosition,slippage=.0005,fee=.01){
 const rules=HYBRID_RULES,date=session(now).date;
 const bars=validateBars(raw,now).filter(b=>session(b.time).date===date).slice(-15);
 if(bars.length!==15||bars.some((b,i)=>b.volume<=0||i&&b.time-bars[i-1].time!==FIVE)||now-bars.at(-1).time-FIVE>390000)return {reason:'Hybrid requires 14 true ranges from 15 contiguous session candles'};
 if(![entry,bid,maxPosition,slippage,fee].every(Number.isFinite)||entry<=0||bid<=0||bid>entry||maxPosition<=0||slippage<0||slippage>=1||fee<0)return {reason:'Hybrid pricing unavailable'};
 const atr14=bars.slice(1).reduce((sum,b,i)=>sum+Math.max(b.high-b.low,Math.abs(b.high-bars[i].close),Math.abs(b.low-bars[i].close)),0)/14;
 const support=Math.min(...bars.slice(-4).map(b=>b.low)),stop=Math.min(entry-rules.atrMultiple*atr14,support-.1*atr14);
 if(!(atr14>0&&stop>0&&stop<bid))return {reason:'Hybrid structure stop is unavailable or already crossed'};
 const unitLoss=entry-stop*(1-slippage);
 // Reserve two cents for adverse cent rounding, in addition to both fees.
 const qty=Math.floor(Math.min((Math.min(maxPosition,rules.maxPosition)-fee)/entry,(rules.riskBudget-2*fee-.02)/unitLoss)*1e6)/1e6;
 if(!(qty>0))return {reason:'Hybrid risk sizing unavailable'};
 const cost=ceil(qty*entry+fee),plannedLoss=cents(cost-proceedsAt(qty,stop,slippage,fee));
 if(cost<rules.minPosition||cost>maxPosition||cost>rules.maxPosition||plannedLoss>rules.riskBudget||plannedLoss<=0)return {reason:'Hybrid risk budget cannot support a $50 minimum position'};
 const breakEvenBid=(cost+fee+.01)/(qty*(1-slippage));
 return {qty,cost,stop,targetNet:rules.targetNet,atr14,support,plannedLoss,breakEvenBid,policy:rules.policy};
}
export function updateHybridProtection(position,net){
 if(net>=HYBRID_RULES.breakEvenTrigger&&!position.breakEvenActivated){
  position.stop=Math.max(position.stop,position.hybridRisk.breakEvenBid);
  position.breakEvenActivated=true;
 }
}
// Paired historical outcomes for identical V4 entry signals. Both legs use
// modeled 10 bps per side + one-cent fees; incomplete paths are excluded.
function simulate(bars,start,plan,limit,hybrid){
 let stop=plan.stop,activated=false;
 for(let j=start;j<bars.length&&j<start+limit;j++){
  const b=bars[j];
  if(session(b.time).date!==session(bars[start].time).date||(j>start&&b.time!==bars[j-1].time+FIVE))return null;
  const target=(plan.cost+plan.targetNet+.01+.01)/(plan.qty*.999);
  let exit=null;
  if(b.low<=stop)exit=Math.min(b.open,stop);
  else if(b.high>=target)exit=target;
  else if(j===start+limit-1||session(b.time).minute>=session(b.time).closeMinute-5)exit=b.close;
  if(exit!==null)return {net:cents(proceedsAt(plan.qty,exit,.001)-plan.cost),end:j};
  // Only a confirmed completed bar can ratchet the next bar's stop.
  if(hybrid&&!activated&&proceedsAt(plan.qty,b.close,.001)-plan.cost>=HYBRID_RULES.breakEvenTrigger){stop=Math.max(stop,plan.breakEvenBid);activated=true;}
 }
 return null;
}
export function pairedReplay(stockRaw,marketRaw,now){
 const date=session(now).date;
 const bars=validateBars(stockRaw,now).filter(b=>session(b.time).date<date);
 const market=new Map(validateBars(marketRaw,now).map(b=>[b.time,b]));
 const pairs=[];let rejected=0,incomplete=0;
 for(let i=14;i<bars.length-1;i++){
  const w=bars.slice(i-11,i+1),m=w.map(b=>market.get(b.time)),next=bars[i+1];
  if(m.some(b=>!b)||next.time!==bars[i].time+FIVE)continue;
  const sig=adaptiveSignal(w,m);if(!sig)continue;
  const entry=next.open*1.001,qty=Math.floor((125-.01)/entry*1e6)/1e6;
  const capital=ceil(qty*entry+.01),control={qty,cost:capital,stop:entry*(1-sig.riskPct/100),targetNet:cents(capital*sig.targetPct/100)};
  const hybrid=hybridPlan(bars.slice(i-14,i+1),next.time,entry,next.open,125,.001);
  if(!hybrid.qty){rejected++;continue}
  const a=simulate(bars,i+1,control,15,false),b=simulate(bars,i+1,hybrid,9,true);
  if(!a||!b){incomplete++;continue}
  pairs.push({strategy:sig.strategy,control:a.net,hybrid:b.net});
  // One pair per symbol at a time; cooldown after both modeled exits.
  i=Math.max(a.end,b.end)+6;
 }
 return {pairs,rejected,incomplete};
}
export function pairedReport(charts,now){
 const bm=charts.SPY?.quoteKind==='ALPACA_IEX'?charts.SPY:charts.VOO?.quoteKind==='ALPACA_IEX'?charts.VOO:null;
 const keys=bm?Object.keys(charts).filter(k=>k!==bm.symbol&&charts[k].quoteKind==='ALPACA_IEX').sort().slice(0,60):[];
 const results=keys.map(k=>pairedReplay(charts[k].bars,bm.bars,now)),pairs=results.flatMap(x=>x.pairs);
 const metric=key=>{const x=pairs.map(p=>p[key]),w=x.filter(n=>n>0),l=x.filter(n=>n<0),loss=-l.reduce((a,b)=>a+b,0);return {trades:x.length,wins:w.length,net:cents(x.reduce((a,b)=>a+b,0)),profitFactor:loss?cents(w.reduce((a,b)=>a+b,0)/loss):null}};
 return {status:!bm?'WAITING':pairs.length?'MODELED_MATCHED_SAMPLE':'INSUFFICIENT_SAMPLE',at:new Date(now).toISOString(),symbols:keys.length,pairs:pairs.length,riskRejected:results.reduce((a,b)=>a+b.rejected,0),incomplete:results.reduce((a,b)=>a+b.incomplete,0),control:metric('control'),hybrid:metric('hybrid')};
}
