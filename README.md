# Hue bridge CLI

A small TypeScript command line app for the four lights on the Hue Bridge at `10.69.69.186`.

## Setup

The bridge address and registered API username are in the local `.env` file. `.env` is ignored by Git because the username grants control of the lights. Install the development tools with `npm install`.

## Register the app with a bridge

To register this app with a Hue Bridge, the computer running the commands must be on the same network as the bridge:

1. Set `HUE_BRIDGE_IP` in `.env` (or provide it as an environment variable).
2. Run:

   ```sh
   npm start -- register
   ```

3. When prompted, press the bridge's physical link button. The command saves the returned app username as `HUE_USERNAME` in `.env`.

The bridge returns an error if its link button was not pressed recently. Press it again and rerun the command. Keep the username private; it authorizes control of the bridge's lights.

## Commands

Run the process without arguments to start the status page at [http://localhost:3000](http://localhost:3000). It reads `status.json` when the page loads and refreshes the displayed values every five seconds. The initial status is `environment: TC` and `data_refresh: running`.

Hue lamp access is disabled by default in `config.json`:

```json
{
  "connect_hue_lamps": false
}
```

With this setting, starting the status page does not contact the Hue Bridge, and Hue commands are disabled. Set `connect_hue_lamps` to `true` to enable the Hue CLI commands below.

```sh
npm start
npm start -- list
npm start -- on all
npm start -- off "Current Status Light"
npm start -- brightness "Dataroom Status Light" 120
```

You can select a light by its numeric ID (`1` to `4`), its exact name, or `all`. Brightness uses Hue's 1–254 scale. The bridge and computer running the app need to be on the same network.
