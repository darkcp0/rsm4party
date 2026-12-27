// Smoke test against a deployed instance: BASE=https://... node test/live-smoke.mjs
import WebSocket from 'ws';
const BASE = (process.env.BASE || '').replace(/\/$/, '');
if (!BASE) { console.error('set BASE'); process.exit(2); }
const WS_BASE = BASE.replace(/^http/, 'ws');
const out = []; let fail = 0;
const ok = (n, d='') => out.push(`PASS  ${n}${d?'  — '+d:''}`);
const bad = (n, e) => { fail++; out.push(`FAIL  ${n}  — ${e?.message||e}`); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
class C {
  constructor(){ this.cookie=''; this.csrf=''; }
  async req(method, path, body) {
    const h = {}; if (body) h['content-type']='application/json';
    if (this.cookie) h.cookie=this.cookie; if (this.csrf && method!=='GET') h['x-csrf']=this.csrf;
    const r = await fetch(BASE+path, {method, headers:h, body: body?JSON.stringify(body):undefined});
    for (const c of r.headers.getSetCookie?.()||[]) { const p=c.split(';')[0]; if (p.startsWith('r4p_sid=')) this.cookie=p; }
    const j = await r.json().catch(()=>null);
    if (j?.csrf) this.csrf=j.csrf;
    return {status:r.status, body:j};
  }
}
function connect(code, cookie) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`${WS_BASE}/ws/room/${code}`, {headers:{cookie}});
    const inbox=[]; const waiters=[];
    const api={ws, send:o=>ws.send(JSON.stringify(o)), next(pred,to=6000){ const i=inbox.findIndex(pred); if(i>=0) return Promise.resolve(inbox.splice(i,1)[0]);
      return new Promise((rs,rj)=>{ const t=setTimeout(()=>rj(new Error('timeout')),to); waiters.push({pred,rs:(m)=>{clearTimeout(t);rs(m);}}); }); }, close:()=>ws.close()};
    ws.on('message', d=>{ const m=JSON.parse(d); const i=waiters.findIndex(w=>w.pred(m)); if(i>=0){ const w=waiters.splice(i,1)[0]; w.rs(m);} else inbox.push(m); });
    ws.on('open', ()=>res(api)); ws.on('error', rej);
  });
}
const sfx = Math.random().toString(36).slice(2,7);
try {
  const a=new C(), b=new C();
  let r = await a.req('POST','/api/auth/register',{username:'smoke'+sfx,email:`smoke${sfx}@example.test`,password:'correct horse battery'});
  if (r.status!==201) throw new Error('register A '+JSON.stringify(r.body));
  r = await b.req('POST','/api/auth/register',{username:'smokeb'+sfx,email:`smokeb${sfx}@example.test`,password:'correct horse battery'});
  if (r.status!==201) throw new Error('register B '+JSON.stringify(r.body));
  ok('accounts created on the live site', 'smoke'+sfx);

  const room = (await a.req('POST','/api/rooms',{name:'Live smoke room',kind:'file',source:BASE+'/media/demo.mp4',visibility:'public'})).body.room;
  ok('room created with a code', room.code);

  const join = await b.req('POST',`/api/rooms/${room.code}/join`);
  ok('second person joined with the code', join.body.status);

  const wsA = await connect(room.code, a.cookie);
  const wsB = await connect(room.code, b.cookie);
  const readyA = await wsA.next(m=>m.t==='ready');
  const readyB = await wsB.next(m=>m.t==='ready');
  ok('both sockets opened', `${readyA.me.role}/${readyB.me.role}`);

  const t0=Date.now();
  wsA.send({t:'chat', body:'hello from the live site'});
  const got = await wsB.next(m=>m.t==='chat');
  ok('chat delivered live', `${Date.now()-t0}ms`);

  wsA.send({t:'sync', action:'play', position: 12});
  const sync = await wsB.next(m=>m.t==='sync' && m.state.playing);
  const projected = sync.state.position + (Date.now()-sync.state.updatedAt)/1000;
  ok('playback state reached the guest', `${projected.toFixed(1)}s`);

  wsB.send({t:'sync', action:'pause', position: 0});
  const err = await wsB.next(m=>m.t==='error');
  ok('guest control rejected', err.code);

  const health = await (await fetch(BASE+'/api/health')).json();
  ok('health endpoint', JSON.stringify(health));
  wsA.close(); wsB.close();
} catch (e) { bad('live smoke', e); }
console.log(out.join('\n'));
console.log(fail? `${fail} failed` : 'all live checks passed');
process.exit(fail?1:0);
