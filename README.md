# Hue environment lights

A TypeScript app that shows the status of four environments and can mirror those statuses to Hue lamps.

## Setup

Install dependencies:

```sh
npm install
```

The app reads `config.json` and `status.json` from the project directory. Keep Hue credentials in `.env`, which is ignored by Git:

```dotenv
HUE_BRIDGE_IP=your-bridge-ip
HUE_USERNAME=your-registered-username
```

## Start the status page

Run without arguments and open [http://localhost:3000](http://localhost:3000):

```sh
npm start
```

The Status tab shows one card for every environment in `config.json`. Each card has its own status selector. Changing a selector updates that environment in `status.json`; edits made to the file are picked up by the page on its regular refresh.

`status.json` stores all lamp statuses together:

```json
{
  "status_lights": [
    { "environment": "CICD", "status": "idle" },
    { "environment": "TC", "status": "running" },
    { "environment": "ACC", "status": "idle" },
    { "environment": "PRD", "status": "alert" }
  ]
}
```

The environment names must match `config.json`. Available statuses come from the `status_*` entries in that config, plus `idle`. If `status.json` is missing or cannot be read as valid JSON, the app repairs it with every configured environment set to `idle` (or restores the last valid status held by the running app).

## Configure statuses and lamps

The Config tab edits `config.json`. It controls the four environment names and lamp IDs, Hue connection, log level, intensity ranges, intensity and frequency choices, and each named status's color, intensity, and frequency. The Frequency section sets a 0–2 second change period for every frequency value; 0 means the intensity stays constant. Lamp IDs are fixed to 1 through 4.

Hue communication is disabled when `connect_hue_lamps` is `false`. With it enabled, the app periodically applies each environment's selected status to its corresponding lamp. Other environments stay independent, so each lamp can display a different status.

Set `log_level` to `debug` in the Config tab (or directly in `config.json`) to print Hue Bridge requests and responses to standard output. The default `normal` level does not print protocol traffic. Bridge usernames are redacted from debug output.

## Hue Bridge registration and CLI

The computer must be on the same network as the bridge. Set `HUE_BRIDGE_IP`, press the bridge's link button, and register:

```sh
npm start -- register
```

The returned username is saved as `HUE_USERNAME` in `.env`. Keep it private. Hue CLI commands require `connect_hue_lamps` to be `true` in `config.json`:

```sh
npm start -- list
npm start -- on all
npm start -- off "Current Status Light"
npm start -- brightness "Dataroom Status Light" 120
```

Select a light by its numeric ID, exact name, or `all`. Brightness is an integer from 1 to 254.

## Development

Check TypeScript types with:

```sh
npm run typecheck
```
