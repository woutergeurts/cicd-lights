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
type AppConfig = Record<string, unknown> & { connect_hue_lamps?: boolean; log_level?: 'normal' | 'debug' };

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
    const logLevel = (config as Record<string, unknown>).log_level;
    if (logLevel !== undefined && logLevel !== 'normal' && logLevel !== 'debug') throw new Error('config.json log_level must be normal or debug.');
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
let hueSyncError: string | null = null;

function logHue(message: string, details?: unknown): void {
  if (loadConfig().log_level !== 'debug') return;
  console.log(`[hue] ${message}${details === undefined ? '' : ` ${typeof details === 'string' ? details : JSON.stringify(details)}`}`);
}

function safeBridgeUrl(value: string): string {
  return value.replace(/\/api\/[^/]+(?=\/|$)/, '/api/[redacted]');
}

function safeResponseText(value: string): string {
  return value.replace(/("username"\s*:\s*")[^"]+("?)/g, '$1[redacted]$2');
}

function defaultStatus(appConfig: Record<string, unknown>): Record<string, unknown> {
  const environments = Array.isArray(appConfig.environments) ? appConfig.environments as Array<{ environment?: unknown }> : [];
  return { status_lights: environments.map((entry) => ({ environment: String(entry.environment ?? ''), status: 'idle' })) };
}

let lastKnownStatus: Record<string, unknown> | null = null;
function statusMap(status: Record<string, unknown>): Record<string, unknown> {
  const lights = Array.isArray(status.status_lights) ? status.status_lights as Array<{ environment?: unknown; status?: unknown }> : [];
  return Object.fromEntries(lights.map((light) => [String(light.environment ?? ''), light.status]));
}
function writeStatus(status: Record<string, unknown>): void {
  writeFileSync('status.json', `${JSON.stringify(status, null, 2)}\n`, 'utf8');
  lastKnownStatus = status;
}
function readStatus(appConfig: Record<string, unknown>): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync('status.json', 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('status.json must contain an object.');
    const environments = Array.isArray(appConfig.environments) ? appConfig.environments as Array<{ environment?: unknown }> : [];
    const statuses = Object.keys(appConfig).filter((key) => key.startsWith('status_')).map((key) => key.slice(7));
    const source = parsed as Record<string, unknown>;
    const sourceMap = Array.isArray(source.status_lights) ? statusMap(source) : (source.environment ? { [String(source.environment)]: source.data_refresh } : {});
    const statusLights = environments.map((entry) => {
      const name = String(entry.environment ?? '');
      const value = sourceMap[name] ?? 'idle';
      if (value !== 'idle' && !statuses.includes(String(value))) throw new Error(`Invalid status for ${name}.`);
      return { environment: name, status: value };
    });
    const status = { status_lights: statusLights };
    if (JSON.stringify(status) !== JSON.stringify(source)) writeFileSync('status.json', `${JSON.stringify(status, null, 2)}\n`, 'utf8');
    lastKnownStatus = status;
    return status;
  } catch (error) {
    const environments = Array.isArray(appConfig.environments) ? appConfig.environments as Array<{ environment?: unknown }> : [];
    const validStatuses = Object.keys(appConfig).filter((key) => key.startsWith('status_')).map((key) => key.slice(7));
    const cachedMap = lastKnownStatus ? statusMap(lastKnownStatus) : {};
    const cachedIsValid = lastKnownStatus && environments.every((entry) => {
      const value = cachedMap[String(entry.environment ?? '')];
      return value === 'idle' || validStatuses.includes(String(value));
    });
    const status = cachedIsValid ? { ...lastKnownStatus } : defaultStatus(appConfig);
    writeFileSync('status.json', `${JSON.stringify(status, null, 2)}\n`, 'utf8');
    lastKnownStatus = status;
    return status;
  }
}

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
          if (typeof next.parameters !== 'object' || next.parameters === null || Array.isArray(next.parameters)) throw new Error('Parameters must be an object.');
          const parameterValues = next.parameters as Record<string, unknown>;
          if (!Array.isArray(parameterValues.intensity) || !Array.isArray(parameterValues.frequency)) throw new Error('Intensity and frequency values are required.');
          const intensityRanges = next.intensity_ranges as Record<string, { min?: unknown; max?: unknown }>;
          if (!intensityRanges || typeof intensityRanges !== 'object') throw new Error('Intensity ranges are required.');
          for (const intensity of parameterValues.intensity as string[]) {
            const range = intensityRanges[intensity];
            if (!range || typeof range.min !== 'number' || typeof range.max !== 'number' || !Number.isInteger(range.min) || !Number.isInteger(range.max) || range.min < 1 || range.max > 254 || range.min > range.max) throw new Error(`Intensity range for ${intensity} must be between 1 and 254, with minimum no greater than maximum.`);
          }
          if (next.environments.some((environment, index) => typeof environment !== 'object' || environment === null || (environment as Record<string, unknown>).lamp_id !== index + 1)) throw new Error('Lamp IDs are fixed to 1, 2, 3, and 4.');
          for (const name of ['intensity', 'frequency']) {
            const values = parameterValues[name] as unknown[];
            if (values.length === 0 || values.some((value) => typeof value !== 'string' || value.trim() === '')) throw new Error(`${name} must have at least one non-empty value.`);
          }
          const frequencyPeriods = next.frequency_periods as Record<string, unknown> | undefined;
          if (frequencyPeriods !== undefined && (typeof frequencyPeriods !== 'object' || frequencyPeriods === null || Array.isArray(frequencyPeriods))) throw new Error('Frequency periods must be an object.');
          for (const frequency of parameterValues.frequency as string[]) {
            const period = frequencyPeriods?.[frequency];
            if (period !== undefined && (typeof period !== 'number' || period < 0 || period > 2)) throw new Error(`Frequency period for ${frequency} must be between 0 and 2 seconds.`);
          }
          for (const [key, value] of Object.entries(next)) {
            if (key.startsWith('status_') && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new Error(`Invalid status: ${key}`);
          }
          if (next.log_level !== undefined && next.log_level !== 'normal' && next.log_level !== 'debug') throw new Error('Log level must be normal or debug.');
          writeFileSync('config.json', `${JSON.stringify(next, null, 2)}\n`, 'utf8');
          try {
            const status = readStatus(next);
            const idle = status.status_idle as Record<string, unknown> | undefined;
            if (idle) {
              if (!(parameterValues.intensity as string[]).includes(String(idle.intensity))) idle.intensity = (parameterValues.intensity as string[])[0];
              if (!(parameterValues.frequency as string[]).includes(String(idle.frequency))) idle.frequency = (parameterValues.frequency as string[])[0];
              writeFileSync('status.json', `${JSON.stringify(status, null, 2)}\n`, 'utf8');
            }
          } catch { /* status.json remains optional for config editing */ }
          void syncHueLamps();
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
      if (request.method === 'PUT') {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => { body += chunk; });
        request.on('end', () => {
          try {
            const update = JSON.parse(body) as { environment?: unknown; data_refresh?: unknown };
            const appConfig = JSON.parse(readFileSync('config.json', 'utf8')) as Record<string, unknown>;
            const environments = appConfig.environments as Array<{ environment: string }>;
            const validStatuses = Object.keys(appConfig).filter((key) => key.startsWith('status_')).map((key) => key.slice(7));
            if (!environments.some((entry) => entry.environment === update.environment)) throw new Error('Choose one of the configured environments.');
            if (update.data_refresh !== 'idle' && !validStatuses.includes(String(update.data_refresh))) throw new Error('Choose one of the configured statuses.');
            const status = readStatus(appConfig);
            const lights = (status.status_lights as Array<{ environment: string; status: unknown }>).map((light) => light.environment === update.environment ? { ...light, status: update.data_refresh } : light);
            writeStatus({ status_lights: lights });
            void syncHueLamps();
            response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ saved: true }));
          } catch (error) {
            response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid status' }));
          }
        });
        return;
      }
      try {
        const status = readStatus(loadConfig());
        status.hue_error = hueSyncError;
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
:root{font:15px system-ui,sans-serif;color:#20242c;background:#f3f5f8}*{box-sizing:border-box}body{max-width:1100px;margin:32px auto;padding:0 20px}h1{font-size:26px;margin:0 0 20px}.tabs{display:flex;gap:8px;border-bottom:1px solid #d5d9e0;margin-bottom:22px}.tab{border:0;background:none;padding:12px 18px;font:inherit;cursor:pointer;color:#626a77;border-bottom:3px solid transparent}.tab.active{color:#20242c;border-color:#536dfe;font-weight:650}.panel{display:none}.panel.active{display:block}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:16px}.card,.box{background:#fff;border:1px solid #e0e4ea;border-radius:12px;padding:18px;box-shadow:0 2px 8px #19263a0a}.card{display:flex;align-items:center;gap:16px;min-height:120px}.lamp-info{flex:1;min-width:0}.led{width:48px;height:48px;border-radius:50%;background:#ddd;box-shadow:0 0 0 7px #f0f1f3,inset 0 0 7px #ffffff90;flex:none}.led.low{box-shadow:0 0 0 7px #f0f1f3,0 0 7px var(--led)}.led.medium{box-shadow:0 0 0 7px #f0f1f3,0 0 18px var(--led)}.led.high{box-shadow:0 0 0 7px #f0f1f3,0 0 28px var(--led)}.led.blink{animation:blink var(--period,1s) steps(1,end) infinite}@keyframes blink{0%,100%{filter:brightness(var(--bri-high));opacity:1}50%{filter:brightness(var(--bri-low));opacity:.16}}.led.pulse{animation:pulse var(--period,1s) ease-in-out infinite}@keyframes pulse{50%{opacity:.28;filter:brightness(.65)}}.env{font-weight:700;font-size:17px}.meta{color:#697282;font-size:13px;margin-top:5px}.status-pick{margin-top:8px}.box{margin-bottom:16px}.box h2{font-size:18px;margin:0 0 14px}.box h3{margin:0;font-size:16px}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;align-items:end;margin:10px 0;padding:12px;background:#f8f9fb;border-radius:8px}label{display:flex;flex-direction:column;gap:5px;color:#555e6d;font-size:13px}input,select{width:100%;padding:9px 10px;border:1px solid #cbd1db;border-radius:6px;background:white;color:#20242c;font:inherit}input[type=range]{padding:0;accent-color:#536dfe}button.action{border:0;border-radius:6px;padding:9px 13px;background:#536dfe;color:white;font:inherit;cursor:pointer}button.remove{background:#fff0f0;color:#a42323;border:1px solid #f0caca;padding:7px 9px;border-radius:6px;cursor:pointer}.trash{font-size:16px;line-height:1}.toolbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}.error{color:#a42323;min-height:20px}.hint{color:#697282;font-size:13px}.env-table{width:100%;border-collapse:collapse}.env-table th{text-align:left;color:#555e6d;font-weight:600;padding:8px 10px;border-bottom:1px solid #e0e4ea}.env-table td{padding:7px 10px;border-bottom:1px solid #f0f1f3}.env-table td:first-child{width:150px;font-weight:600}.parameter{padding:12px 0;border-top:1px solid #e6e9ee}.dual-row{display:grid;grid-template-columns:100px minmax(180px,1fr) 130px;gap:14px;align-items:center;margin:12px 0}.dual-control{position:relative;height:28px;display:flex;align-items:center}.dual-control .track{position:absolute;left:0;right:0;height:6px;border-radius:3px;background:linear-gradient(to right,#cdd2db var(--low-pct),#536dfe var(--low-pct),#536dfe var(--high-pct),#cdd2db var(--high-pct))}.dual-control input[type=range]{position:absolute;inset:0;height:28px;margin:0;background:transparent;appearance:none;pointer-events:none;border:0;z-index:2}.dual-control input[type=range]::-webkit-slider-thumb{appearance:none;pointer-events:auto;width:17px;height:17px;border-radius:50%;background:#536dfe;border:2px solid white;box-shadow:0 0 0 1px #536dfe;cursor:pointer}.dual-control input[type=range]::-moz-range-thumb{pointer-events:auto;width:14px;height:14px;border-radius:50%;background:#536dfe;border:2px solid white;box-shadow:0 0 0 1px #536dfe;cursor:pointer}.dual-control .low-handle{z-index:3}.range-ends,.range-values{display:flex;justify-content:space-between;color:#697282;font-size:12px}.range-values{color:#20242c;font-weight:650}.value-row{display:flex;gap:8px;align-items:center;max-width:420px;margin:8px 0}.value-row input{flex:1}.frequency-period{flex:2;min-width:180px;font-size:12px}.frequency-period input{padding:0}.status-row{grid-template-columns:1.2fr .65fr 1fr 1fr auto}@media(max-width:750px){.status-row{grid-template-columns:1fr 1fr}.dual-row{grid-template-columns:1fr}.range-values{justify-content:flex-start;gap:24px}}@media(max-width:550px){body{margin-top:20px;padding:0 12px}.row{grid-template-columns:1fr 1fr}}
</style></head><body><h1>Environment lights</h1><nav class="tabs"><button class="tab active" data-tab="status">Status</button><button class="tab" data-tab="config">Config</button></nav>
<section id="status" class="panel active"><p class="error" id="status-error"></p><div class="grid" id="lamps"></div></section>
<section id="config" class="panel"><p class="error" id="config-error" role="alert"></p><div id="editor"></div><button class="action" id="save">Save configuration</button><span class="hint" id="saved"></span></section>
<script>
let cfg={};let st={};const $=s=>document.querySelector(s);const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tab,.panel').forEach(x=>x.classList.remove('active'));b.classList.add('active');$('#'+b.dataset.tab).classList.add('active');if(b.dataset.tab==='config')renderConfig()});
async function get(path){const r=await fetch(path,{cache:'no-store'});if(!r.ok)throw new Error('Request failed ('+r.status+')');return r.json()}
function renderStatus(){const entries=Array.isArray(cfg.environments)?cfg.environments:[];const stateMap=Object.fromEntries((st.status_lights||[]).map(light=>[light.environment,light.status]));const options=[...new Set(['idle',...Object.keys(cfg).filter(k=>k.startsWith('status_')).map(k=>k.slice(7))])];$('#lamps').innerHTML=entries.map(e=>{const state=String(stateMap[e.environment]||'idle');const spec=state==='idle'?(cfg.status_idle||{color:'yellow',intensity:'low',frequency:'continuous'}):(cfg['status_'+state]||{color:'yellow',intensity:'low',frequency:'continuous'});const color=String(spec.color||'yellow');const intensity=String(spec.intensity||'low').toLowerCase();const frequency=String(spec.frequency||'continuous').toLowerCase();const cls=intensity==='blink'?'blink':(intensity==='low'?'low':(intensity==='medium'?'medium':'high'));const period=Number((cfg.frequency_periods||{})[frequency]??(frequency==='continuous'?0:.5));const anim=period>0?(cls==='blink'?'blink':(frequency==='pulse'?'pulse':'')):'';const periodCss=(period*2)+'s';const range=(cfg.intensity_ranges||{})[intensity]||{min:100,max:200};const low=Math.max(.01,Math.min(1,Number(range.min)/254));const high=Math.max(.01,Math.min(1,Number(range.max)/254));const bri=intensity==='low'?low:intensity==='high'?high:(low+high)/2;return '<article class="card"><div class="led '+cls+' '+anim+'" style="--led:'+safe(color)+';--period:'+periodCss+';--bri-low:'+low+';--bri-high:'+high+';background:'+safe(color)+';filter:brightness('+bri+')"></div><div class="lamp-info"><div class="env">'+safe(e.environment)+'</div><div class="meta">Lamp '+safe(e.lamp_id)+'</div><label class="status-pick">Status<select data-environment="'+safe(e.environment)+'">'+options.map(option=>'<option value="'+safe(option)+'" '+(option===state?'selected':'')+'>'+safe(option)+'</option>').join('')+'</select></label></div></article>'}).join('');document.querySelectorAll('.status-pick select').forEach(select=>select.onchange=async()=>{try{const result=await fetch('/api/status',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({environment:select.dataset.environment,data_refresh:select.value})});const data=await result.json();if(!result.ok)throw new Error(data.error||'Unable to update status');const light=(st.status_lights||[]).find(light=>light.environment===select.dataset.environment);if(light)light.status=select.value;$('#status-error').textContent='';renderStatus()}catch(e){$('#status-error').textContent=e.message}})}
function field(label,value,key,kind){return '<label>'+label+'<input data-key="'+safe(key)+'" data-kind="'+kind+'" value="'+safe(value??'')+'"></label>'}
function selectField(label,value,values,key){return '<label>'+label+'<select data-key="'+safe(key)+'">'+values.map(v=>'<option value="'+safe(v)+'" '+(v===value?'selected':'')+'>'+safe(v)+'</option>').join('')+'</select></label>'}
function trashButton(attrs){return '<button type="button" class="remove trash" '+attrs+' aria-label="Delete value" title="Delete">&#128465;</button>'}
function renderConfigBase(){const envs=cfg.environments||[];let html='<div class="box"><h2>Hue connection</h2><label><span>Connect to Hue lamps</span><select id="connect"><option value="false">Disabled</option><option value="true">Enabled</option></select></label><label style="margin-top:12px"><span>Log level</span><select id="log-level"><option value="normal">Normal</option><option value="debug">Debug (log all Hue requests and responses)</option></select></label></div><div class="box"><h2>Environments</h2><table class="env-table"><thead><tr><th>Lamp ID</th><th>Environment</th></tr></thead><tbody>';for(let i=0;i<4;i++){const e=envs[i]||{lamp_id:i+1,environment:''};html+='<tr><td>'+safe(i+1)+'</td><td><input data-key="env:'+i+':environment" value="'+safe(e.environment)+'" aria-label="Environment for lamp '+(i+1)+'"></td></tr>'}html+='</tbody></table></div><div class="box"><div class="toolbar"><h2>Statuses</h2><button class="action" id="add-status">Add status</button></div><div id="statuses">';Object.keys(cfg).filter(k=>k.startsWith('status_')).forEach(k=>{const s=cfg[k]||{};const colors={red:'#ff0000',green:'#008000',yellow:'#ffff00'};const color=colors[String(s.color).toLowerCase()]||s.color||'#ffff00';html+='<div class="row status-row" data-status="'+safe(k)+'">'+field('Name',k.slice(7),'status:'+k+':name','string')+'<label>Color<input type="color" data-key="status:'+safe(k)+':color" value="'+safe(color)+'"></label>'+selectField('Intensity',s.intensity||'',cfg.parameters.intensity,'status:'+k+':intensity')+selectField('Frequency',s.frequency||'',cfg.parameters.frequency,'status:'+k+':frequency')+trashButton('data-remove-status="'+safe(k)+'"')+'</div>'});html+='</div></div><div class="box"><h2>Parameters</h2><div id="params"><section class="parameter"><h3>Intensity ranges</h3><div class="hint">Hue brightness scale: 1 to 254</div>';(cfg.parameters.intensity||[]).forEach(name=>{const range=(cfg.intensity_ranges||{})[name]||{min:100,max:200};html+='<div class="dual-row" data-intensity="'+safe(name)+'"><strong>'+safe(name)+'</strong><div><div class="range-ends"><span>1</span><span>254</span></div><div class="dual-control"><div class="track"></div><input class="low-handle" type="range" min="1" max="254" value="'+safe(range.min)+'" aria-label="'+safe(name)+' low intensity"><input class="high-handle" type="range" min="1" max="254" value="'+safe(range.max)+'" aria-label="'+safe(name)+' high intensity"></div><div class="range-values"><span>Low: <output class="low-value">'+safe(range.min)+'</output></span><span>High: <output class="high-value">'+safe(range.max)+'</output></span></div></div></div>'});html+='</section>';['intensity','frequency'].forEach(name=>{html+='<section class="parameter"><div class="toolbar"><h3>'+safe(name)+'</h3><button class="action" data-add-value="'+name+'">Add value</button></div><div class="values">'+(cfg.parameters[name]||[]).map((v,i)=>'<div class="value-row"><input data-value-param="'+name+'" data-value-index="'+i+'" value="'+safe(v)+'" aria-label="'+name+' value">'+trashButton('data-remove-value="'+name+'" data-index="'+i+'"')+'</div>').join('')+'</div></section>'});html+='</div></div>';$('#editor').innerHTML=html;$('#connect').value=String(!!cfg.connect_hue_lamps);$('#log-level').value=cfg.log_level||'normal';document.querySelectorAll('.dual-row').forEach(row=>{const low=row.querySelector('.low-handle'),high=row.querySelector('.high-handle'),track=row.querySelector('.track');const update=()=>{if(Number(low.value)>Number(high.value)){if(document.activeElement===low)high.value=low.value;else low.value=high.value}const lo=Number(low.value),hi=Number(high.value);row.querySelector('.low-value').value=lo;row.querySelector('.high-value').value=hi;track.style.setProperty('--low-pct',((lo-1)/253*100)+'%');track.style.setProperty('--high-pct',((hi-1)/253*100)+'%');row.classList.toggle('equal',lo===hi);low.style.zIndex=lo===hi?'2':'3';high.style.zIndex=lo===hi?'4':'2'};low.oninput=update;high.oninput=update;update()});
$('#add-status').onclick=()=>{let n='new_status',i=2;while(cfg['status_'+n])n='new_status_'+i++;cfg['status_'+n]={color:'#ffff00',intensity:cfg.parameters.intensity[0]||'',frequency:cfg.parameters.frequency[0]||''};renderConfig()};document.querySelectorAll('[data-remove-status]').forEach(b=>b.onclick=()=>{delete cfg[b.dataset.removeStatus];renderConfig()});document.querySelectorAll('[data-add-value]').forEach(b=>b.onclick=()=>{const p=b.dataset.addValue;let value='new_value',i=2;while(cfg.parameters[p].includes(value))value='new_value_'+i++;cfg.parameters[p].push(value);if(p==='intensity'){cfg.intensity_ranges=cfg.intensity_ranges||{};cfg.intensity_ranges[value]={min:100,max:200}}renderConfig()});document.querySelectorAll('[data-remove-value]').forEach(b=>b.onclick=()=>{const p=b.dataset.removeValue,i=Number(b.dataset.index);if(cfg.parameters[p].length<=1)return;const removed=cfg.parameters[p].splice(i,1)[0],fallback=cfg.parameters[p][0];Object.keys(cfg).filter(k=>k.startsWith('status_')).forEach(k=>{if(cfg[k][p]===removed)cfg[k][p]=fallback});if(p==='intensity'){delete cfg.intensity_ranges[removed];if(st.status_idle?.intensity===removed)st.status_idle.intensity=fallback}renderConfig()})}
function renderConfig(){renderConfigBase();const sections=[...document.querySelectorAll('#params .parameter')];const rangePanel=sections.find(section=>section.querySelector('h3')?.textContent==='Intensity ranges');const intensityPanel=sections.find(section=>section.querySelector('h3')?.textContent==='intensity');if(rangePanel&&intensityPanel){const heading=rangePanel.querySelector('h3');heading.textContent='Intensity';const toolbar=intensityPanel.querySelector('.toolbar');const addButton=toolbar?.querySelector('[data-add-value]');const values=intensityPanel.querySelector('.values');const titleBar=document.createElement('div');titleBar.className='toolbar';titleBar.append(heading);if(addButton)titleBar.append(addButton);rangePanel.prepend(titleBar);if(values)rangePanel.append(values);intensityPanel.remove();rangePanel.querySelectorAll('.dual-row').forEach(slider=>{const valueRow=[...rangePanel.querySelectorAll('.value-row')].find(row=>row.querySelector('input')?.value===slider.dataset.intensity);const deleteButton=valueRow?.querySelector('[data-remove-value]');if(deleteButton)slider.append(deleteButton)});values?.remove();rangePanel.querySelectorAll('.dual-row').forEach(slider=>{const label=slider.querySelector('strong');if(label){const input=document.createElement('input');input.className='intensity-name';input.value=slider.dataset.intensity;input.setAttribute('aria-label','Intensity name');label.replaceWith(input)}})}const frequencySection=sections.find(section=>section.querySelector('h3')?.textContent==='frequency');frequencySection?.querySelectorAll('.value-row').forEach(row=>{const name=row.querySelector('input[data-value-param="frequency"]')?.value||'';const period=(cfg.frequency_periods||{})[name]??(name==='continuous'?0:0.5);const control=document.createElement('label');control.className='frequency-period';control.innerHTML='Change every <output>'+Number(period).toFixed(1)+'</output> s<input type="range" min="0" max="2" step="0.1" value="'+Number(period)+'">';const slider=control.querySelector('input');const output=control.querySelector('output');slider.oninput=()=>output.value=Number(slider.value).toFixed(1);row.insertBefore(control,row.querySelector('[data-remove-value]'))})}function collect(){
const next=JSON.parse(JSON.stringify(cfg));next.connect_hue_lamps=$('#connect').value==='true';next.log_level=$('#log-level').value;
const valueMaps={};
['intensity','frequency'].forEach(parameter=>{const oldValues=cfg.parameters[parameter];const inputs=parameter==='intensity'?[...document.querySelectorAll('.dual-row')].map(row=>({value:row.querySelector('.intensity-name').value})): [...document.querySelectorAll('[data-value-param="'+parameter+'"]')];const newValues=inputs.map(input=>input.value.trim());if((parameter==='intensity'||parameter==='frequency')&&(newValues.some(value=>!value)||new Set(newValues).size!==newValues.length))throw new Error(parameter+' names must be non-empty and unique.');valueMaps[parameter]=new Map(oldValues.map((value,index)=>[value,newValues[index]]));next.parameters[parameter]=newValues});
next.frequency_periods={};document.querySelectorAll('#params .parameter h3').forEach(heading=>{if(heading.textContent==='frequency'){heading.closest('.parameter').querySelectorAll('.value-row').forEach(row=>{const name=row.querySelector('input[data-value-param="frequency"]')?.value.trim();const periodInput=row.querySelector('.frequency-period input');if(name&&periodInput)next.frequency_periods[name]=Number(periodInput.value)})}});
next.intensity_ranges={};document.querySelectorAll('.dual-row').forEach(row=>{const oldName=row.dataset.intensity;const newName=valueMaps.intensity.get(oldName)||oldName;next.intensity_ranges[newName]={min:Number(row.querySelector('.low-handle').value),max:Number(row.querySelector('.high-handle').value)}});
document.querySelectorAll('.env-table tbody tr').forEach((row,i)=>{next.environments[i].environment=row.querySelector('input').value});
document.querySelectorAll('.status-row').forEach(row=>{const oldKey=row.dataset.status;const nameInput=row.querySelector('input[data-key$=":name"]');const colorInput=row.querySelector('input[type=color]');const intensityInput=row.querySelector('select[data-key$=":intensity"]');const frequencyInput=row.querySelector('select[data-key$=":frequency"]');const name=nameInput.value.trim().replace(/^status_/,'');const newKey='status_'+name;if(!name)throw new Error('Status names cannot be empty.');if(newKey!==oldKey&&next[newKey])throw new Error('Each status name must be unique.');const value={color:colorInput.value,intensity:valueMaps.intensity.get(intensityInput.value)||intensityInput.value,frequency:valueMaps.frequency.get(frequencyInput.value)||frequencyInput.value};delete next[oldKey];next[newKey]=value});return next}
$('#save').onclick=async()=>{try{cfg=collect();const r=await fetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(cfg)});const result=await r.json();if(!r.ok)throw new Error(result.error||'Unable to save');$('#config-error').textContent='';$('#saved').textContent='Saved';setTimeout(()=>$('#saved').textContent='',2500);renderStatus()}catch(e){$('#config-error').textContent=e.message}};
async function refresh(){try{[cfg,st]=await Promise.all([get('/api/config'),get('/api/status')]);renderStatus();$('#status-error').textContent=st.hue_error?'Hue connection: '+st.hue_error:''}catch(e){$('#status-error').textContent=e.message}}refresh();setInterval(async()=>{try{st=await get('/api/status');renderStatus();$('#status-error').textContent=st.hue_error?'Hue connection: '+st.hue_error:''}catch(e){$('#status-error').textContent=e.message}},2500);
</script></body></html>`);
  });
  server.listen(3000, '127.0.0.1', () => {
    console.log('Status page available at http://localhost:3000');
    void syncHueLamps();
    setInterval(() => { void syncHueLamps(); }, 100);
  });
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!baseUrl) throw new Error('This command requires HUE_USERNAME. Run "npm start -- register" first.');
  const url = `${baseUrl}${path}`;
  logHue(`request ${init?.method || 'GET'} ${safeBridgeUrl(url)}`, init?.body);
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const responseText = await response.text();
  logHue(`response ${response.status}`, safeResponseText(responseText));
  if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);
  const data = JSON.parse(responseText) as unknown;
  const errors = Array.isArray(data)
    ? data.filter((item) => typeof item === 'object' && item !== null && 'error' in item)
    : [];
  if (errors.length) throw new Error(JSON.stringify(errors));
  return data as T;
}

const lastHueState = new Map<string, string>();
const lastHueAttempt = new Map<string, number>();
let hueSyncing = false;

function colorToXy(value: unknown): [number, number] {
  const named: Record<string, string> = { red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', cyan: '#00ffff', white: '#ffffff' };
  let hex = String(value || 'yellow').toLowerCase();
  if (named[hex]) hex = named[hex];
  if (/^#[0-9a-f]{3}$/.test(hex)) hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  if (!/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`Unsupported Hue color: ${String(value)}`);
  const channel = (offset: number): number => {
    const raw = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return raw <= 0.04045 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4;
  };
  const r = channel(1), g = channel(3), b = channel(5);
  const x = r * 0.664511 + g * 0.154324 + b * 0.162028;
  const y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  const z = r * 0.000088 + g * 0.072310 + b * 0.986039;
  const sum = x + y + z;
  return sum === 0 ? [0.3127, 0.329] : [Number((x / sum).toFixed(4)), Number((y / sum).toFixed(4))];
}

async function syncHueLamps(): Promise<void> {
  if (hueSyncing) return;
  hueSyncing = true;
  try {
    const appConfig = loadConfig();
    if (appConfig.connect_hue_lamps !== true) {
      lastHueState.clear();
      lastHueAttempt.clear();
      hueSyncError = null;
      return;
    }
    if (!bridgeIp) throw new Error('Set HUE_BRIDGE_IP in .env or the environment.');
    if (!username || !baseUrl) throw new Error('Register the app with the Hue Bridge and set HUE_USERNAME in .env.');
    const status = readStatus(appConfig);
    const environments = appConfig.environments as Array<{ environment: string; lamp_id: number | string }>;
    const ranges = (appConfig.intensity_ranges || {}) as Record<string, { min: number; max: number }>;
    let firstError: string | null = null;
    for (const environment of environments) {
      const statusName = String(statusMap(status)[String(environment.environment)] || 'idle');
      const statusConfig = (statusName === 'idle' ? status.status_idle : appConfig[`status_${statusName}`]) as Record<string, unknown> | undefined;
      const spec = statusConfig || (status.status_idle as Record<string, unknown> | undefined) || (appConfig.status_idle as Record<string, unknown> | undefined) || { color: 'yellow', intensity: 'low', frequency: 'continuous' };
      const intensity = String(spec.intensity || 'low').toLowerCase();
      const frequency = String(spec.frequency || 'continuous').toLowerCase();
      const range = ranges[intensity] || { min: 100, max: 200 };
      const low = Math.max(1, Math.min(254, Math.round(Number(range.min))));
      const high = Math.max(low, Math.min(254, Math.round(Number(range.max))));
      const frequencyPeriods = (appConfig.frequency_periods || {}) as Record<string, number>;
      const periodSeconds = Math.max(0, Math.min(2, Number(frequencyPeriods[frequency] ?? 0.5)));
      const blinking = intensity === 'blink' && periodSeconds > 0;
      const phase = blinking ? Math.floor(Date.now() / (periodSeconds * 1000)) % 2 : 0;
      const brightness = blinking ? (phase ? high : low) : intensity === 'low' ? low : intensity === 'high' ? high : Math.round((low + high) / 2);
      const [x, y] = colorToXy(spec.color);
      const payload = { on: true, bri: brightness, xy: [x, y], transitiontime: 0 };
      const id = String(environment.lamp_id);
      const stateKey = JSON.stringify(payload);
      const attempted = lastHueAttempt.get(id) || 0;
      const previousState = lastHueState.get(id);
      if ((previousState === stateKey && Date.now() - attempted < 30000) || (previousState?.startsWith('failed:') && Date.now() - attempted < 2000)) continue;
      lastHueAttempt.set(id, Date.now());
      try {
        await request(`/lights/${encodeURIComponent(id)}/state`, { method: 'PUT', body: JSON.stringify(payload) });
        lastHueState.set(id, stateKey);
      } catch (error) {
        lastHueState.set(id, `failed:${stateKey}`);
        firstError ||= `Lamp ${id}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    hueSyncError = firstError;
  } catch (error) {
    hueSyncError = error instanceof Error ? error.message : String(error);
  } finally {
    hueSyncing = false;
  }
}

async function register(): Promise<void> {
  console.log('Press the Hue Bridge link button, then complete registration within its pairing window.');
  const registerUrl = `http://${bridgeIp}/api`;
  const registerBody = JSON.stringify({ devicetype: 'hue-typescript-app#local' });
  logHue('request POST ' + safeBridgeUrl(registerUrl), registerBody);
  const response = await fetch(registerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: registerBody,
  });
  const responseText = await response.text();
  logHue(`response ${response.status}`, safeResponseText(responseText));
  if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);
  const result = JSON.parse(responseText) as Array<{ success?: { username?: string }; error?: { description?: string } }>;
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
