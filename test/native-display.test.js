'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const http = require('node:http');
const crypto = require('node:crypto');
const { once, EventEmitter } = require('node:events');
const { createApp } = require('../server/app');
const { loadConfig } = require('../server/config');

// All credentials, plans and certificates used in this fixture are synthetic.
test('native display enrollment, scope, timer synchronization, pairing, restart and revocation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-display-'));
  const configPath = path.join(dir, 'config.json');
  const certFile = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-cert.pem');
  const keyFile = path.resolve(__dirname, '../mobile/test/fixtures/kiosk1-key.pem');
  const cert = fs.readFileSync(certFile);
  process.env.KIOSK_CERT = certFile;
  const start = new Date(Date.now() - 30000).toISOString();
  const pco = http.createServer((req, res) => {
    const attrs = req.url.includes('/items?') ? [{ title:'Welcome', sequence:1, length:60 }, { title:'Message', sequence:2, length:300 }] : [{ starts_at:start, time_type:'service' }];
    res.end(JSON.stringify({ data: attrs.map((attributes,i) => ({ id:String(i+1), attributes })) }));
  }).listen(0,'127.0.0.1');
  await once(pco,'listening');
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + pco.address().port;
  const servers = [];
  t.after(async () => {
    for (const server of [...servers,pco]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    delete process.env.KIOSK_CERT; delete process.env.KIOSK_PCO_API_BASE;
    fs.rmSync(dir, { recursive:true, force:true });
  });
  const initial = loadConfig(configPath);
  initial.services = [{ id:'morning', name:'Sunday service', serviceId:'12', serviceTypeId:'11' }];
  initial.pco.apiKey = 'synthetic';
  async function boot(config, nativeOnly = false) {
    const kiosk = new EventEmitter(); kiosk.connected = false;
    kiosk.navigate = async () => { throw Error('No browser display'); };
    const { app } = createApp({ config, configPath, kiosk, nativeOnly });
    const server = https.createServer({ cert, key:fs.readFileSync(keyFile) }, (req,res) => {
      if (req.url !== '/api/pairing/qr') req.headers['x-forwarded-for'] = '192.0.2.12';
      app(req,res);
    }).listen(0,'127.0.0.1');
    servers.push(server); await once(server,'listening');
    return (route, { method='GET', body, cookie, token } = {}) => new Promise((resolve,reject) => {
      const headers = { 'Content-Type':'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (token) headers.Authorization = 'Bearer ' + token;
      // Trust this fixture certificate only. Its CN is synthetic; the pin is exact.
      const request = https.request({ hostname:'127.0.0.1', port:server.address().port, path:'/api/' + route, method, headers, ca:cert, checkServerIdentity:(_, peer)=>peer.raw.equals(new crypto.X509Certificate(cert).raw) ? undefined : Error('Fixture certificate mismatch') }, res => {
        let content = ''; res.on('data', d => content += d); res.on('end', () => resolve({ status:res.statusCode, data:content.startsWith('{') ? JSON.parse(content) : content, cookie:res.headers['set-cookie']?.[0].split(';')[0] }));
      }); request.on('error',reject); request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  let request = await boot(initial);
  const setupToken = new URL((await request('pairing/qr')).data.locator).searchParams.get('setupToken');
  const owner = await request('auth/setup',{ method:'POST', body:{ setupToken, username:'owner',password:'synthetic-password' } });
  let cookie = owner.cookie;
  const admin = (route,body) => request(route,{ ...(body ? { method:'POST', body } : {}), cookie });
  const enroll = await admin('displays/enroll',{ name:'Auditorium' });
  assert.equal(enroll.status,200);
  assert.equal(enroll.data.fingerprint, crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex'));
  assert.equal((await request('tv-display/snapshot')).status,401);
  const device = await request('tv-display/enroll',{ method:'POST',body:{ code:enroll.data.code } });
  assert.equal(device.status,200);
  const token = device.data.token;
  const read = () => request('tv-display/snapshot',{ token });
  assert.equal((await request('tv-display/enroll',{ method:'POST',body:{ code:enroll.data.code } })).status,401);
  assert.equal((await read()).data.active,false);
  assert.equal((await request('timer',{ token })).status,401);
  assert.equal((await request('displays',{ token })).status,401);
  assert.equal((await request('timer',{ token, method:'POST',body:{action:'start'} })).status,401);
  assert.equal((await admin('displays')).data.displays[0].connected,true);
  assert.ok(!fs.readFileSync(configPath,'utf8').includes(token));
  let state = (await admin('timer')).data;
  async function command(action,args={}) {
    const result = await admin('timer',{ action, revision:state.revision,indexAtClick:state.index,...args });
    assert.equal(result.status,200,JSON.stringify(result.data)); state = result.data;
  }
  await command('load',{ id:'morning' });
  await command('timingMode',{ mode:'schedule', timeId:state.times[0].id });
  await command('start');
  let picture = (await read()).data;
  assert.equal(picture.title,'Welcome'); assert.equal(picture.deadline,state.deadline);
  assert.equal(picture.mode,'End item on time'); assert.equal(picture.next,'Message');
  await command('jump',{ index:1 });
  await command('hold'); await command('cue',{ text:'Stand by' });
  picture = (await read()).data;
  assert.equal(picture.title,'Message'); assert.equal(picture.hold,true); assert.equal(picture.cue,'Stand by'); assert.equal(picture.deadline,null);
  const phonePairing = await request('pairing/start',{ method:'POST',body:{} });
  assert.equal(phonePairing.status,200);
  assert.ok((await read()).data.pairing.emojis);
  assert.equal((await request('pairing/finish',{method:'POST',body:{id:phonePairing.data.id,confirm:true}})).status,200);
  await admin('pairing/showqr',{});
  assert.ok((await read()).data.qr.rows.length >= 21);
  request = await boot(loadConfig(configPath), true);
  assert.equal((await read()).data.cue,'Stand by');
  cookie = (await request('auth/login',{method:'POST',body:{username:'owner',password:'synthetic-password'}})).cookie;
  assert.equal((await admin('displays/revoke',{ id:device.data.id })).status,200);
  assert.equal((await read()).status,401);
  state = (await admin('timer')).data;
  await command('releaseHold');
  await command('load',{ id:'morning' });
  assert.equal(state.connected,false);
});
