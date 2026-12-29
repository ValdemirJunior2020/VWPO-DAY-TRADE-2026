import {session} from './calendar.mjs';
import {FIVE,validateBars,fresh} from './market-data.mjs';
export const STRATEGIES=['Price discovery','VWAP bounce','Return to value','Value-area rejection','Opening range breakout','Momentum pullback','Mean reversion'];
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
export function ema(xs,n){if(xs.length<n)return null;let v=avg(xs.slice(0,n));for(const x of xs.slice(n))v+=(x-v)*2/(n+1);return v}
export function indicators(row,now){
 const bars=validateBars(row.bars,now),today=bars.filter(b=>session(b.time).date===session(now).date);
 if(today.length<3||session(today[0].time).minute!==570||today.some((x,i)=>i&&x.time-today[i-1].time!==FIVE)||now-today.at(-1).time-FIVE>390000||bars.length<26)return null;
 const all=bars.map(b=>b.close),last=today.at(-1),prev=today.at(-2),vol=today.reduce((a,b)=>a+b.volume,0);
 if(!vol)return null;
 const tp=b=>(b.high+b.low+b.close)/3,vwap=today.reduce((a,b)=>a+tp(b)*b.volume,0)/vol;
 const sigma=Math.sqrt(today.reduce((a,b)=>a+(tp(b)-vwap)**2*b.volume,0)/vol);
 const e9=ema(all,9),e21=ema(all,21),e12=ema(all,12),e26=ema(all,26);
 const changes=all.slice(-15).slice(1).map((x,i)=>x-all.slice(-15)[i]);
 const gain=avg(changes.map(x=>Math.max(x,0))),loss=avg(changes.map(x=>Math.max(-x,0))),rsi=loss===0?(gain===0?50:100):100-100/(1+gain/loss);
 const atr=avg(bars.slice(-14).map((b,i)=>{const p=bars[bars.length-15+i].close;return Math.max(b.high-b.low,Math.abs(b.high-p),Math.abs(b.low-p))}));
 const prior=bars.slice(-21,-1),priorVolume=avg(prior.map(b=>b.volume)),relVolume=priorVolume>0?last.volume/priorVolume:0;
 const or=today.slice(0,6),ib=today.slice(0,12),resistance=Math.max(...prior.map(x=>x.high)),support=Math.min(...prior.map(x=>x.low));
 return {vwap,sigma,e9,e21,macd:e12-e26,rsi,atr,relVolume,support,resistance,openingHigh:or.length===6?Math.max(...or.map(x=>x.high)):null,openingLow:or.length===6?Math.min(...or.map(x=>x.low)):null,initialHigh:ib.length===12?Math.max(...ib.map(x=>x.high)):null,initialLow:ib.length===12?Math.min(...ib.map(x=>x.low)):null,last,prev,bars:today.length,spread:row.spread};
}
export function analyze(row,now,marketTrend=null,allowed){
 const m=indicators(row,now),notReady=!m||!fresh(row,now,allowed);
 if(notReady)return {symbol:row.symbol,qualified:false,score:0,reason:'Waiting for fresh quote and continuous opening-to-current completed bars',metrics:m,strategies:[]};
 const {last:l,prev:p,vwap:v,sigma:s,e9,e21,atr,relVolume,openingHigh,resistance,rsi}=m,up=e9>e21,green=l.close>l.open,above=l.close>v;
 const candidates=[
 ['Price discovery',up&&above&&l.close>resistance&&relVolume>=1.45,84,'Break of recent resistance with elevated relative bar volume'],
 ['VWAP bounce',up&&p.close>=v-atr*.35&&l.low<=v+atr*.25&&above&&green,78,'VWAP retest with upward recovery'],
 ['Return to value',p.close<v&&above&&green&&relVolume>=1,68,'Recovery from below session VWAP'],
 ['Value-area rejection',false,0,'Unavailable: requires trade-level volume profile; OHLCV is not enough'],
 ['Opening range breakout',m.bars>6&&openingHigh!==null&&p.close<=openingHigh&&l.close>openingHigh&&above&&relVolume>=1.2,82,'Completed close above opening range'],
 ['Momentum pullback',up&&above&&p.close<e9&&l.close>e9&&green,74,'Trend resumption above short EMA'],
 ['Mean reversion',s>0&&p.close<v-s&&l.close>p.close&&green&&rsi<55,63,'Recovery from lower VWAP deviation band']
 ].map(([name,qualifies,score,reason])=>({name,qualified:Boolean(qualifies),score:qualifies?score:0,reason}));
 const top=candidates.filter(x=>x.qualified).sort((a,b)=>b.score-a.score)[0];
 const blocks=[];if(rsi>76)blocks.push('RSI overextended');if(!(atr>0))blocks.push('ATR unavailable');if(m.relVolume<.45)blocks.push('Low relative bar volume');if(marketTrend==='DOWN')blocks.push('Benchmark trend down');if(marketTrend===null)blocks.push('Benchmark context unavailable');if(row.price<l.close*.99||row.price>l.close*1.01)blocks.push('Quote diverges from completed candle');
 const score=top?Math.min(100,top.score+Math.min(8,Math.round(relVolume*2))):0;
 return {symbol:row.symbol,qualified:Boolean(top)&&!blocks.length,score,reason:blocks.length?blocks.join(' · '):top?.reason||'No setup confirmed',strategy:top?.name||null,strategies:candidates,metrics:m};
}



