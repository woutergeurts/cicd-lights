import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

type Light = {
  name: string;
  state: { on: boolean; bri?: number; reachable: boolean };
};

function loadEnv(): void {
  try {
    for (const raw of readFileSync('.env', 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const split = line.indexOf('=');
      if (split < 1) continue;
      const key = line.slice(0, split).trim();
      if (process.env[key] === undefined) process.env[key] = line.slice(split + 1).trim();
    }
  } catch {
    // Environment variables can be provided directly instead of using .env.
  }
}

loadEnv();
type AppConfig = Record<string, unknown> & { connect_hue_lamps?: boolean };

function loadConfig(): AppConfig {
  try {
    const config = JSON.parse(readFileSync('config.json', 'utf8')) as unknown;
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new Error('config.json must contain a JSON object.');
    }
    const connect = (config as Record<string, unknown>).connect_hue_lamps;
    if (connect !== undefined && typeof connect !== 'boolean') {
      throw new Error('config.json connect_hue_lamps must be true or false.');
    }
    return config as AppConfig;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return { connect_hue_lamps: false };
    }
    throw error;
  }
}

const config = loadConfig();
const bridgeIp = process.env.HUE_BRIDGE_IP;
const username = process.env.HUE_USERNAME;
const baseUrl = username ? `http://${bridgeIp}/api/${username}` : undefined;

