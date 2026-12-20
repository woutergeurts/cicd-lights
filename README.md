# Hue bridge CLI

A small TypeScript command line app for the four lights on the Hue Bridge at `10.69.69.186`.

## Setup

The bridge address and registered API username are in the local `.env` file. `.env` is ignored by Git because the username grants control of the lights. Install the development tools with `npm install`.

## Commands

```sh
npm start -- list
npm start -- on all
npm start -- off "Current Status Light"
npm start -- brightness "Dataroom Status Light" 120
```

You can select a light by its numeric ID (`1` to `4`), its exact name, or `all`. Brightness uses Hue's 1–254 scale. The bridge and computer running the app need to be on the same network.
