'use strict';
// Isolated QA fixture: no production credentials, ports bound to loopback.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const { once, EventEmitter } = require('node:events');
const { createApp } = require('../../server/app');
const { loadConfig } = require('../../server/config');
async function main() {
  const fixture = name => path.resolve(__dirname, '../../mobile/test/fixtures', name);
  process.env.KIOSK_CERT = fixture('kiosk1-cert.pem');
  process.env.KIOSK_PANEL_PORT = '18456';
  process.env.KIOSK_PCO_API_KEY = 'synthetic-pco';
  const start = new Date(Date.now() - 12000).toISOString();
  const pco = http.createServer((req,res) => {
    const attrs = req.url.includes('/items?') ? [ { title:'Opening welcome', sequence:1, length:120 }, { title:'Worship',sequence:2,length:300 }, { title:'Closing message',sequence:3,length:240 } ] : [{ starts_at:start,time_type:'service' }];
    res.end(JSON.stringify({ data:attrs.map((attributes,i)=>({ id:String(i+1),attributes })) }));
  }).listen(0,'127.0.0.1'); await once(pco,'listening');
  process.env.KIOSK_PCO_API_BASE = 'http://127.0.0.1:' + pco.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'service-timer-tv-qa-'));
  const configPath = path.join(dir,'config.json'); const config = loadConfig(configPath);
  config.services = [{ id:'demo',name:'Sunday morning service',serviceId:'12',serviceTypeId:'11' }];
  const kiosk = new EventEmitter(); kiosk.connected = false; kiosk.navigate = async () => { throw Error('Native displays only'); };
  const { app } = createApp({ config,configPath,kiosk,nativeOnly:true });
  const control = app.listen(18457,'127.0.0.1'); await once(control,'listening');
  const server = https.createServer({ cert:fs.readFileSync(process.env.KIOSK_CERT),key:fs.readFileSync(fixture('kiosk1-key.pem')) }, app).listen(18456,'127.0.0.1'); await once(server,'listening');
  console.log('Synthetic native TV kiosk ready on local ports 18456 and 18457.');
  const stop=()=>{server.close();control.close();pco.close();fs.rmSync(dir,{recursive:true,force:true});process.exit(0);};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
main().catch(error=>{console.error(error.message);process.exit(1);});
