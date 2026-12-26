#Requires -Version 5.1
param(
  [Parameter(Mandatory=$true)][string]$UpstreamRoot,
  [Parameter(Mandatory=$true)][string]$NodeExe,
  [Parameter(Mandatory=$true)][string]$NodeLicense,
  [Parameter(Mandatory=$true)][string]$OutDir
)
$ErrorActionPreference='Stop'
$env:PSModulePath = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\Modules'
Import-Module Microsoft.PowerShell.Utility -Force
Import-Module Microsoft.PowerShell.Security -Force
Import-Module Microsoft.PowerShell.Archive -Force

$root=Split-Path -Parent $PSScriptRoot
$ref='8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d'
$OutDir=[IO.Path]::GetFullPath($OutDir)
if(Test-Path -LiteralPath $OutDir){throw 'Choose a new output directory; never overwrite a release.'}

function Get-Sha256([string]$Path) {
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}
function Require-Marker([string]$Path, [string]$Marker) {
  if(-not [IO.File]::ReadAllText($Path).Contains($Marker)) {
    throw "Required patch marker missing in $Path : $Marker"
  }
}
function Forbid-Marker([string]$Path, [string]$Marker) {
  if([IO.File]::ReadAllText($Path).Contains($Marker)) {
    throw "Forbidden unpatched marker present in $Path : $Marker"
  }
}

if(-not(Test-Path -LiteralPath $NodeExe -PathType Leaf)){throw 'NodeExe not found'}
if(-not(Test-Path -LiteralPath $NodeLicense -PathType Leaf)){throw 'NodeLicense not found'}
$NodeExe=[IO.Path]::GetFullPath($NodeExe)
$NodeLicense=[IO.Path]::GetFullPath($NodeLicense)
if((Get-Item -LiteralPath $NodeLicense).Length -lt 512){throw 'NodeLicense is too short or a placeholder (< 512 bytes)'}
$licenseText=[IO.File]::ReadAllText($NodeLicense)
if($licenseText -notmatch 'Permission is hereby granted'){throw 'NodeLicense does not contain the expected Node.js license text'}
if(-not(Test-Path -LiteralPath $UpstreamRoot -PathType Container)){throw 'UpstreamRoot not found'}
$patch=Join-Path $root 'patches/upstream-t3.patch'
if(-not(Test-Path -LiteralPath $patch -PathType Leaf)){throw 'Patch not found'}

$sig=Get-AuthenticodeSignature -FilePath $NodeExe
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate -eq $null){throw 'Node binary must have a valid signature'}
$subject=$sig.SignerCertificate.Subject
if($subject -notmatch '(?:^|,\s*)CN=OpenJS Foundation(?:,|$)'){
  throw "Node binary signer must be CN=OpenJS Foundation (got $subject)"
}

$fs=$null; $br=$null
try {
  $fs=[IO.File]::OpenRead($NodeExe)
  $br=New-Object IO.BinaryReader($fs)
  $fs.Position=0x3C
  $pe=$br.ReadInt32()
  if($pe -le 0 -or $pe -gt ($fs.Length-6)){throw 'Invalid PE header'}
  $fs.Position=$pe
  if($br.ReadUInt32() -ne 0x00004550){throw 'Invalid PE signature'}
  $machine=$br.ReadUInt16()
  if($machine -ne 0x8664){throw 'NodeExe must be x64'}
} finally {
  if($br){$br.Dispose()} elseif($fs){$fs.Dispose()}
}

$probeText = & $NodeExe -e "let sqlite=false;try{require('node:sqlite');sqlite=true}catch{};process.stdout.write(JSON.stringify({version:process.versions.node,arch:process.arch,sqlite:sqlite}))"
if($LASTEXITCODE -ne 0 -or -not $probeText){throw 'NodeExe could not be executed'}
$nodeInfo = (($probeText -join '') | ConvertFrom-Json)
if($nodeInfo.arch -ne 'x64'){throw 'NodeExe architecture must be x64'}
$versionText = ([string]$nodeInfo.version) -replace '^v','' -replace '-.*$',''
if([version]$versionText -lt [version]'22.13.0'){throw 'NodeExe must be Node.js >= 22.13.0 with node:sqlite'}
if(-not $nodeInfo.sqlite){throw 'NodeExe must include node:sqlite without experimental flags'}