function startStatusServer(): void {
  const server = createServer((request, response) => {
    if (request.url === '/api/config' && request.method === 'GET') {
      try {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(readFileSync('config.json', 'utf8'));
      } catch (error) {
        response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Unable to read config.json' }));
      }
      return;
    }
    if (request.url === '/api/config' && request.method === 'PUT') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => { body += chunk; });
      request.on('end', () => {
        try {
          const next = JSON.parse(body) as Record<string, unknown>;
          if (!Array.isArray(next.environments) || next.environments.length !== 4) throw new Error('Exactly four environments are required.');
          if (!Array.isArray(next.parameters)) throw new Error('Parameters must be a list.');
          for (const [key, value] of Object.entries(next)) {
            if (key.startsWith('status_') && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new Error(`Invalid status: ${key}`);
          }
          writeFileSync('config.json', `${JSON.stringify(next, null, 2)}\n`, 'utf8');
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ saved: true }));
        } catch (error) {
          response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid config' }));
        }
      });
      return;
    }
    if (request.url === '/api/status') {
      try {
        const status = JSON.parse(readFileSync('status.json', 'utf8')) as unknown;
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(status));
      } catch (error) {
        response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Unable to read status.json' }));
      }
      return;
    }
    if (request.url !== '/') {
      response.writeHead(404);
      response.end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hue environment status</title>
<style>
:root{font:15px system-ui,sans-serif;color:#20242c;background:#f3f5f8}*{box-sizing:border-box}body{max-width:1100px;margin:32px auto;padding:0 20px}h1{font-size:26px;margin:0 0 20px}.tabs{display:flex;gap:8px;border-bottom:1px solid #d5d9e0;margin-bottom:22px}.tab{border:0;background:none;padding:12px 18px;font:inherit;cursor:pointer;color:#626a77;border-bottom:3px solid transparent}.tab.active{color:#20242c;border-color:#536dfe;font-weight:650}.panel{display:none}.panel.active{display:block}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:16px}.card,.box{background:#fff;border:1px solid #e0e4ea;border-radius:12px;padding:18px;box-shadow:0 2px 8px #19263a0a}.card{display:flex;align-items:center;gap:16px;min-height:120px}.led{width:48px;height:48px;border-radius:50%;background:#ddd;box-shadow:0 0 0 7px #f0f1f3,inset 0 0 7px #ffffff90;flex:none}.led.low{filter:brightness(.55);box-shadow:0 0 0 7px #f0f1f3,0 0 7px var(--led)}.led.medium{box-shadow:0 0 0 7px #f0f1f3,0 0 18px var(--led)}.led.high{box-shadow:0 0 0 7px #f0f1f3,0 0 28px var(--led)}.led.blink{animation:blink var(--period,1s) steps(1,end) infinite}@keyframes blink{50%{opacity:.12}}.led.pulse{animation:pulse var(--period,1s) ease-in-out infinite}@keyframes pulse{50%{opacity:.28;filter:brightness(.65)}}.env{font-weight:700;font-size:17px}.meta{color:#697282;font-size:13px;margin-top:5px}.box{margin-bottom:16px}.box h2{font-size:18px;margin:0 0 14px}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;align-items:end;margin:10px 0;padding:12px;background:#f8f9fb;border-radius:8px}label{display:flex;flex-direction:column;gap:5px;color:#555e6d;font-size:13px}input,select{width:100%;padding:9px 10px;border:1px solid #cbd1db;border-radius:6px;background:white;color:#20242c;font:inherit}button.action{border:0;border-radius:6px;padding:9px 13px;background:#536dfe;color:white;font:inherit;cursor:pointer}button.remove{background:#fff0f0;color:#a42323;border:1px solid #f0caca;padding:8px 11px;border-radius:6px;cursor:pointer}.toolbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}.error{color:#a42323;min-height:20px}.hint{color:#697282;font-size:13px}@media(max-width:550px){body{margin-top:20px;padding:0 12px}.row{grid-template-columns:1fr 1fr}}
</style></head><body><h1>Environment lights</h1><nav class="tabs"><button class="tab active" data-tab="status">Status</button><button class="tab" data-tab="config">Config</button></nav>
<section id="status" class="panel active"><p class="error" id="status-error"></p><div class="grid" id="lamps"></div></section>
<section id="config" class="panel"><p class="error" id="config-error" role="alert"></p><div id="editor"></div><button class="action" id="save">Save configuration</button><span class="hint" id="saved"></span></section>
<script>
let cfg={};let st={};const $=s=>document.querySelector(s);const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tab,.panel').forEach(x=>x.classList.remove('active'));b.classList.add('active');$('#'+b.dataset.tab).classList.add('active');if(b.dataset.tab==='config')renderConfig()});
async function get(path){const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw new Error('Request failed ('+r.status+')');return r.json()}
function renderStatus(){const entries=Array.isArray(cfg.environments)?cfg.environments:[];$('#lamps').innerHTML=entries.map(e=>{const state=String(st.environment||'')===String(e.environment)?String(st.data_refresh||'idle'):'idle';const spec=cfg['status_'+state]||(state==='idle'?st.status_idle:undefined)||cfg.status_idle||{color:'yellow',intensity:'low',frequency:'continuous'};const color=String(spec.color||'yellow');const intensity=String(spec.intensity||'low').toLowerCase();const frequency=String(spec.frequency||'continuous').toLowerCase();const period=(cfg.parameters||[]).find(p=>p.frequency===frequency)?.period;const cls=intensity==='blink'?'blink':(intensity==='low'?'low':(intensity==='medium'?'medium':'high'));const anim=cls==='blink'?'blink':(frequency==='pulse'?'pulse':'');return '<article class="card"><div class="led '+cls+' '+anim+'" style="--led:'+safe(color)+';--period:'+safe(period?Number(period)+'s':(frequency==='fast'?'0.25s':frequency==='slow'?'1s':'1s'))+';background:'+safe(color)+'"></div><div><div class="env">'+safe(e.environment)+'</div><div class="meta">'+safe(state)+' · lamp '+safe(e.lamp_id)+'</div></div></article>'}).join('')}
function field(label,value,key,kind){return '<label>'+label+'<input data-key="'+safe(key)+'" data-kind="'+kind+'" value="'+safe(value??'')+'"></label>'}
function renderConfig(){let html='<div class="box"><h2>Hue connection</h2><label><span>Connect to Hue lamps</span><select id="connect"><option value="false">Disabled</option><option value="true">Enabled</option></select></label></div><div class="box"><h2>Environments</h2><div class="hint">Exactly four environments are configured.</div><div id="envs">';(cfg.environments||[]).forEach((e,i)=>{html+='<div class="row">'+field('Environment',e.environment,'env:'+i+':environment','string')+field('Lamp ID',e.lamp_id,'env:'+i+':lamp_id','number')+'</div>'});html+='</div></div><div class="box"><div class="toolbar"><h2>Statuses</h2><button class="action" id="add-status">Add status</button></div><div id="statuses">';Object.keys(cfg).filter(k=>k.startsWith('status_')).forEach(k=>{const s=cfg[k]||{};html+='<div class="row" data-status="'+safe(k)+'">'+field('Name (status_)',k.slice(7),'status:'+k+':name','string')+field('Color',s.color,'status:'+k+':color','string')+field('Intensity',s.intensity,'status:'+k+':intensity','string')+field('Frequency',s.frequency,'status:'+k+':frequency','string')+'<button class="remove" data-remove-status="'+safe(k)+'">Delete</button></div>'});html+='</div></div><div class="box"><div class="toolbar"><h2>Parameters</h2><button class="action" id="add-param">Add parameter</button></div><div id="params">';(cfg.parameters||[]).forEach((p,i)=>{html+='<div class="row" data-param="'+i+'">'+Object.entries(p).map(([k,v])=>field(k,v,'param:'+i+':'+k,typeof v==='number'?'number':'string')).join('')+'<button class="remove" data-remove-param="'+i+'">Delete</button></div>'});html+='</div></div>';$('#editor').innerHTML=html;$('#connect').value=String(!!cfg.connect_hue_lamps);
$('#add-status').onclick=()=>{let n='new_status',i=2;while(cfg['status_'+n])n='new_status_'+i++;cfg['status_'+n]={color:'yellow',intensity:'low',frequency:'continuous'};renderConfig()};$('#add-param').onclick=()=>{cfg.parameters.push({name:'',value:''});renderConfig()};document.querySelectorAll('[data-remove-status]').forEach(b=>b.onclick=()=>{delete cfg[b.dataset.removeStatus];renderConfig()});document.querySelectorAll('[data-remove-param]').forEach(b=>b.onclick=()=>{cfg.parameters.splice(Number(b.dataset.removeParam),1);renderConfig()})}
function collect(){const next=JSON.parse(JSON.stringify(cfg));next.connect_hue_lamps=$('#connect').value==='true';document.querySelectorAll('[data-key]').forEach(input=>{const [type,a,b]=input.dataset.key.split(':');let v=input.value;if(input.dataset.kind==='number')v=Number(v);if(type==='env')next.environments[Number(a)][b]=v;else if(type==='status'){if(b==='name'){const key='status_'+v;if(key!==a){next[key]=next[a];delete next[a];input.dataset.key='status:'+key+':name'}}else next[a][b]=v}else if(type==='param')next.parameters[Number(a)][b]=v});return next}
$('#save').onclick=async()=>{try{cfg=collect();const r=await fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(cfg)});const result=await r.json();if(!r.ok)throw new Error(result.error||'Unable to save');$('#config-error').textContent='';$('#saved').textContent='Saved';setTimeout(()=>$('#saved').textContent='',2500);renderStatus()}catch(e){$('#config-error').textContent=e.message}};
async function refresh(){try{[cfg,st]=await Promise.all([get('/api/config'),get('/api/status')]);renderStatus();$('#status-error').textContent=''}catch(e){$('#status-error').textContent=e.message}}refresh();setInterval(async()=>{try{st=await get('/api/status');renderStatus()}catch(e){$('#status-error').textContent=e.message}},2500);
</script></body></html>`);
  });
  server.listen(3000, '127.0.0.1', () => console.log('Status page available at http://localhost:3000'));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!baseUrl) throw new Error('This command requires HUE_USERNAME. Run "npm start -- register" first.');
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);
  const data = (await response.json()) as unknown;
  const errors = Array.isArray(data)
    ? data.filter((item) => typeof item === 'object' && item !== null && 'error' in item)
    : [];
  if (errors.length) throw new Error(JSON.stringify(errors));
  return data as T;
}

async function register(): Promise<void> {
  console.log('Press the Hue Bridge link button, then complete registration within its pairing window.');
  const response = await fetch(`http://${bridgeIp}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ devicetype: 'hue-typescript-app#local' }),
  });
  if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);
  const result = (await response.json()) as Array<{ success?: { username?: string }; error?: { description?: string } }>;
  const registeredUsername = result[0]?.success?.username;
  if (!registeredUsername) {
    throw new Error(result[0]?.error?.description ?? 'Bridge did not return an app username. Press the link button and try again.');
  }

  let contents = '';
  try {
    contents = readFileSync('.env', 'utf8');
  } catch {
    // Create .env if it does not exist yet.
  }
  const lines = contents.split(/\r?\n/).filter((line) => !/^\s*HUE_USERNAME\s*=/.test(line));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  lines.push(`HUE_USERNAME=${registeredUsername}`);
  writeFileSync('.env', `${lines.join('\n')}\n`, 'utf8');
  console.log('App registered. HUE_USERNAME has been saved in .env.');
}