export const BROAD_ENTRY_POLICY='broad-active-v3';
const LEGACY_BROAD_POLICY='broad-relative-strength-v2';
// Weak-market exception for virtual broad accounts only. No missing/stale
// benchmark bypass, no AI opinion, no change to the original analyze() gate.
function analyzeBroadV2(row,now,benchmark,allowed){
 const bm=benchmark&&benchmark.quoteKind==='ALPACA_IEX'&&fresh(benchmark,now,allowed)&&session(benchmark.time).open&&session(benchmark.time).date===session(now).date?indicators(benchmark,now):null;
 const trend=bm?(bm.e9>=bm.e21?'UP':'DOWN'):null;
 const strict=analyze(row,now,trend,allowed);
 const evidence={policy:LEGACY_BROAD_POLICY,benchmark:benchmark?.symbol??null,trend,exception:false};
 if(trend!=='DOWN')return {...strict,entryEvidence:evidence};
 const candidate=analyze(row,now,'UP',allowed);
 const m=candidate.metrics;
 if(!candidate.qualified||!m)return {...strict,entryEvidence:{...evidence,reason:'Normal technical gates or setup not qualified'}};
 const cutoff=m.last.time,start=cutoff-3*FIVE;
 const alignedReturn=bars=>{
  const current=validateBars(bars,now).filter(b=>session(b.time).date===session(now).date);
  const a=current.find(b=>b.time===start),b=current.find(b=>b.time===cutoff);
  return a&&b&&current.filter(x=>x.time>=start&&x.time<=cutoff).length===4?100*(b.close/a.close-1):null;
 };
 const stockReturn=alignedReturn(row.bars),marketReturn=alignedReturn(benchmark.bars);
 const excess=stockReturn!==null&&marketReturn!==null?stockReturn-marketReturn:null;
 const strong=candidate.score>=80&&m.relVolume>=1.2&&m.e9>m.e21&&m.last.close>m.vwap&&bm.last.time===cutoff&&stockReturn!==null&&stockReturn>0&&excess!==null&&excess>=.25;
 const details={...evidence,stockReturn15mPct:stockReturn,benchmarkReturn15mPct:marketReturn,excess15mPct:excess,exception:strong,reason:strong?'Strong stock exception: positive relative momentum and confirmed high-score setup':'Relative-strength exception not qualified'};
 return strong?{...candidate,reason:'Weak-market relative-strength exception · '+candidate.reason,entryEvidence:details}:{...strict,reason:strict.reason+' · '+details.reason,entryEvidence:details};
}


