# Reproducible Windows preview build

The release script compiles the original MIT WPF overlay from a pinned Git archive, applies the patch, copies the adapter and selected original assets, bundles a signed Node.exe and its complete version-specific license, and creates a ZIP plus SHA-256 file. It does not launch the pet or overwrite existing output.

Requirements: Windows x64, .NET Framework 4.x compiler, Git, PowerShell, signed Node.js x64 executable and its LICENSE. The portable v0.1.1 preview uses Node v26.15.1.

```powershell
git clone https://github.com/Wlaeg/antigravity-pet.git upstream-pet
git -C upstream-pet cat-file -t 8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d
.\scripts\build-portable.ps1 -UpstreamRoot .\upstream-pet -NodeExe <signed-node-exe> -NodeLicense <node-license-file> -OutDir .\new-release-dir
```

Use the official Node.js distribution and retain its full LICENSE. Never bundle a user's configuration, token store, logs, or T3 history. The builder requires a fresh output folder, and the archive contains only explicitly selected paths.
