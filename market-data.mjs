import {session} from './calendar.mjs';
export const SYMBOLS=Object.freeze(['NVDA','AAPL','MSFT','GOOGL','META','AMZN','AMD','TSLA','VOO','SPY','QQQ']);
export const FIVE=300000, MAX_AGE=90000;
const finite=Number.isFinite;
export function validateBars(raw,now){
  if(!Array.isArray(raw))return [];
  const map=new Map();
  for(const b of raw){
    if(!b||![b.time,b.open,b.high,b.low,b.close,b.volume].every(finite)||b.time+FIVE>now||b.low<=0||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||b.high<b.low||b.volume<0||b.time%FIVE!==0||!session(b.time).open)continue;
    map.set(b.time,{time:b.time,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume});
  }
  return [...map.values()].sort((a,b)=>a.time-b.time).slice(-400);
}
export function fresh(row,now,allowed=SYMBOLS){
  return !!row&&allowed.includes(row.symbol)&&finite(row.time)&&row.time<=now&&now-row.time<=MAX_AGE&&[row.price,row.bid,row.ask].every(p=>finite(p)&&p>=5)&&row.ask>row.bid&&row.ask>=row.price*.95&&row.bid<=row.price*1.05&&((row.ask-row.bid)/((row.ask+row.bid)/2))<=.003;
}
// Wide spreads block entries, not protective exits. Use only actual,
 // valid, recent, same-session Alpaca bid/ask; never synthesize a better bid.
