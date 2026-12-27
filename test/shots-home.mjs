import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';
const PORT=8822, BASE=`http://127.0.0.1:${PORT}`;
const DATA=fs.mkdtempSync(path.join(os.tmpdir(),'r4p-home-'));
const srv=spawn(process.execPath,['--no-warnings','server.js'],{env:{...process.env,PORT:String(PORT),DATA_DIR:DATA},stdio:['ignore','pipe','pipe']});
let log=''; srv.stdout.on('data',d=>log+=d); srv.stderr.on('data',d=>log+=d);
for(let i=0;i<120&&!log.includes('listening');i++) await new Promise(r=>setTimeout(r,100));
const br=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'],defaultViewport:{width:1440,height:900}});
const p=await br.newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto(BASE+'/',{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,1200));
await p.screenshot({path:'/downloads/shots/home-desktop.png', fullPage:true});
// hover a card so the tilt state is captured
const box = await p.evaluate(()=>{const c=document.querySelector('.feature.card-3d'); const r=c.getBoundingClientRect(); window.scrollTo(0, r.top-160); return true;});
await new Promise(r=>setTimeout(r,400));
const b2 = await p.evaluate(()=>{const c=document.querySelector('.feature.card-3d'); const r=c.getBoundingClientRect(); return {x:r.left+r.width*0.7, y:r.top+r.height*0.35};});
await p.mouse.move(b2.x, b2.y);
await new Promise(r=>setTimeout(r,500));
await p.screenshot({path:'/downloads/shots/home-desktop-tilt.png'});
const overflowD = await p.evaluate(()=>document.documentElement.scrollWidth > window.innerWidth+2);
const m=await br.newPage();
await m.setViewport({width:390,height:844,deviceScaleFactor:2});
await m.goto(BASE+'/',{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,900));
await m.screenshot({path:'/downloads/shots/home-phone.png', fullPage:true});
const overflowM = await m.evaluate(()=>document.documentElement.scrollWidth > window.innerWidth+2);
const clipped = await m.evaluate(()=>{
  const bad=[];
  for (const sel of ['.hero p.lead','.hero h1','.feature.card-3d p','.card-3d h2']) {
    for (const el of document.querySelectorAll(sel)) {
      const r=el.getBoundingClientRect();
      if (r.right > window.innerWidth+2 || r.left < -2) bad.push(sel+':'+Math.round(r.right));
    }
  }
  return bad;
});
console.log(JSON.stringify({overflowDesktop:overflowD, overflowPhone:overflowM, clippedOnPhone:clipped, pageErrors:errs.slice(0,3)}));
await br.close(); srv.kill('SIGTERM');
