# Changelog

## 0.1.2 — Windows x64 portable

- Universal positioning: a native Windows desktop pet for T3 Code, Antigravity, OpenCode, and Codex — regardless of the selected model.
- T3 Code primary mode: the read-only local observer reads `statev2.sqlite` and shows Codex, Antigravity / Gemini, and OpenCode status; Quick Dispatch and the tray menu include both active and recently idle T3 chats and use the local `t3.cmd` CLI.
- Standard Windows NotifyIcon tray menu: Show/Hide pet, Settings, Open current T3 chat, Exit. Hiding keeps the observer running; Exit closes only this overlay, Settings, panel server, and its observer without orphan processes.
- Port-scoped single-instance mutex: repeat launch brings an existing healthy pet window to the front instead of spawning another overlay or observer.
- Clean offline Settings panel: removed Community and Updates tabs, GitHub Star/release actions, and all external network calls; 8 built-in pets and 4 local starter accessories are available without a GitHub Star.
- Tray icon follows the current pet sprite and the EXE is compiled with a matching application icon.
- Fixed scale slider snapping back on `ru-RU` Windows and during `/health` refresh: scale values parse with invariant culture (dotted decimals such as `1.35`), `/control` scale applies synchronously on the UI thread before health reflects it, and the slider commit lock holds until the save resolves.
- Fixed Dock Left / Dock Right menu items disappearing after docking or dragging to center: the opposite dock side plus Undock stay available, and dragging across an edge updates the menu immediately.
- Surprise Agent generation is disabled in the portable panel/worker; no `agy`/`gemini` CLI or external `.antigravity-pet` profile is used.
- Settings uses a `.t3-pet-bridge` panel marker verified by PID, live process, and port; Start and AutoStartOnBoot bypass starts are disabled with a clear `Start-T3-Pet.cmd` message.
- T3 IDs route to T3 before Antigravity activation, including legacy panel dispatch; genuine non-T3 Antigravity links keep upstream behavior. Quick Dispatch labels are unique per conversation, pin their target at menu open, and ambiguous multi-target dispatch requires an explicit selection.
- T3 CLI dispatch has a hard timeout with child-tree termination and no retry on timeout, rejects oversized output explicitly, and verifies thread IDs in CLI responses and links.
- Build validates signed `CN=OpenJS Foundation` Node.js x64 >= 22.13 with unflagged `node:sqlite` and real license text, applies the patch in an isolated git context, checks required post-patch markers before compiling, and writes `BUILD_MANIFEST.json`.
- No startup task, service, or registry write is attempted by default.

## 0.1.1 — Windows portable preview

- One-click portable package with Node runtime, native overlay and settings panel.
- T3-aware Quick Dispatch, explicit conversation selection, queued/started feedback.
- Pinned upstream patch, complete licenses, checksum and source.
- 12 tests; native CLI read-only routing verified.

## 0.1.0

- Local T3 status integration for Codex, Gemini, and OpenCode.
- Read-only database access and loopback-only pet events.
- Avoid falsely reporting queued runs as working.
- Synthetic regression tests and read-only connection check.
