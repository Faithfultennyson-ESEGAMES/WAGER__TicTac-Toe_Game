'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const mode='existing';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(pred,label,ms=3500){
  const end=Date.now()+ms;
  while(Date.now()<end){if(pred())return;await pause(10);}
  assert.ok(pred(),label);
}

test('slow destination cannot block a healthy destination or the caller', {timeout:15000}, async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'webhook-isolation-'));
  let release=null, slowAttempts=0;
  const arrivals=[];
  const server=http.createServer((req,res)=>{
    const chunks=[]; req.on('data',c=>chunks.push(c)); req.on('end',()=>{
      const raw=Buffer.concat(chunks).toString(), payload=JSON.parse(raw);
      const data=payload.body||payload;
      arrivals.push({url:req.url,raw,headers:req.headers,seq:data.seq});
      if(req.url==='/slow'&&data.seq===1&&++slowAttempts===1){
        release=()=>{res.statusCode=502;res.end('synthetic failure');};
      }else{res.statusCode=200;res.end('ok');}
    });
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+server.address().port;
  const secret='test-only-webhook-secret';
  Object.assign(process.env,{STORE_MODE:'memory',WEBHOOK_ENDPOINTS:url+'/slow,'+url+'/healthy',HS_WEBHOOK_URL:url+'/slow,'+url+'/healthy',HMAC_SECRET:secret,HS_WEBHOOK_SECRET:secret,DLQ_DIR:temp,RETRY_SCHEDULE_MS:'10,10',MAX_WEBHOOK_ATTEMPTS:'3',WEBHOOK_TIMEOUT_MS:'5000',MATCHMAKING_SERVICE_URL:''});
  try{
    const mod=await import('../src/webhooks/dispatcher.js'),d=mod.default||mod;
    if(d.init)await d.init();
    const dispatch=seq=>{
      const p={sessionId:'synthetic-session',roundId:'synthetic-round',roundNumber:1,seq};
      if(mode==='esm')p.eventId='test-event-'+seq;
      return Promise.resolve(d.dispatchEvent?d.dispatchEvent('round.ended',p,p.sessionId):d.dispatchWebhook('round.ended',p));
    };
    let returned=false;
    const first=dispatch(1).then(()=>{returned=true;});
    await waitFor(()=>returned&&release&&arrivals.some(a=>a.url==='/healthy'&&a.seq===1),'first event blocked by the slow destination');
    await first;
    await dispatch(2);
    await waitFor(()=>arrivals.some(a=>a.url==='/healthy'&&a.seq===2),'second event blocked by the slow destination');
    if(mode!=='existing'){
      assert.equal(arrivals.filter(a=>a.url==='/slow'&&a.seq===2).length,0,'same-session destination order violated');
      assert.ok(fs.readdirSync(path.join(temp,'pending-deliveries')).some(n=>n.endsWith('.json')),'pending event was not persisted');
    }
    const slow=arrivals.find(a=>a.url==='/slow'&&a.seq===1),healthy=arrivals.find(a=>a.url==='/healthy'&&a.seq===1);
    assert.equal(slow.raw,healthy.raw,'destinations received different bodies');
    assert.equal(slow.headers['x-event-id'],healthy.headers['x-event-id'],'event ID changed');
    const sig=(healthy.headers['x-hub-signature-256']||'').replace(/^sha256=/,'');
    assert.equal(sig,crypto.createHmac('sha256',secret).update(healthy.raw).digest('hex'));
    release(); release=null;
    await waitFor(()=>slowAttempts===2&&arrivals.some(a=>a.url==='/slow'&&a.seq===2),'retry or subsequent event was lost');
    if(mode!=='existing') await waitFor(()=>fs.readdirSync(path.join(temp,'pending-deliveries')).filter(n=>n.endsWith('.json')).length===0,'acknowledged event was not retired');
    console.log('PASS: independent delivery, retry, stable event identity and HMAC');
  }finally{
    if(release)release();
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
if(mode!=='existing')test('outbox restores an event persisted before process exit', {timeout:8000},async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outbox-recovery-'));
  const helper=path.resolve(__dirname,'../src/webhooks/endpointOutbox.cjs');
  const code="const {createEndpointOutbox}=require("+JSON.stringify(helper)+");const q=createEndpointOutbox({directory:()=>"+JSON.stringify(dir)+",endpoints:()=>['one','two'],deliver:async()=>{throw Error('must not run')}});q.enqueue({eventId:'recovery-test',sessionId:'test',eventType:'round.ended'});process.exit(0)";
  try{
    const child=spawnSync(process.execPath,['-e',code],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    assert.equal(fs.readdirSync(path.join(dir,'pending-deliveries')).filter(n=>n.endsWith('.json')).length,1);
    const seen=[];
    const {createEndpointOutbox}=require(helper);
    createEndpointOutbox({directory:()=>dir,endpoints:()=>['one','two'],deliver:async(endpoint,job)=>{assert.equal(job.eventId,'recovery-test');seen.push(endpoint);}});
    await waitFor(()=>seen.length===2&&fs.readdirSync(path.join(dir,'pending-deliveries')).length===0,'recovery did not deliver and retire both destinations');
    assert.deepEqual(seen.sort(),['one','two']);
    console.log('PASS: durable process-exit recovery');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
