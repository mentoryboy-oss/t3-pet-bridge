<p align="center"><img src="assets/banner.svg" alt="T3 Pet Bridge — a little companion for your agent swarm" width="100%"></p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-EA985A?style=flat-square" alt="MIT">
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-303949?style=flat-square" alt="Windows">
  <img src="https://img.shields.io/badge/Node-22.13%2B-80CBB3?style=flat-square" alt="Node">
  <img src="https://img.shields.io/badge/T3%20Code-0.1.18-303949?style=flat-square" alt="T3 Code 0.1.18">
  <img src="https://img.shields.io/badge/status-experimental-EA985A?style=flat-square" alt="experimental">
</p>

<h3 align="center">Know what your coding agents are doing without watching every chat.</h3>

**T3 Pet Bridge** is a small, independent Windows adapter that lets the excellent [Antigravity Pet](https://github.com/Wlaeg/antigravity-pet) reflect the status of agents running inside T3 Code. It is not a replacement pet, a T3 plugin, or a fork of the original application.

## What it does

| Agent state | Pet state |
| --- | --- |
| Codex, Gemini, OpenCode working | Running |
| Runtime approval or input pending | Needs input |
| Completed | Ready |
| Error | Blocked |
| Cancelled or interrupted | Idle |

A queued follow-up does not hide an active turn. The bridge polls only local status metadata, does not call an LLM, and does not transmit prompts, code, credentials or logs.

<p align="center"><img src="assets/architecture.svg" alt="Read-only local T3 database to Bridge to Antigravity Pet over loopback" width="100%"></p>

## Quick start · Windows

1. Install and launch the original **[Antigravity Pet](https://github.com/Wlaeg/antigravity-pet)** using its official instructions. T3 Code must also be running. Do not run two separate status bridges at the same time.
2. Install Node.js 22.13+ (Node 24 LTS recommended).
3. Clone this repository or download its source ZIP. Open PowerShell in its directory.

```powershell
node src/observer.mjs --check
node src/observer.mjs
```

The check reports the database and local pet connection, plus aggregate states. The second command runs the bridge in the foreground. Ctrl+C stops it. No administrator rights, dependencies, installation hooks, or automatic startup are required.

For a custom T3 data directory or pet port:

```powershell
$env:T3_STATE_DB = "$env:USERPROFILE\.t3\userdata\statev2.sqlite"
$env:PET_PORT = "47821"
node src/observer.mjs
```

## Privacy and compatibility

- Database is opened read-only; only run IDs, thread IDs, provider, state and pending status are selected.
- Pet events are sent exclusively to the IPv4 loopback address, default port 47821.
- No telemetry, API keys, model requests, cloud service, or external server.
- T3 Code **0.1.18** database schema and Antigravity Pet local API are the initial compatibility target. Internal schemas may change; unsupported versions are not claimed.
- This is a status-only bridge. It does not approve commands, send prompts, or manage agents.
- Original pet animations and UI belong to the upstream project and are **not distributed here**.

## Development

```powershell
npm test
```

Tests use synthetic, in-memory SQLite data, not a real user's history. Run the bridge against a disposable test instance before changing the schema or behavior.

## Credit and license

The original application, artwork, and desktop overlay are [Antigravity Pet](https://github.com/Wlaeg/antigravity-pet) by Wlaeg and its contributors ([MIT license](https://github.com/Wlaeg/antigravity-pet/blob/main/LICENSE)). This independent bridge is released under [MIT](LICENSE); see [credits](NOTICE.md). No upstream binary, sprite, or logo is bundled. Not affiliated with or endorsed by the upstream projects.

Contributions and reproducible bug reports are welcome. Never paste your T3 database, credentials, or private logs into an issue.
