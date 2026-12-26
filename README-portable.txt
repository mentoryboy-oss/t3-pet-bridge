T3 PET BRIDGE / WINDOWS X64 / v0.1.2

A universal native Windows desktop pet for T3 Code, Antigravity, OpenCode,
and Codex - regardless of the model behind a conversation.

1. Open T3 Code. Quit any other running Antigravity Pet overlay first.
2. Double-click Start-T3-Pet.cmd. Node and the desktop pet are included.
   Running it again brings the existing pet window to the front instead
   of starting a second instance on the same port.
3. Right-click the pet for Settings, double-click for Quick Dispatch.
   Quick Dispatch lists active and recently idle T3 chats.
   Pick a conversation, type a message, click Send.
   A queued message is not a delivered message: the bridge reports the difference.
4. Settings is local and offline: 8 built-in pets, 4 local starter
   accessories unlocked without a GitHub Star, and no Community, Updates,
   or external network calls.
5. The tray icon follows the current pet and offers Show/Hide pet,
   Settings, Open current T3 chat, and Exit. Hiding keeps the observer
   running. Exit closes only this overlay, its Settings panel/server,
   and its own observer without leaving orphan processes.
6. To update, quit the pet and download a new archive from this repository.

Integration modes:
- T3 Code (this portable ZIP): read-only local observer shows Codex,
  Antigravity / Gemini, and OpenCode status; Quick Dispatch and tray
  use active + recent T3 chats through the local t3.cmd CLI.
- Original Antigravity Pet (adapter only): run "node src/observer.mjs"
  as a standalone T3 status bridge; non-T3 Antigravity links keep the
  stock upstream focus-window behavior.
- No direct standalone integration with Codex CLI or OpenCode CLI
  outside T3 Code; those agents are supported through T3 Code.

No administrator rights, no package install, no external plugin required.
The original native overlay is adapted from Antigravity Pet, with credit and
license included. All 8 built-in pet packs are original upstream art.
Node runtime has its own included license. This is not a signed installer;
Windows may show a security prompt for the locally built unsigned overlay.
Targets T3 Code 0.1.18. Never run two pets on the same port simultaneously.