// Rolling 30-minute setup: use only seven consecutive completed regular-session
// candles, never fabricate an opening bar or substitute stale data.
export function rollingEvidence(row,now,allowed){
 if(row?.quoteKind!=='ALPACA_IEX'||!fresh(row,now,allowed)||!session(now).open||!session(row.time).open||session(row.time).date!==session(now).date)return null;
 const bars=validateBars(row.bars,now).filter(b=>session(b.time).date===session(now).date).slice(-7);
 if(bars.length!==7||bars.some((b,i)=>i&&b.time-bars[i-1].time!==FIVE)||now-bars.at(-1).time-FIVE>390000||bars.some(b=>b.volume<=0))return null;
 const last=bars.at(-1),prev=bars.at(-2),prior=bars.slice(0,-1);
 const atr=avg(bars.slice(1).map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-bars[i].close),Math.abs(b.low-bars[i].close))));
 const relVolume=last.volume/avg(prior.map(b=>b.volume));
 const change=(a,b)=>100*(a/b-1);
 return {bars,last,prev,atr,relVolume,return15:change(last.close,bars[3].close),return30:change(last.close,bars[0].close),return5:change(last.close,prev.close),mean:avg(prior.map(b=>b.close)),quoteDrift:change(row.price,last.close)};
}
export function analyzeBroad(row,now,benchmark,allowed){
 const strict=analyzeBroadV2(row,now,benchmark,allowed);
 if(strict.qualified)return strict;
 const m=rollingEvidence(row,now,allowed),bm=rollingEvidence(benchmark,now,allowed);
 const evidence={policy:BROAD_ENTRY_POLICY,benchmark:benchmark?.symbol??null,legacyReason:strict.reason};
 const fail=reason=>({...strict,reason:'Active V3: '+reason,entryEvidence:{...evidence,reason}});
 if(!m)return fail('Need fresh IEX quote and seven contiguous completed bars');
 if(!bm||bm.last.time!==m.last.time)return fail('Need aligned fresh IEX benchmark and seven completed bars');
 const excess=m.return15-bm.return15;
 const details={...evidence,stockReturn15mPct:m.return15,benchmarkReturn15mPct:bm.return15,excess15mPct:excess,relativeVolume:m.relVolume};
 const weak=reason=>({...strict,reason:'Active V3: '+reason,entryEvidence:{...details,reason}});
 if(Math.abs(m.quoteDrift)>.30||row.ask>m.last.close*1.0035)return weak('Quote has moved too far from confirmed candle');
 if(!(m.atr>0)||m.relVolume<.65)return weak('Low rolling volume or missing ATR');
 // Require actual upward price movement, even while the index is declining.
 // No forced buys: weak stocks and unconfirmed rebounds remain ineligible.
 const trend=m.return15>=.12&&m.return30>=.10&&m.last.close>m.mean&&m.last.close>m.prev.close&&excess>=.05;
 const recovery=m.return15>=.10&&m.return5>=.08&&m.last.close>m.mean&&m.last.close>Math.max(m.prev.close,m.bars[4].close)&&m.bars[4].close<m.bars[3].close&&excess>=.10;
 if(!trend&&!recovery)return weak('No positive rolling momentum or confirmed relative recovery');
 const strategy=trend?'Active relative momentum':'Active pullback recovery';
 return {...strict,qualified:true,score:Math.min(79,65+Math.round(Math.max(0,excess)*10)+Math.round(m.relVolume*2)),reason:strategy,strategy,metrics:{...strict.metrics,last:m.last,atr:m.atr,relVolume:m.relVolume},strategies:[...strict.strategies,{name:strategy,qualified:true,score:65,reason:strategy}],entryEvidence:{...details,reason:strategy,active:true}};
}