$null=New-Item -ItemType Directory -Path $OutDir -Force
$bundle=Join-Path $OutDir 'T3-Pet-Bridge'
$null=New-Item -ItemType Directory -Path $bundle
$upZip=Join-Path $OutDir 'upstream-source.zip'
$parts=@('app/AntigravityPet.cs','sidecars/panel','scripts/surprise-base.json','scripts/surprise-agent-worker.mjs','plugin.json','LICENSE','pets')
& git -C $UpstreamRoot archive --format=zip "--output=$upZip" $ref -- $parts
if($LASTEXITCODE){throw 'Pinned upstream archive failed'}
Expand-Archive -LiteralPath $upZip -DestinationPath $bundle

# Apply the patch strictly inside an isolated git context whose gitdir is outside
# the final bundle, so an enclosing repository can never capture or skip paths.
$gitDir=Join-Path $OutDir '.build-git'
& git init --quiet --bare $gitDir
if($LASTEXITCODE){throw 'Could not create isolated git context'}
Push-Location -LiteralPath $bundle
try {
  & git --git-dir=$gitDir apply --check $patch
  if($LASTEXITCODE){throw 'Patch did not match pinned upstream'}
  & git --git-dir=$gitDir apply $patch
  if($LASTEXITCODE){throw 'Patch failed'}
} finally {
  Pop-Location
}

