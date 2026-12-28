import {spawn} from 'node:child_process';
import {readFile,writeFile,rename,mkdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {SYMBOLS,validateBars,FIVE} from './market-data.mjs';
import {session} from './calendar.mjs';

export const MODULES = Object.freeze([
 {key:'kronos',name:'Kronos',interval:30*60000,timeout:180000},
 {key:'openbb',name:'OpenBB',interval:60*60000,timeout:120000},
 {key:'tradingagents',name:'TradingAgents',interval:24*3600000,timeout:900000},
 {key:'nautilus',name:'NautilusTrader',interval:24*3600000,timeout:180000}
]);
export function isolatedEnv(env=process.env){
 // Do not pass any account/API tokens, arbitrary provider URLs or proxy credentials.
 const allow=['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMDATA','COMSPEC','ComSpec','PATHEXT','LANG'];
 return {...Object.fromEntries(allow.filter(k=>env[k]!=null).map(k=>[k,env[k]])),PYTHONUTF8:'1',PYTHONUNBUFFERED:'1',HF_HUB_DISABLE_TELEMETRY:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',LANGCHAIN_TRACING_V2:'false',LANGSMITH_TRACING:'false',OTEL_SDK_DISABLED:'true',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',NO_PROXY:'127.0.0.1,localhost',OLLAMA_HOST:'http://127.0.0.1:11434'};
}
export function inputFor(key,s,now){
 const charts=Object.entries(s.charts||{}).filter(([symbol])=>SYMBOLS.includes(symbol)).map(([symbol,c])=>({symbol,bars:validateBars(c.bars,now),quoteKind:c.quoteKind})).filter(c=>c.bars.length>=30);
 // Only genuine completed Alpaca bars; do not silently substitute fabricated data.
 const eligible=charts.filter(c=>/^ALPACA_(IEX|SIP)$/.test(c.quoteKind||''));
 const ranked=[...eligible].sort((a,b)=>Number(!!s.watchlist?.find(x=>x.symbol===b.symbol&&x.qualified))-Number(!!s.watchlist?.find(x=>x.symbol===a.symbol&&x.qualified))||b.bars.at(-1).time-a.bars.at(-1).time);
 const c=ranked[0];
 if(key==='openbb'){const idx=Math.floor(now/3600000)%SYMBOLS.length;return {symbol:SYMBOLS[idx],asOf:now};}
 if(key==='tradingagents'){
   // Only run the expensive independent local committee outside regular hours.
   if(session(now).open||!c)return null;
   return {symbol:c.symbol,asOf:now,date:session(c.bars.at(-1).time).date};
 }
 if(!c)return null;
 if(key==='kronos'){
   if(!session(now).open||now-c.bars.at(-1).time>2*FIVE)return null;
   const end=c.bars.at(-1).time+FIVE;
   if(now-end>=FIVE)return null;
   const horizon=Array.from({length:6},(_,i)=>end+i*FIVE).filter(t=>session(t).open&&session(t).date===session(now).date);
   if(!horizon.length)return null;
   return {...c,bars:c.bars.slice(-128),horizon,asOf:now};
 }
 if(key==='nautilus'){
   if(session(now).open)return null;
   return {...c,asOf:now};
 }
 return null;
}
const cleanError=e=>String(e?.message||'Unavailable').slice(0,160);
export function createFreeResearch(root,{clock=Date.now,runner}={}){
 const dir=join(root,'data'),file=join(dir,'free-research.json');
 let report={mode:'FREE PROVIDERS ONLY · SHADOW RESEARCH · NO ORDER ACCESS',modules:{},history:[]},busy=false,closed=false,child=null,ready=false;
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
   await mkdir(dir,{recursive:true});try{const x=JSON.parse(await readFile(file,'utf8'));if(x.modules&&Array.isArray(x.history))report={...report,modules:x.modules,history:x.history.slice(-150)}}catch{}
   for(const m of MODULES){
     let installed=false;try{await access(join(root,'research','.venv-'+m.key,'.ready'));installed=true}catch{}
     report.modules[m.key]={...report.modules[m.key],name:m.name,installed,status:installed?'WAITING':'NOT INSTALLED'};
   }
   ready=true;
 }
 const persist=async()=>{const tmp=file+'.tmp';await writeFile(tmp,JSON.stringify(report,null,2),{mode:0o600});await rename(tmp,file)};
 async function tick(s){
   if(!ready||busy||closed)return;busy=true;
   try{
     const now=clock();
     let scored=false;
     for(const entry of report.history.filter(x=>x.module==='kronos'&&Array.isArray(x.forecasts))){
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
     for(const m of MODULES){
       const row=report.modules[m.key];
       if(!row?.installed||now-(row.lastAttempt||0)<m.interval)continue;
       const input=inputFor(m.key,s,now);if(!input)continue;
       report.modules[m.key]={...row,status:'RUNNING',lastAttempt:now,symbol:input.symbol};
       await persist();
       let result;
       try{result=await run(m,input)}catch(e){result={status:'UNAVAILABLE',detail:cleanError(e)}}
       if(closed)return;
       const entry={...result,at:new Date(clock()).toISOString(),symbol:input.symbol,module:m.key};
       report.modules[m.key]={...report.modules[m.key],status:result.status,lastResult:entry};
       report.history.push(entry);report.history=report.history.slice(-150);await persist();break;
     }
   }catch{ /* optional diagnostics never pause the paper engine */ }finally{busy=false;}
 }
 return {init,tick,report:()=>structuredClone(report),stop:()=>{closed=true;child?.kill()}};
}