async function getLights(): Promise<Record<string, Light>> {
  return request<Record<string, Light>>('/lights');
}

function usage(): never {
  console.log(`Hue light controller

Usage:
  npm start -- list
  npm start -- register
  npm start -- on <id|name|all>
  npm start -- off <id|name|all>
  npm start -- brightness <id|name|all> <1-254>

Names can be quoted, for example: npm start -- off "Current Status Light"`);
  process.exit(0);
}

async function main(): Promise<void> {
  const [action, target, value] = process.argv.slice(2);
  if (!action) return startStatusServer();
  if (action === 'help' || action === '--help') usage();
  if (config.connect_hue_lamps !== true) {
    throw new Error('Hue connection is disabled. Set connect_hue_lamps to true in config.json to use Hue commands.');
  }
  if (!bridgeIp) throw new Error('Set HUE_BRIDGE_IP in .env or the environment.');
  if (action === 'register') return register();
  const lights = await getLights();

  if (action === 'list') {
    for (const [id, light] of Object.entries(lights)) {
      console.log(`${id}\t${light.name}\t${light.state.reachable ? (light.state.on ? 'on' : 'off') : 'unreachable'}${light.state.bri ? `\tbrightness ${light.state.bri}` : ''}`);
    }
    return;
  }

  if (!['on', 'off', 'brightness'].includes(action)) usage();
  if (!target) usage();
  const matches = target.toLowerCase() === 'all'
    ? Object.entries(lights)
    : Object.entries(lights).filter(([id, light]) => id === target || light.name.toLowerCase() === target.toLowerCase());
  if (matches.length === 0) throw new Error(`No light matches "${target}". Run the list command.`);

  let state: Record<string, boolean | number>;
  if (action === 'brightness') {
    const brightness = Number(value);
    if (!Number.isInteger(brightness) || brightness < 1 || brightness > 254) {
      throw new Error('Brightness must be a whole number from 1 to 254.');
    }
    state = { on: true, bri: brightness };
  } else {
    state = { on: action === 'on' };
  }

  for (const [id, light] of matches) {
    await request(`/lights/${id}/state`, { method: 'PUT', body: JSON.stringify(state) });
    console.log(`${light.name}: ${action === 'brightness' ? `brightness set to ${value}` : action}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