export function usableForExit(row,now,allowed=SYMBOLS){
 return !!row&&allowed.includes(row.symbol)&&['ALPACA_IEX','ALPACA_SIP'].includes(row.quoteKind)&&finite(row.time)&&row.time<=now&&now-row.time<=MAX_AGE&&finite(row.bid)&&row.bid>0&&finite(row.ask)&&row.ask>=row.bid&&session(now).open&&session(row.time).open&&session(row.time).date===session(now).date;
}
async function json(url,{headers={},fetcher=fetch}={}){
  const r=await fetcher(url,{method:'GET',headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw new Error('HTTP '+r.status);
  return r.json();
}
export async function lionSnapshot(now=Date.now(),fetcher=fetch){
  const m=await json('http://127.0.0.1:8790/api/monitor',{fetcher});
  if(!m.providerConfigured||m.status!=='RESEARCH')return {source:'Lion monitor',kind:'READ_ONLY',status:'WAITING',reason:String(m.status||'No validated snapshots'),rows:[]};
  const rows=[];
  for(const a of (m.rows||[])){
    const symbol=a.ticker,time=Date.parse(a.time),price=a.metrics?.price,spread=a.metrics?.spread;
    if(!SYMBOLS.includes(symbol)||a.status==='INSUFFICIENT DATA'||![time,price,spread].every(finite)||spread<=0||spread>.003)continue;
    // Lion exposes last price and relative quote spread, not actual bid/ask.
    // Model symmetric spread for synthetic research fills; never call it a broker quote.
    const r={symbol,time,price,spread,bid:price*(1-spread/2),ask:price*(1+spread/2),quoteKind:'MODELED_FROM_LION_SPREAD',bars:validateBars(a.bars,now)};
    if(fresh(r,now))rows.push(r);
  }
  return {source:'Lion monitor',kind:'MODELED_SPREAD',status:rows.length?'CONNECTED':'WAITING',reason:rows.length?'Read-only validated monitor; bid/ask modeled, not broker fills':'No fresh eligible quotes',rows};
}
const PAPER='https://paper-api.alpaca.markets',DATA='https://data.alpaca.markets';
export async function alpacaSnapshot(now=Date.now(),env=process.env,fetcher=fetch,requested=SYMBOLS){
  const allowed=[...new Set(requested)].filter(s=>typeof s==='string'&&/^[A-Z][A-Z0-9.-]{0,11}$/.test(s)&&!s.includes('..'));
  if(!allowed.length||allowed.length>40)throw Error('Invalid bounded quote batch');
  const key=env.VWPO_ALPACA_KEY,secret=env.VWPO_ALPACA_SECRET;
  if(!key||!secret)return {source:'Alpaca paper',kind:'READ_ONLY',status:'NOT_CONFIGURED',reason:'Configure separate Alpaca paper keys',rows:[]};
  const feed=env.VWPO_ALPACA_FEED==='sip'?'sip':'iex';
  const headers={'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret};
  // Fixed HTTPS origins, GET only. No orders, no brokerage mutations.
  const req=u=>json(u,{headers,fetcher});
  const [account,clock]=await Promise.all([req(PAPER+'/v2/account'),req(PAPER+'/v2/clock')]);
  if(account.status!=='ACTIVE'||account.trading_blocked||!account.id)return {source:'Alpaca paper',kind:'READ_ONLY',status:'BLOCKED',reason:'Paper account unavailable',rows:[]};
  if(!clock.is_open||!session(now).open)return {source:'Alpaca paper · '+feed,kind:'READ_ONLY',status:'CLOSED',reason:'Paper account verified; market closed',rows:[]};
  const symbols=allowed.join(','),start=new Date(now-4*86400000).toISOString();
  const q=new URLSearchParams({symbols,feed});
  const b=new URLSearchParams({symbols,feed,timeframe:'5Min',start,end:new Date(now).toISOString(),adjustment:'raw',limit:'10000',sort:'asc'});
  const [quotes,history]=await Promise.all([req(DATA+'/v2/stocks/quotes/latest?'+q),req(DATA+'/v2/stocks/bars?'+b).then(value=>({value})).catch(()=>({error:true}))]);
  let all={},token=null,pages=0,historyStatus='COMPLETE';
  if(history.error||!history.value?.bars||typeof history.value.bars!=='object')historyStatus='BARS_UNAVAILABLE';
  else{
    all={...history.value.bars};token=history.value.next_page_token;pages=1;
    try{while(token&&pages<5){b.set('page_token',token);const page=await req(DATA+'/v2/stocks/bars?'+b);if(!page.bars||typeof page.bars!=='object')throw Error('Missing bar page');for(const [k,v] of Object.entries(page.bars))all[k]=[...(all[k]||[]),...v];token=page.next_page_token;pages++}
    if(token)historyStatus='PAGINATION_INCOMPLETE'}catch{historyStatus='BARS_UNAVAILABLE'}
  }
  const rows=[],exitRows=[];
  for(const symbol of allowed){
    const z=quotes.quotes?.[symbol];if(!z)continue;
    const bid=Number(z.bp),ask=Number(z.ap),price=(bid+ask)/2;
    const row={symbol,time:Date.parse(z.t),bid,ask,price,spread:(ask-bid)/price,quoteKind:'ALPACA_'+feed.toUpperCase(),bars:historyStatus==='COMPLETE'?validateBars((all[symbol]||[]).map(x=>({time:Date.parse(x.t),open:x.o,high:x.h,low:x.l,close:x.c,volume:x.v})),now):[]};
    if(historyStatus==='COMPLETE'&&fresh(row,now,allowed))rows.push(row);
    else if(usableForExit(row,now,allowed))exitRows.push({...row,bars:[],exitOnlyReason:historyStatus==='COMPLETE'?'ENTRY_SPREAD_OR_PRICE_GATE':historyStatus});
  }
  const reason=historyStatus!=='COMPLETE'?historyStatus+' · entries blocked for batch; valid quote exits retained':rows.length?'Paper account verified; actual '+feed.toUpperCase()+' quotes; local simulated fills':'No fresh eligible entry quotes';
  return {source:'Alpaca paper · '+feed,kind:'ACTUAL_QUOTES_SIMULATED_FILLS',status:rows.length?'CONNECTED':'WAITING',reason,historyStatus,pages,rows,exitRows};
}
export async function snapshot(now=Date.now(),env=process.env,fetcher=fetch){
  try{return env.VWPO_DATA_SOURCE==='alpaca'?await alpacaSnapshot(now,env,fetcher):await lionSnapshot(now,fetcher)}
  catch(e){return {source:env.VWPO_DATA_SOURCE==='alpaca'?'Alpaca paper':'Lion monitor',kind:'READ_ONLY',status:'UNAVAILABLE',reason:/^HTTP \d+$/.test(e.message)?e.message:'Data service unavailable; retry scheduled',rows:[]}}
}


