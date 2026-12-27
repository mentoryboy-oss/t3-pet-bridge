<p align="center"><img src="assets/banner.svg" alt="T3 Pet Bridge" width="100%"></p>

<p align="center">
  <a href="https://github.com/mentoryboy-oss/t3-pet-bridge/releases/download/v0.1.2/T3-Pet-Bridge-Windows-x64.zip"><img src="https://img.shields.io/badge/download-Windows%20x64%20ZIP-EA985A?style=for-the-badge" alt="Download Windows x64 ZIP"></a>
  <img src="https://img.shields.io/badge/license-MIT-EA985A?style=flat-square" alt="MIT">
  <img src="https://img.shields.io/badge/T3%20Code-0.1.18-303949?style=flat-square" alt="T3 Code 0.1.18">
  <img src="https://img.shields.io/badge/version-0.1.2-EA985A?style=flat-square" alt="v0.1.2">
</p>

<h3 align="center">A universal native Windows desktop pet for T3 Code, Antigravity, OpenCode, and Codex — regardless of model.</h3>

**T3 Pet Bridge** brings your coding agents to a lively native Windows desktop pet. It builds on [Antigravity Pet](https://github.com/Wlaeg/antigravity-pet) by Wlaeg and its contributors, adding local T3 Code status awareness and universal quick dispatch that works independently of the model behind a conversation.

## 🚀 Download & install (no terminal required)

**Direct download:** **[T3-Pet-Bridge-Windows-x64.zip (v0.1.2)](https://github.com/mentoryboy-oss/t3-pet-bridge/releases/download/v0.1.2/T3-Pet-Bridge-Windows-x64.zip)** · [Release notes & SHA256SUMS.txt](https://github.com/mentoryboy-oss/t3-pet-bridge/releases/tag/v0.1.2)

1. **Download the ZIP** using the direct link above.
2. **Extract the archive first:** right-click `T3-Pet-Bridge-Windows-x64.zip` → **Extract All…** into a regular folder (for example, `Documents\T3-Pet-Bridge`). **Do not launch from inside the ZIP preview.**
3. **Open T3 Code** (if you already run another Antigravity Pet overlay, quit it first).
4. **Double-click `Start-T3-Pet.cmd`** inside the extracted folder.
   - Running `Start-T3-Pet.cmd` again later simply brings the running pet window to the front instead of starting a duplicate.
5. **Everyday use, switching pets, closing, and updating:**
   - **Switch pet & settings:** right-click the pet (or open the **system tray icon**) → **Switch Pet** (all 8 built-in pets are ready out of the box), **Dock Left / Right**, **Settings**, or **Hide**.
   - **Quick Dispatch:** double-click the pet to pick any active or recently idle T3 chat and send a message.
   - **Close cleanly:** choose **Exit** in the tray or right-click menu — this shuts down the pet, Settings window, and local observer cleanly with no leftover processes.
   - **Update later:** exit the pet, download the new ZIP release, and extract it to a fresh folder.

**What you need:** Windows x64 and T3 Code (target: `0.1.18`).
**What you do NOT need:** no separate Node.js install, no `npm` or terminal commands, no Antigravity installation, and no administrator rights — the Node runtime, native overlay, local offline Settings panel, 8 built-in pets (`android-bugdroid`, `astro-bot`, `byte-ghost`, `cyber-fox`, `flutter-dash`, `pixel-dragon`, `shadow-cat`, `shiba-dog`), and 4 local starter accessories (no GitHub Star required) are all included.

> **Security note (unsigned portable build):** This portable release is not code-signed, so Windows may show a standard warning for an unrecognized publisher. Verify the downloaded archive against `SHA256SUMS.txt` on the [release page](https://github.com/mentoryboy-oss/t3-pet-bridge/releases/tag/v0.1.2) and only run software from a source you trust.

## Screenshots & built-in pets

| Live status bubble | Quick Dispatch | Local offline Settings (8 pets) |
| :---: | :---: | :---: |
| <img src="assets/screenshot-status.png" alt="CyberFox showing OpenCode is working status bubble" width="240"> | <img src="assets/screenshot-quick-dispatch.png" alt="Dark T3 Code Quick Dispatch dialog above CyberFox" width="270"> | <img src="assets/screenshot-settings.png" alt="Local offline Settings window showing all 8 built-in pets" width="250"> |

<p align="center"><img src="assets/pets-gallery.png" alt="Gallery of all 8 built-in upstream pets included in the Windows x64 portable ZIP: CyberFox, ShadowCat, Shiba, Astro, ByteGhost, Bugdroid, Dash, and Dragon" width="100%"></p>

<p align="center"><sub>All 8 built-in pets included in the portable ZIP (rendered directly from the bundled upstream spritesheets; original pixel art by <a href="https://github.com/Wlaeg/antigravity-pet">Antigravity Pet</a>, MIT). Quick Dispatch chat name anonymized for privacy.</sub></p>

## Integration modes

### T3 Code — Windows portable ZIP (primary mode)

- A local, read-only observer reads T3 Code's `statev2.sqlite` and displays statuses for **Codex**, **Antigravity / Gemini**, and **OpenCode** conversations, regardless of the selected model.
- **Quick Dispatch** and the tray menu see both active and recently idle T3 conversations and work through the local `t3.cmd` CLI.
- T3 conversation links stay on T3; the bridge distinguishes queued delivery from a started turn.

### Antigravity IDE / adapter-only mode

- Non-T3 Antigravity links keep the stock upstream focus-window behavior.
- If you already use the original Antigravity Pet, you can run `node src/observer.mjs` as a standalone T3 status bridge to that pet's loopback API. This mode does not update the original overlay's Quick Dispatch or Settings UI.

### Explicit limitation

- There is **no direct standalone integration with Codex CLI or OpenCode CLI outside T3 Code**. Those agents are supported through T3 Code.

## What it does

| T3 Code agent state | Pet state |
| --- | --- |
| Codex, Gemini / Antigravity, or OpenCode working | Running |
| Runtime approval or input pending | Needs input |
| Completed | Ready |
| Error | Blocked |
| Cancelled or interrupted | Idle |

A queued follow-up does not hide an active turn.

- **Quick actions:** right-click for Settings, double-click for Quick Dispatch. Choose a visible T3 conversation (active or recently idle), compose a message, and click Send. Open Chat uses a verified T3 link. Commands are handled by T3, not by a specific model provider. A pet is not an approval bypass.
- **System tray:** the tray icon uses the current pet sprite and offers Show/Hide pet, Settings, Open current T3 chat, and Exit. Hiding keeps the local observer running in the background. Exit closes this overlay, its Settings panel/server, and its own observer only; it does not enable startup, install a service, create scheduled tasks, or leave orphan processes.

<p align="center"><img src="assets/architecture.svg" alt="Read-only local T3 database to Bridge to Antigravity Pet over loopback" width="100%"></p>

## Privacy & compatibility

- The status observer selects only run/thread IDs, provider, state, and pending status from the read-only local T3 database. It never writes to that database.
- Status events go only to the loopback pet API; there is no telemetry or model call in this bridge.
- Quick Dispatch calls the installed T3 CLI (`t3.cmd`) only after you explicitly choose a target and send a message. The text is sent via stdin, not shell syntax.
- Settings is fully local and offline: upstream Community, Updates, GitHub Star, and release-checking network actions are removed, and the panel makes no external network calls.
- Surprise Agent generation is disabled in the portable adaptation; no `agy`/`gemini` CLI or external `.antigravity-pet` profile is used.
- Defaults avoid automatic startup. Use one overlay at a time on the standard loopback status port. The launcher uses a port-scoped single-instance mutex, and the Settings marker lives in `.t3-pet-bridge` and is accepted only after PID, process, and port verification.
- The source repository contains the adapter and a patch against a pinned upstream commit, not a copied upstream repository.

## Use only the adapter

If you already use the original Antigravity Pet, you can use the status bridge alone with Node 22.13+:

```powershell
node src/observer.mjs --check
node src/observer.mjs
```

This does not update the original overlay's Quick Dispatch or settings. Non-T3 Antigravity links keep the stock upstream behavior. For custom paths, set `T3_STATE_DB` or `PET_PORT`; these are local environment variables. Ctrl+C stops the foreground observer.

## Build & test

```powershell
npm test
```

Tests use synthetic in-memory SQLite and validate T3-only thread IDs, culture-independent dotted scale parsing, dock menu conditions, dispatch responses, and the offline panel. Windows route tests compile and execute the shared `src/T3Route.cs` helper for exact T3/MCP/Antigravity branches and unique Quick Dispatch target labels. The portable package is built from upstream commit `8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d` with the [reviewable patch](patches/upstream-t3.patch); the builder copies `src/T3Route.cs` into the bundle and compiles it with the overlay. See [BUILD.md](BUILD.md) and [release notes](CHANGELOG.md).

## Credit & license

The original overlay, settings panel, and original pet sprites for all 8 built-in packs are **[Antigravity Pet](https://github.com/Wlaeg/antigravity-pet)** by Wlaeg and its contributors. The upstream [MIT license](licenses/AntigravityPet.LICENSE) is preserved. The adapter is [MIT](LICENSE); bundled Node.js is distributed with its full version-specific license in the release. See [NOTICE](NOTICE.md).

This independent integration is not endorsed by either upstream project. The banner and architecture diagram were created for T3 Pet Bridge. The original art in the portable distribution remains credited to upstream.

Contributions and reproducible bug reports are welcome. Never paste your T3 database, credentials, or private logs into an issue.
