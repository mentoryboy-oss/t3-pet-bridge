<p align="center"><img src="assets/banner.svg" alt="T3 Pet Bridge" width="100%"></p>

<p align="center">
  <a href="https://github.com/mentoryboy-oss/t3-pet-bridge/releases/tag/v0.1.1"><img src="https://img.shields.io/badge/download-Windows%20x64-EA985A?style=for-the-badge" alt="Download"></a>
  <img src="https://img.shields.io/badge/license-MIT-EA985A?style=flat-square" alt="MIT">
  <img src="https://img.shields.io/badge/T3%20Code-0.1.18-303949?style=flat-square" alt="T3 Code 0.1.18">
  <img src="https://img.shields.io/badge/status-preview-EA985A?style=flat-square" alt="preview">
</p>

<h3 align="center">One desktop companion for Codex, Gemini, and OpenCode.</h3>

**T3 Pet Bridge** brings your T3 Code agents to a lively native Windows desktop pet. It builds on the excellent [Antigravity Pet](https://github.com/Wlaeg/antigravity-pet) by Wlaeg and its contributors; our integration adds T3 status awareness and universal quick dispatch.

## 🚀 Download & run

**[Download the Windows x64 portable ZIP](https://github.com/mentoryboy-oss/t3-pet-bridge/releases/tag/v0.1.1)**, extract it, and double-click **`Start-T3-Pet.cmd`**. Open T3 Code first; quit any existing Antigravity Pet overlay before launching.

The desktop overlay, ShadowCat and cyber-fox skins, local settings server, and Node runtime are included. No separate Antigravity installation, npm packages, or administrator access is required. The preview overlay is not code-signed; Windows may display a security warning. Only run software from a source you trust.

> Initial compatibility target: T3 Code 0.1.18 on Windows x64. This is a preview; the portable WPF interface still needs hands-on validation on additional machines.

## What it does

| Agent state | Pet state |
| --- | --- |
| Codex, Gemini, OpenCode working | Running |
| Runtime approval or input pending | Needs input |
| Completed | Ready |
| Error | Blocked |
| Cancelled or interrupted | Idle |

A queued follow-up does not hide an active turn.

**Quick actions:** right-click for Settings, double-click for Quick Dispatch. Choose a visible T3 conversation, compose a message, and click Send. The bridge distinguishes queued from started delivery. Open Chat uses a verified T3 link. Commands are handled by T3, not by a specific model provider. A pet is not an approval bypass.

<p align="center"><img src="assets/architecture.svg" alt="Read-only local T3 database to Bridge to Antigravity Pet over loopback" width="100%"></p>

## Privacy & compatibility

- The status observer selects only run/thread IDs, provider, state and pending status from the read-only local T3 database. It never writes to that database.
- Status events go only to the loopback pet API; no telemetry or model calls in this bridge.
- Quick Dispatch calls the installed T3 CLI only after you explicitly choose a target and send a message. The text is sent via stdin, not shell syntax.
- The original overlay and settings panel retain upstream features, including optional network-backed community actions. The portable adaptation disables upstream self-updates; update by downloading this project's releases.
- Defaults avoid automatic startup. Use one overlay at a time; the existing and portable pet share the standard loopback status port.
- The source repository contains the adapter and a patch against a pinned upstream commit, not a copied upstream repository.

## Use only the adapter

If you already use the original Antigravity Pet, you can use the status bridge alone with Node 22.13+:

```powershell
node src/observer.mjs --check
node src/observer.mjs
```

This does not update the original overlay's Quick Dispatch or settings. Use the portable release for the adapted UI. For custom paths, set `T3_STATE_DB` or `PET_PORT`; these are local environment variables. Ctrl+C stops the foreground observer.

## Build & test

```powershell
npm test
```

Tests use synthetic in-memory SQLite and validate T3-only thread IDs and dispatch responses. Windows Node 22/24 CI is configured. The portable package is built from upstream commit `8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d` with the [reviewable patch](patches/upstream-t3.patch). See [BUILD.md](BUILD.md) and [release notes](CHANGELOG.md).

## Credit & license

The original overlay, settings panel, and original pet sprites are **[Antigravity Pet](https://github.com/Wlaeg/antigravity-pet)** by Wlaeg and its contributors. The upstream [MIT license](licenses/AntigravityPet.LICENSE) is preserved. The adapter is [MIT](LICENSE); bundled Node.js is distributed with its full version-specific license in the release. See [NOTICE](NOTICE.md).

This independent integration is not endorsed by either upstream project. The banner and architecture diagram were created for T3 Pet Bridge. The original art in the portable distribution remains credited to upstream.

Contributions and reproducible bug reports are welcome. Never paste your T3 database, credentials, or private logs into an issue.
