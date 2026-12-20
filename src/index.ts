import { readFileSync } from 'node:fs';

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
const bridgeIp = process.env.HUE_BRIDGE_IP;
const username = process.env.HUE_USERNAME;
if (!bridgeIp || !username) {
  console.error('Set HUE_BRIDGE_IP and HUE_USERNAME in .env or the environment.');
  process.exit(1);
}
const baseUrl = `http://${bridgeIp}/api/${username}`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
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

async function getLights(): Promise<Record<string, Light>> {
  return request<Record<string, Light>>('/lights');
}

function usage(): never {
  console.log(`Hue light controller

Usage:
  npm start -- list
  npm start -- on <id|name|all>
  npm start -- off <id|name|all>
  npm start -- brightness <id|name|all> <1-254>

Names can be quoted, for example: npm start -- off "Current Status Light"`);
  process.exit(0);
}

async function main(): Promise<void> {
  const [action, target, value] = process.argv.slice(2);
  if (!action || action === 'help' || action === '--help') usage();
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
