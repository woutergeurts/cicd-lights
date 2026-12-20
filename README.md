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

```sh
npm start -- list
npm start -- on all
npm start -- off "Current Status Light"
npm start -- brightness "Dataroom Status Light" 120
```

You can select a light by its numeric ID (`1` to `4`), its exact name, or `all`. Brightness uses Hue's 1–254 scale. The bridge and computer running the app need to be on the same network.
