'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const script=fs.readFileSync(path.join(__dirname,'public','js','gameClient.js'),'utf8')
  .replace(/^import .*?;\s*$/gm,'')
  .replace('export default GameClient;','globalThis.__GameClient=GameClient;');
const context={console,setTimeout,clearTimeout,setInterval,clearInterval,URL,Date};
vm.createContext(context);vm.runInContext(script,context);
const P=context.__GameClient.prototype;
const calls=[];
const ui=new Proxy({}, {get:(_target,name)=>(...args)=>calls.push([name,...args])});
const c=Object.create(P);
Object.assign(c,{ui,gameState:'playing',readyState:'sending',readyAction:{cancel:()=>calls.push(['cancel'])},
  localPlayer:{id:'x'},playerSymbol:'X',joinConfirmed:true,socketManager:{socket:{connected:true}},
  session:{board:['X',null,null,null,null,null,null,null,null],players:{X:{id:'x',name:'x'},O:{id:'o',name:'o'}},currentTurnPlayerId:'x'},
  placedSymbols:1,selectedSymbolIndex:null,turnDurationSec:15,moveLock:false});
const count=name=>calls.filter(a=>a[0]===name).length;
c.handleReadyConfirmed({playerId:'x'});
assert.equal(count('showOverlay'),0,'late Ready must not show waiting overlay');
assert.equal(count('cancel'),1);
c.handleReadyError({message:'Stale READY error'});
assert.equal(count('showOverlay'),0,'late error must not show overlay');
c.handleLobbyState({status:'pending',players:[]});
assert.equal(c.gameState,'playing','late pending state must never demote playing');
assert.equal(count('showOverlay'),0);
c.handleMoveApplied({board:['X','O',null,null,null,null,null,null,null],currentTurnPlayerId:'x'});
assert.equal(count('hideOverlay'),1,'move proves active and hides stale overlay');
assert.equal(count('setBoardVisible'),1);
calls.length=0;
c.handleConnectionStatus('connected');
assert.equal(count('showOverlay'),0,'connected active client should never mask running game');
assert.equal(count('hideOverlay'),1);
calls.length=0;
c.handleConnectionStatus('disconnected');
assert.equal(count('showOverlay'),1,'true disconnect must retain retry overlay');
calls.length=0;
c.gameState='waiting';c.params={sessionId:'id'};
c.fetchSessionState=async()=>({status:'active',sessionId:'id',players:[{playerId:'x',playerName:'x',symbol:'X'},{playerId:'o',playerName:'o',symbol:'O'}],board:['X',null,null,null,null,null,null,null,null],turnDurationSec:15,currentTurnPlayerId:'x'});
c.normalizePlayers=(p)=>({X:{id:'x',name:'x'},O:{id:'o',name:'o'}});
c.persistSession=()=>{};
c.resolvePlayerSymbol=()=> 'X';
c.getSymbolForPlayerId=(id)=>id==='x'?'X':'O';
c.handleLobbyState({status:'active'});
new Promise(resolve=>setTimeout(resolve,100)).then(()=>{
  assert.equal(c.gameState,'playing','authoritative active lobby must heal missed game-found');
  assert.ok(count('hideOverlay')>=1,'active lobby sync must hide waiting overlay');
  console.log('OVERLAY_REGRESSIONS_PASS 7 checks');
}).catch(e=>{console.error(e);process.exitCode=1});
