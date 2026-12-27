import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
const PORT=8811, BASE=`http://127.0.0.1:${PORT}`;
const DATA=fs.mkdtempSync(path.join(os.tmpdir(),'r4p-dbg-'));
const srv=spawn(process.execPath,['--no-warnings','server.js'],{env:{...process.env,PORT:String(PORT),DATA_DIR:DATA},stdio:['ignore','pipe','pipe']});
let log=''; srv.stdout.on('data',d=>log+=d); srv.stderr.on('data',d=>log+=d);
for(let i=0;i<100&&!log.includes('listening');i++) await new Promise(r=>setTimeout(r,100));
const mk=async(n)=>{const r=await fetch(BASE+'/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:n,email:n+'@x.test',password:'correct horse battery'})});const j=await r.json();const sc=r.headers.getSetCookie?r.headers.getSetCookie():[];if(!sc.length){console.log('REG FAIL',r.status,JSON.stringify(j).slice(0,200));process.exit(1);}const ck=sc[0].split(';')[0];return {csrf:j.csrf,cookie:ck,token:ck.slice('r4p_sid='.length)};};
const sfx=Date.now().toString(36).slice(-4);
const a=await mk('alice'+sfx), b=await mk('bob'+sfx);
const room=(await (await fetch(BASE+'/api/rooms',{method:'POST',headers:{'content-type':'application/json',cookie:a.cookie,'x-csrf':a.csrf},body:JSON.stringify({name:'Voice dbg',kind:'file',source:BASE+'/media/demo.mp4',visibility:'public'})})).json()).room;
const br=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--autoplay-policy=no-user-gesture-required','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
const open=async(u)=>{const c=await br.createBrowserContext();const p=await c.newPage();await p.setCookie({name:'r4p_sid',value:u.token,domain:'127.0.0.1',path:'/'});p.on('pageerror',e=>console.log('PAGEERROR',e.message.slice(0,180)));p.on('console',m=>{if(m.type()==='error')console.log('CONSOLE',m.text().slice(0,180))});await p.goto(`${BASE}/room.html?code=${room.code}`,{waitUntil:'networkidle2'});await p.waitForFunction(()=>window.__room,{timeout:15000});return p;};
const A=await open(a), B=await open(b);
const g=await A.evaluate(async()=>{try{const s=await navigator.mediaDevices.getUserMedia({audio:true});const n=s.getAudioTracks().length;s.getTracks().forEach(t=>t.stop());return 'getUserMedia ok tracks='+n;}catch(e){return 'getUserMedia FAILED '+e.name+' '+e.message;}});
console.log('direct gUM:', g);
await A.evaluate(()=>document.getElementById('voiceBtn').click());
await new Promise(r=>setTimeout(r,1500));
await B.evaluate(()=>document.getElementById('voiceBtn').click());
await new Promise(r=>setTimeout(r,5000));
for (const [n,p] of [['A',A],['B',B]]) {
  const s=await p.evaluate(()=>({active:window.__room.voice.active, peers:window.__room.voice.peers.size, status:document.getElementById('voiceStatus').textContent, tiles:document.querySelectorAll('.video-tile').length, btn:document.getElementById('voiceBtn').textContent}));
  console.log(n, JSON.stringify(s));
}
await br.close(); srv.kill('SIGTERM');
