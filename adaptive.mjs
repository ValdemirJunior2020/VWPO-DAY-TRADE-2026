import {session} from './calendar.mjs';
import {FIVE,fresh,validateBars} from './market-data.mjs';
export const ADAPTIVE_ID='adaptive-intraday', ADAPTIVE_POLICY='adaptive-v5';
export const ADAPTIVE_POSITION=125;
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const pct=(a,b)=>100*(a/b-1);
const clamp=(a,min,max)=>Math.max(min,Math.min(max,a));
const r2=x=>Math.round(x*100)/100;
// Input windows must be completed, aligned, same-session bars. No quote is
// invented for the historical signal path.
export function adaptiveSignal(stock,market){
 if(stock.length!==12||market.length!==12)return null;
 if(stock.some((b,i)=>b.volume<=0||b.time!==market[i].time||i&&b.time-stock[i-1].time!==FIVE)||market.some(b=>b.volume<=0))return null;
 const last=stock.at(-1),prev=stock.at(-2),prior=stock.slice(0,-1),end=session(last.time);
 if(stock.some(b=>session(b.time).date!==end.date)||market.some(b=>session(b.time).date!==end.date)||end.minute<600||end.minute>=end.closeMinute-65)return null;
 const atr=mean(stock.slice(1).map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-stock[i].close),Math.abs(b.low-stock[i].close))));
 const atrPct=pct(last.close+atr,last.close),volume=last.volume/mean(prior.map(b=>b.volume));
 const market15=pct(market.at(-1).close,market[8].close),stock15=pct(last.close,stock[8].close),excess=stock15-market15;
 const trend=pct(last.close,stock[0].close),avg=mean(prior.map(b=>b.close));
 const green=last.close>last.open&&last.close>prev.high;
 if(atrPct<.08||atrPct>.7||volume<.85||!green||pct(last.close,last.open)>.65)return null;
 const momentum=trend>=.35&&stock15>=.12&&excess>=.10&&last.close>avg&&prev.close<stock[9].close&&market15>=-.18;
 const low=Math.min(...prior.map(b=>b.low));
 const reversal=trend<=-.15&&stock15>=.05&&excess>=.10&&stock[9].low<=low+atr*.25&&last.close>stock[9].close&&last.close<avg+atr&&market15>=-.12;
 // Independent continuation hypothesis: require an actual multi-bar
 // breakout, relative strength, positive market context and participation.
 // Do not relax quote, candle, cost or risk gates to manufacture entries.
 const continuation=trend>=.35&&stock15>=.15&&excess>=.12&&market15>=0&&volume>=1.15&&
  last.close>Math.max(...stock.slice(-5,-1).map(b=>b.high))&&
  prev.close>stock[9].close&&stock[9].close>stock[8].close&&last.close>avg&&
  last.close-avg<=3*atr;
 if(!momentum&&!reversal&&!continuation)return null;
 const riskPct=clamp(atrPct*2.5,.30,.65),targetPct=clamp(riskPct*1.5,.45,.98);
 return {strategy:momentum?'V4 trend pullback':reversal?'V4 mean reversion':'V5 relative-strength continuation',score:Math.min(100,Math.round(70+excess*15+Math.min(volume,3)*3)),riskPct,targetPct,atr,volume,stock15,market15,excess,last};
}
export function analyzeAdaptive(row,benchmark,now,allowed){
 const fail=reason=>({symbol:row.symbol,qualified:false,score:0,reason});
 if(row.quoteKind!=='ALPACA_IEX'||benchmark?.quoteKind!=='ALPACA_IEX'||!fresh(row,now,allowed)||!fresh(benchmark,now,['VOO','SPY'])||!session(now).open||session(row.time).date!==session(now).date||session(benchmark.time).date!==session(now).date)return fail('V5: verified IEX quotes required');
 const date=session(now).date;
 const recent=r=>validateBars(r.bars,now).filter(b=>session(b.time).date===date).slice(-12);
 const stock=recent(row),market=recent(benchmark),last=stock.at(-1);
 if(!last||now-last.time-FIVE>390000||Math.abs(pct(row.price,last.close))>.23||row.ask>last.close*1.0028||(row.ask-row.bid)/((row.ask+row.bid)/2)>.0015)return fail('V5: stale candles, spread or quote drift');
 if(stock.length!==12||market.length!==12)return fail('V5: insufficient completed candles');
 if(stock.some((b,i)=>b.time!==market[i].time||i&&b.time-stock[i-1].time!==FIVE))return fail('V5: stock and benchmark candles not contiguous/aligned');
 const s=adaptiveSignal(stock,market);
 if(!s)return fail('V5: no confirmed pullback, reversal or continuation');
 return {symbol:row.symbol,qualified:true,score:s.score,reason:s.strategy,strategy:s.strategy,metrics:{last:s.last,atr:s.atr},entryEvidence:{policy:ADAPTIVE_POLICY,riskPct:s.riskPct,targetPct:s.targetPct,stockReturn15mPct:s.stock15,benchmarkReturn15mPct:s.market15,excess15mPct:s.excess,relativeVolume:s.volume}};
}
// Historical diagnostic: one independent $125 trade per symbol at a time,
// next complete bar open, fixed 10 bps per side + $0.01/side. Stop first
// on ambiguous bars; gaps at open get the less favorable stop fill.
export function replayAdaptive(stockRaw,marketRaw,now){
 const stocks=validateBars(stockRaw,now).filter(b=>session(b.time).date<session(now).date);
 const market=new Map(validateBars(marketRaw,now).map(b=>[b.time,b]));
 let trades=[];
 for(let i=11;i<stocks.length-1;i++){
  const window=stocks.slice(i-11,i+1),m=window.map(b=>market.get(b.time));
  if(m.some(b=>!b))continue;
  const sig=adaptiveSignal(window,m),next=stocks[i+1];
  if(!sig||next.time!==stocks[i].time+FIVE)continue;
  const entry=next.open*1.001,qty=Math.floor((125-.01)/entry*1e6)/1e6;
  if(qty<=0)continue;
  const cost=qty*entry+.01,stop=entry*(1-sig.riskPct/100),target=(cost*(1+sig.targetPct/100)+.01)/qty/.999;
  let exit=null,endIndex=i+1;
  for(let j=i+1;j<stocks.length&&j<=i+15;j++){
   const b=stocks[j];
   if(session(b.time).date!==session(next.time).date||(j>i+1&&b.time!==stocks[j-1].time+FIVE))break;
   endIndex=j;
   if(b.low<=stop){exit=Math.min(b.open,stop);break}
   if(b.high>=target){exit=target;break}
   if(j===i+15||session(b.time).minute>=session(b.time).closeMinute-5){exit=b.close;break}
  }
  if(exit===null){i=endIndex;continue}
  trades.push({strategy:sig.strategy,net:r2(qty*exit*.999-.01-cost),date:session(next.time).date});i=endIndex;
 }
 return trades;
}
export function replayReport(charts,now){
 const bm=charts.SPY?.quoteKind==='ALPACA_IEX'?charts.SPY:charts.VOO?.quoteKind==='ALPACA_IEX'?charts.VOO:null;
 if(!bm)return {status:'WAITING',symbols:0,trades:0,net:0,strategies:[]};
 const keys=Object.keys(charts).filter(k=>k!==bm.symbol&&charts[k].quoteKind==='ALPACA_IEX').sort().slice(0,60);
 const trades=keys.flatMap(k=>replayAdaptive(charts[k].bars,bm.bars,now));
 const strategies=['V4 trend pullback','V4 mean reversion','V5 relative-strength continuation'].map(strategy=>{
  const x=trades.filter(t=>t.strategy===strategy),win=x.filter(t=>t.net>0),loss=x.filter(t=>t.net<0),grossLoss=-loss.reduce((a,t)=>a+t.net,0);
  return {strategy,trades:x.length,wins:win.length,net:r2(x.reduce((a,t)=>a+t.net,0)),profitFactor:grossLoss? r2(win.reduce((a,t)=>a+t.net,0)/grossLoss):null};
 });
 return {status:trades.length?'MODELED_SAMPLE':'INSUFFICIENT_SAMPLE',at:new Date(now).toISOString(),symbols:keys.length,trades:trades.length,net:r2(trades.reduce((a,t)=>a+t.net,0)),strategies};
}
