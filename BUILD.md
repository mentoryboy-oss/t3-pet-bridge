# Reproducible Windows portable build

The release script compiles the original MIT WPF overlay from a pinned Git archive, validates a signed `CN=OpenJS Foundation` Node.js x64 binary >= 22.13.0 with unflagged `node:sqlite` and a real license text (>512 bytes), applies the patch in an isolated git context, verifies required post-patch markers before compilation, copies the adapter plus the shared `src/T3Route.cs` routing helper, bundles the Node.exe and its version-specific license, and creates a ZIP, SHA-256 file and `BUILD_MANIFEST.json`. It does not launch the pet, leave `.git` in the bundle, or overwrite existing output.

Requirements: Windows x64, .NET Framework 4.x compiler, Git, PowerShell, signed Node.js x64 executable and its LICENSE. The portable v0.1.2 release uses Node v26.15.1 and bundles all 8 built-in pets.

```powershell
git clone https://github.com/Wlaeg/antigravity-pet.git upstream-pet
git -C upstream-pet cat-file -t 8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d
.\scripts\build-portable.ps1 -UpstreamRoot .\upstream-pet -NodeExe <signed-node-exe> -NodeLicense <node-license-file> -OutDir .\new-release-dir
```

Use the official Node.js distribution and retain its full LICENSE. Never bundle a user's configuration, token store, logs, or T3 history. The builder requires a fresh output folder, and the archive contains only explicitly selected paths.
