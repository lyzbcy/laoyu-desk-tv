const fs=require('node:fs'),path=require('node:path');
const KEYS=new Set(['version','platform','code','phase','source','ok','count','width','height']);
const LEVELS=new Set(['debug','info','warn','error']);
const EVENTS=new Set(['app.start','app.start-failed','config.save-failed','config.usage-save-failed','audio.preference','player.boss','player.folder-selected','player.media-error','player.scan-complete','player.scan-failed','hotkey.rejected','hotkey.saved','hotkey.start-failed','renderer.gone','window.save-failed','live.ready','live.failed','privacy.checked','updater.checked','updater.check-failed','updater.handoff','updater.install-failed','updater.restarted','updater.receipt-failed']);
const CODES=new Set(['Startup','Unknown','AbortError','NotAllowedError','NotSupportedError','NetworkError','EncodingError','SecurityError','InvalidStateError','Error']);
function safeFields(fields){return Object.fromEntries(Object.entries(fields||{}).filter(([k,v])=>{if(!KEYS.has(k))return false;if(k==='ok')return typeof v==='boolean';if(['count','width','height'].includes(k))return Number.isFinite(v)&&v>=0;if(k==='code')return Number.isFinite(v)||(typeof v==='string'&&(CODES.has(v)||/^(?:ERR_[A-Z0-9_]{1,60}|E[A-Z]{2,24})$/.test(v)));if(k==='version')return typeof v==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);if(k==='platform')return ['win32','darwin','linux'].includes(v);if(k==='source')return ['local','live'].includes(v);if(k==='phase')return ['idle','loading','ready','error','checking','current','available','downloading','installing','pass','warning','fail'].includes(v);return false;}));}
function sanitizeSummary(text){return String(text||'').split('\n').flatMap(line=>{try{const row=JSON.parse(line);if(!LEVELS.has(row.level)||!EVENTS.has(row.event)||!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(row.at)||!Number.isFinite(Date.parse(row.at)))return [];return [JSON.stringify({at:row.at,level:row.level,event:row.event,...safeFields(row)})];}catch{return [];}}).slice(-200).join('\n');}
EVENTS.add('diagnostic.state');
function createLogger(directory,common={},options={}){
  const maxBytes=options.maxBytes||2*1024*1024,batchBytes=Math.min(options.batchBytes||32768,maxBytes),intervalMs=options.intervalMs||2000;
  let queue=[],queuedBytes=0,timer=null,detailed=options.detailed===true;
  function flush(){
    if(timer){clearTimeout(timer);timer=null;}
    if(!queue.length)return true;
    try{
      fs.mkdirSync(directory,{recursive:true});
      while(queue.length){
        const date=queue[0].date,file=path.join(directory,`app-${date}.jsonl`);
        const batch=[];let bytes=0;
        while(queue.length&&queue[0].date===date&&bytes+queue[0].bytes<=batchBytes){const row=queue.shift();batch.push(row.line);bytes+=row.bytes;queuedBytes-=row.bytes;}
        if(!batch.length){const row=queue.shift();batch.push(row.line);bytes=row.bytes;queuedBytes-=row.bytes;}
        try{
          if(fs.existsSync(file)&&fs.statSync(file).size+bytes>maxBytes){fs.rmSync(file+'.previous',{force:true});fs.renameSync(file,file+'.previous');}
          fs.appendFileSync(file,batch.join(''));
        }catch(error){queue.unshift(...batch.map(line=>({date,line,bytes:Buffer.byteLength(line)})));queuedBytes+=bytes;throw error;}
      }
      const files=fs.readdirSync(directory).filter(f=>/^app-\d{4}-\d{2}-\d{2}\.jsonl(?:\.previous)?$/.test(f)).sort().reverse();
      for(const name of files.slice(14))fs.unlinkSync(path.join(directory,name));
      return true;
    }catch{return false;/* Logging must not break playback. */}
  }
  function log(level,event,fields={}){
    if(!LEVELS.has(level)||!EVENTS.has(event)||(level==='debug'&&!detailed))return;
    const at=new Date().toISOString(),line=JSON.stringify({at,level,event,...safeFields(common),...safeFields(fields)})+'\n',bytes=Buffer.byteLength(line);
    queue.push({date:at.slice(0,10),line,bytes});queuedBytes+=bytes;
    // A failed disk must not turn the logger into an unbounded memory queue.
    while(queuedBytes>maxBytes&&queue.length>1)queuedBytes-=queue.shift().bytes;
    if(level==='error'||queuedBytes>=batchBytes)flush();
    if(queue.length&&!timer){timer=setTimeout(flush,intervalMs);timer.unref?.();}
  }
  function summary(){
    flush();
    try{return sanitizeSummary(fs.readdirSync(directory).filter(f=>/^app-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse().slice(0,2).reverse().map(f=>{const file=path.join(directory,f),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)return '';const fd=fs.openSync(file,'r');try{const bytes=Buffer.alloc(Math.min(24000,stat.size));fs.readSync(fd,bytes,0,bytes.length,Math.max(0,stat.size-bytes.length));return bytes.toString('utf8');}finally{fs.closeSync(fd);}}).join('\n'));}catch{return '';}
  }
  return {log,summary,flush,close:flush,setDetailed:value=>{if(typeof value!=='boolean')throw TypeError('排障开关必须为布尔值');detailed=value;},getDetailed:()=>detailed};
}
module.exports={createLogger,safeFields,sanitizeSummary};