$csFile=Join-Path $bundle 'app\AntigravityPet.cs'
$panelFile=Join-Path $bundle 'sidecars\panel\server.mjs'
$panelHtmlFile=Join-Path $bundle 'sidecars\panel\index.html'
$workerFile=Join-Path $bundle 'scripts\surprise-agent-worker.mjs'
Require-Marker $csFile 'T3Route.ClassifyOpenTarget('
Require-Marker $csFile 'T3Route.ShouldDismissReminderOnClick('
Require-Marker $csFile 'private static string InstanceId = "";'
Require-Marker $csFile 'ParseLaunchArgs'
Require-Marker $csFile 'if (string.IsNullOrWhiteSpace(InstanceId))'
Require-Marker $csFile 'existingTask.LastRefreshAt = DateTime.Now;'
Require-Marker $csFile 'PingStandalonePanel(candidate.Port, candidate.Pid, PORT, InstanceId)'
Require-Marker $csFile 'psiNode.EnvironmentVariables["PET_INSTANCE"] = InstanceId;'
Require-Marker $csFile 'OpenTrayT3Chat'
Require-Marker $csFile 'T3 dispatch timed out'
Require-Marker $csFile 'T3PetBridge_SingleInstance_'
Require-Marker $csFile '/t3-threads'
Require-Marker $csFile '/api/shutdown'
Require-Marker $csFile 'DestroyIcon('
Require-Marker $csFile 'ShutdownSettingsPanel();'
Require-Marker $panelFile "const PANEL_APP_ID = 't3-pet-bridge-panel';"
Require-Marker $panelFile 'panel-server.json'
Require-Marker $panelFile 'petHealthMatchesInstance'
Require-Marker $panelFile 'petInstance: PET_INSTANCE'
Require-Marker $panelFile 'surpriseGenerationDisabled'
Require-Marker $panelFile 'Direct start is disabled in T3 Pet Bridge portable preview.'
Require-Marker $panelFile 'PET_PORT || 47821'
Require-Marker $panelFile '/api/shutdown'
Require-Marker $panelFile 'startPanelPetLivenessWatch'
Forbid-Marker $panelFile 'gh api'
Forbid-Marker $panelFile 'Wlaeg/antigravity-pet'
Forbid-Marker $panelFile 'ABACUS_NS'
Forbid-Marker $panelFile 'COMMUNITY_MANIFEST_URL'
Require-Marker $panelHtmlFile '<title>T3 Pet Bridge'
Require-Marker $panelHtmlFile 'Settings</title>'
Require-Marker $panelHtmlFile 'rel="icon"'
Require-Marker $panelHtmlFile 'id="skinGrid"'
Require-Marker $panelHtmlFile 'id="petZipInput"'
Forbid-Marker $panelHtmlFile 'Star & Unlock'
Forbid-Marker $panelHtmlFile 'Star &amp; Unlock'
Forbid-Marker $panelHtmlFile 'Wlaeg/antigravity-pet'
Forbid-Marker $panelHtmlFile 'tab-updates'
Forbid-Marker $panelHtmlFile 'data-ctab="community"'
Forbid-Marker $panelHtmlFile 'data-acc="surprise"'
Forbid-Marker $panelHtmlFile 'accStarBar'
Require-Marker $workerFile 'Surprise Agent generation is disabled in T3 Pet Bridge.'
Require-Marker $workerFile '.t3-pet-bridge'
Forbid-Marker $workerFile '.antigravity-pet'
Forbid-Marker $workerFile 'execFile('
$builtinPets=@('android-bugdroid','astro-bot','byte-ghost','cyber-fox','flutter-dash','pixel-dragon','shadow-cat','shiba-dog')
foreach($petId in $builtinPets){
  $petManifest=Join-Path $bundle ("pets\" + $petId + "\pet.json")
  if(-not(Test-Path -LiteralPath $petManifest -PathType Leaf)){throw "Built-in pet missing from bundle: $petId"}
}
if(Test-Path -LiteralPath (Join-Path $bundle '.git')){throw 'Unexpected .git in release bundle'}

$fw=Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319'
$wpf=Join-Path $fw 'WPF'
$exe=Join-Path $bundle 'app\AntigravityPet.exe'
Copy-Item -LiteralPath (Join-Path $root 'src/T3Route.cs') -Destination (Join-Path $bundle 'app\T3Route.cs')
$iconPath=Join-Path $OutDir '.build-app-icon.ico'
try {
  Add-Type -AssemblyName System.Drawing
  $iconIdle=Join-Path $bundle 'pets\cyber-fox\idle.png'
  $iconSheet=Join-Path $bundle 'pets\cyber-fox\spritesheet.png'
  $iconIsSheet=$false
  $iconSrc=$iconIdle
  if(-not(Test-Path -LiteralPath $iconSrc -PathType Leaf)){$iconSrc=$iconSheet; $iconIsSheet=$true}
  if(-not(Test-Path -LiteralPath $iconSrc -PathType Leaf)){throw 'Icon source sprite missing'}
  $srcImg=[System.Drawing.Image]::FromFile($iconSrc)
  try {
    $sw=if($iconIsSheet){[int]($srcImg.Width/8)}else{$srcImg.Width}
    $sh=if($iconIsSheet){[int]($srcImg.Height/11)}else{$srcImg.Height}
    if($sw -lt 1){$sw=1}; if($sh -lt 1){$sh=1}
    $iconBmp=New-Object System.Drawing.Bitmap -ArgumentList @(32,32,[System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $ig=[System.Drawing.Graphics]::FromImage($iconBmp)
      try {
        $ig.Clear([System.Drawing.Color]::Transparent)
        $ig.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
        $ig.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::Half
        $dstRect=New-Object System.Drawing.Rectangle -ArgumentList @(0,0,32,32)
        $srcRect=New-Object System.Drawing.Rectangle -ArgumentList @(0,0,$sw,$sh)
        $ig.DrawImage($srcImg,$dstRect,$srcRect,[System.Drawing.GraphicsUnit]::Pixel)
      } finally { $ig.Dispose() }
      $ms=New-Object IO.MemoryStream
      try {
        $iconBmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png)
        $png=$ms.ToArray()
      } finally { $ms.Dispose() }
    } finally { $iconBmp.Dispose() }
  } finally { $srcImg.Dispose() }
  $fs=[IO.File]::Open($iconPath,[IO.FileMode]::Create)
  try {
    $bw=New-Object IO.BinaryWriter -ArgumentList $fs
    try {
      $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
      $bw.Write([Byte]32); $bw.Write([Byte]32); $bw.Write([Byte]0); $bw.Write([Byte]0)
      $bw.Write([UInt16]1); $bw.Write([UInt16]32); $bw.Write([UInt32]$png.Length); $bw.Write([UInt32]22)
      $bw.Write($png)
    } finally { $bw.Dispose() }
  } finally { $fs.Dispose() }
  $icoProbe=New-Object System.Drawing.Icon -ArgumentList $iconPath
  try { if($icoProbe.Width -ne 32 -or $icoProbe.Height -ne 32){throw 'Generated icon is not 32x32'} } finally { $icoProbe.Dispose() }
} catch { throw "Failed to generate EXE icon: $_" }
$args=@('/nologo','/target:winexe','/optimize+','/utf8output',('/out:'+$exe),('/win32icon:'+$iconPath))
foreach($n in 'System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Web.Extensions.dll','System.Xaml.dll'){$args+=('/r:'+(Join-Path $fw $n))}
foreach($n in 'WindowsBase.dll','PresentationCore.dll','PresentationFramework.dll'){$args+=('/r:'+(Join-Path $wpf $n))}
$args+=(Join-Path $bundle 'app\AntigravityPet.cs')
$args+=(Join-Path $bundle 'app\T3Route.cs')
& (Join-Path $fw 'csc.exe') @args
if($LASTEXITCODE){throw 'WPF compilation failed'}
$runtime=Join-Path $bundle 'runtime';$src=Join-Path $bundle 'src';$licenses=Join-Path $bundle 'licenses'
foreach($dir in $runtime,$src,$licenses){$null=New-Item -ItemType Directory -Path $dir}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $runtime 'node.exe')
Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $licenses 'Node.js.LICENSE')
Copy-Item -LiteralPath (Join-Path $bundle 'LICENSE') -Destination (Join-Path $licenses 'AntigravityPet.LICENSE')
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $licenses 'T3-Pet-Bridge.LICENSE')
foreach($f in 'observer.mjs','dispatch.mjs','launch.mjs'){Copy-Item -LiteralPath (Join-Path $root "src/$f") -Destination $src}
foreach($f in 'Start-T3-Pet.cmd','README-portable.txt','NOTICE.md'){Copy-Item -LiteralPath (Join-Path $root $f) -Destination $bundle}
& (Join-Path $runtime 'node.exe') --check (Join-Path $bundle 'sidecars/panel/server.mjs')
if($LASTEXITCODE){throw 'Panel syntax failed'}
& (Join-Path $runtime 'node.exe') --check (Join-Path $bundle 'scripts/surprise-agent-worker.mjs')
if($LASTEXITCODE){throw 'Worker syntax failed'}
if(Test-Path -LiteralPath (Join-Path $bundle '.git')){throw 'Unexpected .git in release bundle'}
$zip=Join-Path $OutDir 'T3-Pet-Bridge-Windows-x64.zip'
Compress-Archive -LiteralPath $bundle -DestinationPath $zip -CompressionLevel Optimal
$hash=Get-Sha256 $zip
[IO.File]::WriteAllText((Join-Path $OutDir 'SHA256SUMS.txt'),"$hash  T3-Pet-Bridge-Windows-x64.zip"+[Environment]::NewLine)
$manifest=[ordered]@{
  manifestVersion=1
  builtAtUtc=[DateTime]::UtcNow.ToString('o')
  upstreamRef=$ref
  patchSha256=(Get-Sha256 $patch)
  nodeVersion=[string]$nodeInfo.version
  nodeArchitecture=[string]$nodeInfo.arch
  nodeExeSha256=(Get-Sha256 $NodeExe)
  nodeLicenseSha256=(Get-Sha256 $NodeLicense)
  nodeSigner=$subject
  antigravityPetExeSha256=(Get-Sha256 $exe)
  zip='T3-Pet-Bridge-Windows-x64.zip'
  zipSha256=$hash
}
$manifestJson=($manifest | ConvertTo-Json -Depth 4)
[IO.File]::WriteAllText((Join-Path $OutDir 'BUILD_MANIFEST.json'),$manifestJson,(New-Object Text.UTF8Encoding($false)))
Write-Output "Built $zip"
