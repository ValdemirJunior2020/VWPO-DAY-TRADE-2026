import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {session} from './calendar.mjs';
import {SYMBOLS,validateBars} from './market-data.mjs';

// A deliberately curated large-company + liquid index ETF research priority,
// not a claim that every member is currently a top market-cap constituent.
export const PRIORITY=Object.freeze([...new Set([...SYMBOLS,
 'AVGO','ORCL','BRK.B','JPM','V','MA','WMT','COST','XOM','CVX','UNH','JNJ','LLY','ABBV','MRK','PG','KO','PEP',
 'HD','MCD','CRM','ADBE','NFLX','PLTR','IBM','NOW','INTC','QCOM','TXN','AMAT','MU','LRCX','KLAC',
 'DIS','BAC','GS','MS','WFC','CAT','GE','RTX','HON','UBER','TMO','ABT','LIN','NEE','ISRG','AMGN','CSCO','ACN',
 'SPGI','MSCI','SCHW','PFE','DHR','PM','T','VZ','DIA','IWM'])]);
const PRIORITY_SET=new Set(PRIORITY);
const ALLOWED_EXCHANGES=new Set(['AMEX','ARCA','BATS','NYSE','NASDAQ','NYSEARCA','TXSE']);
export const validSymbol=s=>typeof s==='string'&&/^[A-Z][A-Z0-9.-]{0,11}$/.test(s)&&!s.includes('..');
export function assetDirectory(raw){
 if(!Array.isArray(raw))throw Error('Invalid asset directory');
 const assets=new Map();
 for(const a of raw){
   if(a.class!=='us_equity'||a.status!=='active'||a.tradable!==true||!ALLOWED_EXCHANGES.has(a.exchange)||!validSymbol(a.symbol))continue;
   assets.set(a.symbol,{symbol:a.symbol,name:String(a.name||a.symbol).slice(0,120),exchange:a.exchange,priority:PRIORITY_SET.has(a.symbol),fractionable:a.fractionable===true});
 }
 return [...assets.values()].sort((a,b)=>Number(b.priority)-Number(a.priority)||a.symbol.localeCompare(b.symbol));
}
export function snapshotEvidence(asset,snap,now){
 const q=snap?.latestQuote,d=snap?.dailyBar,p=snap?.prevDailyBar,t=snap?.latestTrade;
 const quoteAt=Date.parse(q?.t),tradeAt=Date.parse(t?.t),dayAt=Date.parse(d?.t),priorAt=Date.parse(p?.t);
 const current=session(now),asOf=Number.isFinite(quoteAt)&&quoteAt<=now?quoteAt:Number.isFinite(tradeAt)&&tradeAt<=now?tradeAt:null;
 const validQuote=Number.isFinite(quoteAt)&&quoteAt<=now&&Number.isFinite(q?.bp)&&Number.isFinite(q?.ap)&&q.bp>0&&q.ap>q.bp;
 const fresh=validQuote&&current.open&&now-quoteAt<=90000&&session(quoteAt).open&&session(quoteAt).date===current.date;
 const price=validQuote?(q.bp+q.ap)/2:Number.isFinite(tradeAt)&&tradeAt<=now&&Number.isFinite(t?.p)&&t.p>0?t.p:null;
 const prevValid=Number.isFinite(priorAt)&&priorAt<=now&&Number.isFinite(p?.c)&&p.c>0;
 const dailyValid=Number.isFinite(dayAt)&&dayAt<=now&&Number.isFinite(d?.v)&&d.v>=0&&Number.isFinite(d?.c)&&d.c>0;
 const previousTurnover=prevValid&&Number.isFinite(p?.v)&&p.v>=0?p.c*p.v:null;
 const spread=validQuote?(q.ap-q.bp)/price:null;
 return {...asset,scanAt:now,quoteAt:asOf,price,status:price===null?'NO_DATA':fresh?'FRESH':'DATED',feed:'IEX',spread,previousDollarVolume:previousTurnover,currentDollarVolume:dailyValid?d.c*d.v:null,changePct:price!==null&&prevValid?100*(price/p.c-1):null,eligibleForDeep:price!==null&&price>=5&&(previousTurnover??0)>100000};
}
export function rankObservations(rows){
 return rows.slice().sort((a,b)=>Number(b.priority)-Number(a.priority)||Number(b.status==='FRESH')-Number(a.status==='FRESH')||(b.previousDollarVolume??0)-(a.previousDollarVolume??0)||a.symbol.localeCompare(b.symbol));
}
export function nextDetailSymbols(assets,observations,attempts,now){
 const eligible=assets.filter(a=>a.priority||observations[a.symbol]?.eligibleForDeep);
 const order=(a,b)=>(attempts[a.symbol]?.at||0)-(attempts[b.symbol]?.at||0)||(observations[b.symbol]?.previousDollarVolume??0)-(observations[a.symbol]?.previousDollarVolume??0)||a.symbol.localeCompare(b.symbol);
 const priority=eligible.filter(a=>a.priority).sort(order),others=eligible.filter(a=>!a.priority).sort(order);
 return [...priority.slice(0,3),...others.slice(0,1)].filter(a=>now-(attempts[a.symbol]?.at||0)>=300000).map(a=>a.symbol);
}
const initState=()=>({version:1,assets:[],directoryAt:0,observations:{},attempts:{},cursor:0,cycle:0,cycleAt:0,priorityAt:0,lastTick:0,retryAt:0,status:'WAITING',reason:'Awaiting credential-free IEX scan'});
export function createMarketUniverse(root,{clock=Date.now,env=process.env,fetcher=fetch}={}){
 const file=join(root,'data','universe-research.json');let s=initState(),charts={},ready=false,busy=false,closed=false;
 const persist=async()=>{const tmp=file+'.tmp';await writeFile(tmp,JSON.stringify(s),{mode:0o600});await rename(tmp,file)};
 async function init(){
  await mkdir(join(root,'data'),{recursive:true});
  try{const saved=JSON.parse(await readFile(file,'utf8'));if(saved.version===1&&Array.isArray(saved.assets)&&saved.observations&&saved.attempts)s={...initState(),...saved}}catch{}
  ready=true;
 }
 async function get(url){
  let r;
  try{r=await fetcher(url,{method:'GET',redirect:'error',cache:'no-store',headers:{'APCA-API-KEY-ID':env.VWPO_ALPACA_KEY,'APCA-API-SECRET-KEY':env.VWPO_ALPACA_SECRET},signal:AbortSignal.timeout(10000)})}catch{throw Error('IEX connection unavailable')}
  if(!r.ok){const err=Error('Alpaca HTTP '+r.status);err.code=r.status;throw err}
  return r.json();
 }
 async function snapshotBatch(assets,now){
   if(!assets.length)return;
   const q=new URLSearchParams({symbols:assets.map(a=>a.symbol).join(','),feed:'iex'});
   const raw=await get('https://data.alpaca.markets/v2/stocks/snapshots?'+q);
   if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid IEX snapshot response');
   for(const asset of assets)s.observations[asset.symbol]=snapshotEvidence(asset,raw[asset.symbol],now);
 }
 async function details(now){
   const symbols=nextDetailSymbols(s.assets,s.observations,s.attempts,now);
   if(!symbols.length)return;
   // At most four symbols and eight calendar days: under 10,000 regular 5-min bars.
   const q=new URLSearchParams({symbols:symbols.join(','),feed:'iex',timeframe:'5Min',start:new Date(now-8*86400000).toISOString(),end:new Date(now).toISOString(),limit:'10000',adjustment:'raw',sort:'asc'});
   const raw=await get('https://data.alpaca.markets/v2/stocks/bars?'+q);
   if(!raw?.bars||typeof raw.bars!=='object'||raw.next_page_token)throw Error('Incomplete detailed IEX bars');
   for(const symbol of symbols){
     const bars=validateBars((raw.bars[symbol]||[]).map(b=>({time:Date.parse(b.t),open:b.o,high:b.h,low:b.l,close:b.c,volume:b.v})),now);
     s.attempts[symbol]={at:now,status:bars.length>=30?'READY':'INSUFFICIENT_BARS',bars:bars.length,lastBar:bars.at(-1)?.time??null};
     if(bars.length>=30)charts[symbol]={symbol,bars,quoteKind:'ALPACA_IEX',cacheAt:now};else delete charts[symbol];
   }
   // Keep the latest 160 detail charts; persistent coverage is separate from cached bars.
   charts=Object.fromEntries(Object.entries(charts).sort((a,b)=>b[1].cacheAt-a[1].cacheAt).slice(0,160));
 }
 async function tick(){
   if(!ready||closed||busy)return;const now=clock();
   if(now<s.retryAt||now-s.lastTick<60000)return;
   if(env.VWPO_DATA_SOURCE!=='alpaca'||!env.VWPO_ALPACA_KEY||!env.VWPO_ALPACA_SECRET){s.status='NOT_CONFIGURED';s.reason='Requires existing Alpaca paper market-data credentials';return}
   busy=true;s.lastTick=now;
   try{
     if(!s.assets.length||now-s.directoryAt>=86400000){
       const raw=await get('https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity');
       const assets=assetDirectory(raw);if(!assets.length)throw Error('No eligible active US exchange-listed assets');
       s.assets=assets;s.directoryAt=now;s.cursor=0;
       const eligible=new Set(assets.map(a=>a.symbol));s.observations=Object.fromEntries(Object.entries(s.observations).filter(([k])=>eligible.has(k)));s.attempts=Object.fromEntries(Object.entries(s.attempts).filter(([k])=>eligible.has(k)));charts=Object.fromEntries(Object.entries(charts).filter(([k])=>eligible.has(k)));
     }
     const priority=s.assets.filter(a=>a.priority);
     const broad=s.assets.filter(a=>!a.priority);
     const open=session(now).open;
     if(now-s.priorityAt>=(open?300000:3600000)||!s.priorityAt){await snapshotBatch(priority,now);s.priorityAt=now}
     // The whole non-priority directory is rotated, 200 symbols per minute.
     // Outside regular hours, restart a completed rotation at most once per six hours.
     if(open||s.cursor>0||!s.cycleAt||now-s.cycleAt>=21600000){
       for(let i=0;i<2&&broad.length;i++){
         const batch=broad.slice(s.cursor,s.cursor+100);await snapshotBatch(batch,now);s.cursor+=batch.length;
         if(s.cursor>=broad.length){s.cursor=0;s.cycle++;s.cycleAt=now;break}
       }
     }
     await details(now);
     s.status=open?'SCANNING':'DATED_RESEARCH';s.reason=open?'IEX rolling scan; not consolidated market coverage':'Outside regular hours; cached snapshots and completed bars only';
   }catch(e){s.status=e.code===429?'RATE_LIMITED':'UNAVAILABLE';s.reason=String(e.message).slice(0,120);s.retryAt=now+(e.code===429?300000:60000)}
   finally{busy=false;await persist().catch(()=>{})}
 }
 function report(full=false){
   const now=clock(),rows=rankObservations(Object.values(s.observations)),scanned=rows.filter(r=>session(r.scanAt).date===session(now).date);
   const counts={universe:s.assets.length,priority:s.assets.filter(a=>a.priority).length,scannedEver:rows.length,scannedToday:scanned.length,fresh:rows.filter(r=>r.status==='FRESH'&&session(now).open&&now-r.quoteAt<=90000).length,dated:rows.filter(r=>r.price!==null&&(!session(now).open||r.status!=='FRESH'||now-r.quoteAt>90000)).length,noData:rows.filter(r=>r.status==='NO_DATA').length,detailed:Object.keys(s.attempts).length,detailReady:Object.values(s.attempts).filter(r=>r.status==='READY').length};
   const markDated=r=>({...r,status:r.status==='FRESH'&&(!session(now).open||now-r.quoteAt>90000)?'DATED':r.status});
   return {status:s.status,reason:s.reason,feed:'IEX (free; not consolidated)',directoryAt:s.directoryAt||null,cycle:s.cycle,cycleAt:s.cycleAt||null,cursor:s.cursor,counts,prioritySymbols:s.assets.filter(a=>a.priority).map(a=>a.symbol),top:rows.filter(r=>r.priority).slice(0,80).map(markDated),topBroad:rows.filter(r=>!r.priority).slice(0,40).map(markDated),...(full?{observations:rows,detailCoverage:s.attempts,assets:s.assets}:{}),mode:'RESEARCH ONLY · NO ORDER ACCESS'};
 }
 // Independent simulated experiment: directory-backed, fractionable priority
 // assets plus a small liquidity-screened broad pool. No order routes.
 function paperUniverse(){
   const now=clock();
   if(!s.directoryAt||now-s.directoryAt>=86400000||!session(now).open)return {priority:[],broad:[]};
   const eligible=s.assets.filter(a=>a.fractionable);
   const priority=eligible.filter(a=>a.priority).map(a=>a.symbol);
   const broad=rankObservations(eligible.filter(a=>!a.priority).map(a=>s.observations[a.symbol]).filter(r=>r&&r.price>=5&&r.previousDollarVolume>=1000000&&session(r.scanAt).date===session(now).date)).slice(0,40).map(a=>a.symbol);
   return {priority,broad};
 }
 function context(state){
   const observed=rankObservations(Object.values(s.observations)).filter(r=>r.priority||r.eligibleForDeep);
   const directory=s.assets.filter(a=>a.priority).map(a=>a.symbol);
   const symbols=[...new Set([...PRIORITY.filter(x=>!s.assets.length||directory.includes(x)),...observed.map(r=>r.symbol),...SYMBOLS])];
   // Preserve original engine charts and never mutate or submit broader symbols to it.
   const combined={...state.charts,...charts};
   for(const [symbol,c] of Object.entries(state.charts||{}))if(!charts[symbol]||c.bars?.at(-1)?.time>charts[symbol].bars?.at(-1)?.time)combined[symbol]=c;
   return {...state,charts:combined,researchUniverse:{symbols,priority:[...new Set([...SYMBOLS,...PRIORITY.filter(x=>directory.includes(x))])]}};
 }
 return {init,tick,report,context,paperUniverse,stop:()=>{closed=true}};
}

