import {spawn} from 'node:child_process';
import {readFile,writeFile,rename,mkdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {SYMBOLS,validateBars,FIVE} from './market-data.mjs';
import {session} from './calendar.mjs';
import {validSymbol} from './market-universe.mjs';

export const MODULES = Object.freeze([
 {key:'kronos',name:'Kronos',interval:5*60000,timeout:180000},
 {key:'openbb',name:'OpenBB',interval:15*60000,timeout:120000},
 {key:'tradingagents',name:'TradingAgents',interval:30*60000,timeout:900000},
 {key:'nautilus',name:'NautilusTrader',interval:10*60000,timeout:180000}
]);
export function isolatedEnv(env=process.env){
 // Do not pass any account/API tokens, arbitrary provider URLs or proxy credentials.
 const allow=['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMDATA','COMSPEC','ComSpec','PATHEXT','LANG'];
 return {...Object.fromEntries(allow.filter(k=>env[k]!=null).map(k=>[k,env[k]])),PYTHONUTF8:'1',PYTHONUNBUFFERED:'1',HF_HUB_DISABLE_TELEMETRY:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',LANGCHAIN_TRACING_V2:'false',LANGSMITH_TRACING:'false',OTEL_SDK_DISABLED:'true',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',NO_PROXY:'127.0.0.1,localhost',OLLAMA_HOST:'http://127.0.0.1:11434'};
}
// Three priority rounds then one broad-market round. Least-recently attempted first.
export function chooseResearchCandidate(candidates,priority,coverage={},round=0,rankOrder=priority){
 const preferred=new Set(priority),p=candidates.filter(c=>preferred.has(c.symbol)),b=candidates.filter(c=>!preferred.has(c.symbol));
 const pool=(round%4===3&&b.length)?b:(p.length?p:b);
 const index=new Map(rankOrder.map((symbol,i)=>[symbol,i]));
 return pool.slice().sort((x,y)=>(coverage[x.symbol]?.lastAttempt||0)-(coverage[y.symbol]?.lastAttempt||0)||(index.get(x.symbol)??1e9)-(index.get(y.symbol)??1e9)||x.symbol.localeCompare(y.symbol))[0];
}
export function inputFor(key,s,now,coverage={},round=0){
 const allowed=new Set([...(s.researchUniverse?.symbols??[]),...SYMBOLS].filter(validSymbol)),priority=[...new Set([...SYMBOLS,...(s.researchUniverse?.priority??[])])],rankOrder=[...new Set([...priority,...(s.researchUniverse?.symbols??[])])];
 if(key==='openbb'){
   const selected=chooseResearchCandidate([...allowed].map(symbol=>({symbol})),priority,coverage,round,rankOrder);
   return selected?{symbol:selected.symbol,asOf:now}:null;
 }
 const charts=Object.entries(s.charts||{}).filter(([symbol])=>allowed.has(symbol)).map(([symbol,c])=>({symbol,bars:validateBars(c.bars,now),quoteKind:c.quoteKind})).filter(c=>c.bars.length>=30&&now-c.bars.at(-1).time<=8*86400000&&/^ALPACA_(IEX|SIP)$/.test(c.quoteKind||''));
 const candidates=charts.flatMap(c=>{
   if(key==='tradingagents')return session(now).open?[]:[{symbol:c.symbol,asOf:now,date:session(c.bars.at(-1).time).date}];
   if(key==='nautilus')return session(now).open?[]:[{...c,asOf:now}];
   if(key==='kronos'){
     const end=c.bars.at(-1).time+FIVE;
     if(session(now).open){
       if(now-end>=FIVE)return [];
       const horizon=Array.from({length:6},(_,i)=>end+i*FIVE).filter(t=>session(t).open&&session(t).date===session(now).date);
       return horizon.length?[{...c,mode:'LIVE_FORECAST',bars:c.bars.slice(-128),horizon,asOf:now}]:[];
     }
     // Hold out the last six contiguous completed candles of one session.
     // No held-out OHLCV reaches the forecasting worker. The host scores after inference.
     const date=session(c.bars.at(-1).time).date;
     const same=c.bars.filter(b=>session(b.time).date===date);
     const target=same.slice(-6),train=c.bars.filter(b=>b.time<target[0]?.time).slice(-128);
     if(target.length!==6||train.length<30||train.at(-1).time+FIVE!==target[0].time||
       target.some((b,i)=>i>0&&b.time!==target[i-1].time+FIVE))return [];
     if(coverage[c.symbol]?.lastHoldoutEnd===end)return [];
     return [{symbol:c.symbol,quoteKind:c.quoteKind,mode:'HISTORICAL_HOLDOUT',bars:train,
       horizon:target.map(b=>b.time),asOf:target[0].time,holdoutActuals:target.map(b=>b.close),holdoutEnd:end}];
   }
   return [];
 });
 return chooseResearchCandidate(candidates,priority,coverage,round,rankOrder)??null;
}
// Score only an exact, finite forecast for the sealed six-candle window.
export function scoreHoldout(input,result){
 if(input.mode!=='HISTORICAL_HOLDOUT'||result.status!=='COMPLETE')return result;
 const lastClose=input.bars.at(-1).close;
 const forecasts=result.forecasts;
 if(!Array.isArray(forecasts)||forecasts.length!==input.horizon.length||
    forecasts.some((f,i)=>Date.parse(f.candleStart)!==input.horizon[i]||!Number.isFinite(f.close)||f.close<=0))
   return {status:'UNAVAILABLE',mode:input.mode,detail:'Kronos returned an invalid holdout forecast; not scored'};
 const scored=forecasts.map((f,i)=>({...f,actualClose:input.holdoutActuals[i],
   absoluteError:Math.abs(f.close-input.holdoutActuals[i]),
   baselineAbsoluteError:Math.abs(lastClose-input.holdoutActuals[i]),
   directionCorrect:Math.sign(f.close-lastClose)===Math.sign(input.holdoutActuals[i]-lastClose)}));
 const avg=k=>scored.reduce((n,f)=>n+Number(f[k]),0)/scored.length;
 return {...result,mode:input.mode,lastClose,feed:input.quoteKind,forecasts:scored,
   detail:'Kronos-small · historical six-candle holdout · not a live prediction or proof of profit',
   evaluation:{candles:scored.length,cutoff:new Date(input.asOf).toISOString(),mae:avg('absoluteError'),
     naiveLastCloseMae:avg('baselineAbsoluteError'),directionAccuracy:avg('directionCorrect')}};
}
const cleanError=e=>String(e?.message||'Unavailable').slice(0,160);
export function createFreeResearch(root,{clock=Date.now,runner}={}){
 const dir=join(root,'data'),file=join(dir,'free-research.json');
 let report={mode:'FREE PROVIDERS ONLY · SHADOW RESEARCH · NO ORDER ACCESS',modules:{},history:[],coverage:{}},busy=false,closed=false,child=null,ready=false;
 const run=runner??((m,input)=>new Promise((resolve,reject)=>{
   const python=join(root,'research','.venv-'+m.key,...(process.platform==='win32'?['Scripts','python.exe']:['bin','python']));
   let out='',settled=false;
   const p=spawn(python,[join(root,'research','worker.py'),m.key],{cwd:root,env:isolatedEnv(),windowsHide:true,stdio:['pipe','pipe','ignore']});child=p;
   const finish=(err,value)=>{if(settled)return;settled=true;clearTimeout(timer);child=null;err?reject(err):resolve(value)};
   const timer=setTimeout(()=>{p.kill();finish(new Error('Local worker timed out'))},m.timeout);
   p.on('error',()=>finish(new Error('Local Python environment unavailable; run SETUP-FREE-RESEARCH.ps1')));
   p.stdout.on('data',b=>{out+=b.toString();if(out.length>1000000){p.kill();finish(new Error('Worker output limit exceeded'))}});
   p.stdin.on('error',()=>{});
   p.on('close',code=>{
     if(code!==0)return finish(new Error('Local worker exited with code '+code));
     try{const line=out.split(/\r?\n/).filter(x=>x.startsWith('ALPACA_FREE_RESULT=')).at(-1);const value=JSON.parse(line.slice('ALPACA_FREE_RESULT='.length));if(!value||typeof value.status!=='string')throw Error();finish(null,value)}catch{finish(new Error('Worker did not return a valid report'))}
   });
   p.stdin.end(JSON.stringify(input));
 }));
 async function init(){
   await mkdir(dir,{recursive:true});try{const x=JSON.parse(await readFile(file,'utf8'));if(x.modules&&Array.isArray(x.history))report={...report,modules:x.modules,history:x.history.slice(-500),coverage:x.coverage??{}}}catch{}
   for(const m of MODULES){
     let installed=false;try{await access(join(root,'research','.venv-'+m.key,'.ready'));installed=true}catch{}
     report.modules[m.key]={...report.modules[m.key],name:m.name,installed,status:installed?'WAITING':'NOT INSTALLED'};
     // One immediate retry after the native-adapter migration; keep history and coverage.
     if(m.key==='tradingagents'&&installed&&report.modules[m.key].adapterRevision!=='native-ollama-v2-bounded'){
       report.modules[m.key].adapterRevision='native-ollama-v2-bounded';
       report.modules[m.key].lastAttempt=0;
     }
   }
   ready=true;
 }
 const persist=async()=>{const tmp=file+'.tmp';await writeFile(tmp,JSON.stringify(report,null,2),{mode:0o600});await rename(tmp,file)};
 async function tick(s){
   if(!ready||busy||closed)return;busy=true;
   try{
     const now=clock();
     let scored=false;
     for(const entry of report.history.filter(x=>x.module==='kronos'&&x.mode!=='HISTORICAL_HOLDOUT'&&Array.isArray(x.forecasts))){
       const chart=s.charts?.[entry.symbol];if(!chart||chart.quoteKind!==entry.feed)continue;
       const bars=validateBars(chart.bars,now);
       for(const forecast of entry.forecasts){
         if(forecast.actualClose!==undefined)continue;
         const observed=bars.find(b=>b.time===Date.parse(forecast.candleStart));
         if(!observed)continue;
         forecast.actualClose=observed.close;forecast.absoluteError=Math.abs(observed.close-forecast.close);
         forecast.directionCorrect=Math.sign(observed.close-entry.lastClose)===Math.sign(forecast.close-entry.lastClose);
         scored=true;
       }
     }
     if(scored)await persist();
     for(const m of [...MODULES].sort((a,b)=>(report.modules[a.key]?.lastAttempt||0)-(report.modules[b.key]?.lastAttempt||0))){
       const row=report.modules[m.key];
       if(!row?.installed||now-(row.lastAttempt||0)<m.interval)continue;
       const coverage=report.coverage[m.key]??(report.coverage[m.key]={});
       const round=Object.values(coverage).reduce((n,c)=>n+(c.attempts||0),0);
       const input=inputFor(m.key,s,now,coverage,round);if(!input)continue;
       const previous=coverage[input.symbol]??{attempts:0,completed:0};
       coverage[input.symbol]={...previous,lastAttempt:now,attempts:previous.attempts+1,lastStatus:'RUNNING'};
       report.modules[m.key]={...row,status:'RUNNING',lastAttempt:now,symbol:input.symbol};
       await persist();
       let result;
       try{
         const {holdoutActuals,holdoutEnd,...workerInput}=input;
         result=await run(m,workerInput);
         if(m.key==='kronos')result=scoreHoldout(input,{...result,mode:input.mode});
       }catch(e){result={status:'UNAVAILABLE',detail:cleanError(e),...(input.mode?{mode:input.mode}:{})}}
       if(closed)return;
       const entry={...result,at:new Date(clock()).toISOString(),symbol:input.symbol,module:m.key};
       report.modules[m.key]={...report.modules[m.key],status:result.status,lastResult:entry};
       coverage[input.symbol]={...coverage[input.symbol],lastStatus:result.status,completed:previous.completed+(result.status==='COMPLETE'?1:0),lastCompleted:result.status==='COMPLETE'?entry.at:previous.lastCompleted??null,...(input.mode==='HISTORICAL_HOLDOUT'&&result.status==='COMPLETE'?{lastHoldoutEnd:input.holdoutEnd}:{})};
       report.history.push(entry);report.history=report.history.slice(-500);await persist();break;
     }
   }catch{ /* optional diagnostics never pause the paper engine */ }finally{busy=false;}
 }
 return {init,tick,report:(full=false)=>{const coverageSummary=Object.fromEntries(Object.entries(report.coverage).map(([k,v])=>[k,{attempted:Object.keys(v).length,completed:Object.values(v).filter(x=>x.completed>0).length,rounds:Object.values(v).reduce((n,x)=>n+x.attempts,0)}]));return structuredClone(full?{...report,coverageSummary}:{mode:report.mode,modules:report.modules,history:report.history.slice(-25),coverageSummary})},stop:()=>{closed=true;child?.kill()}};
}

