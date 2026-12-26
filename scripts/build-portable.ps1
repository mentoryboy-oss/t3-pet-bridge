#Requires -Version 5.1
param(
  [Parameter(Mandatory=$true)][string]$UpstreamRoot,
  [Parameter(Mandatory=$true)][string]$NodeExe,
  [Parameter(Mandatory=$true)][string]$NodeLicense,
  [Parameter(Mandatory=$true)][string]$OutDir
)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$ref='8c04ee9ebd5ce5e67523a3aebb9e98aac70f939d'
$OutDir=[IO.Path]::GetFullPath($OutDir)
if(Test-Path -LiteralPath $OutDir){throw 'Choose a new output directory; never overwrite a release.'}
$null=New-Item -ItemType Directory -Path $OutDir
$bundle=Join-Path $OutDir 'T3-Pet-Bridge'
$null=New-Item -ItemType Directory -Path $bundle
$upZip=Join-Path $OutDir 'upstream-source.zip'
$parts=@('app/AntigravityPet.cs','sidecars/panel','scripts/surprise-base.json','scripts/surprise-agent-worker.mjs','community-pets.json','community-stats.json','plugin.json','LICENSE','pets/shadow-cat','pets/cyber-fox')
& git -C $UpstreamRoot archive --format=zip "--output=$upZip" $ref -- $parts
if($LASTEXITCODE){throw 'Pinned upstream archive failed'}
Expand-Archive -LiteralPath $upZip -DestinationPath $bundle
$patch=Join-Path $root 'patches/upstream-t3.patch'
& git -C $bundle apply --check $patch
if($LASTEXITCODE){throw 'Patch did not match pinned upstream'}
& git -C $bundle apply $patch
if($LASTEXITCODE){throw 'Patch failed'}
$fw=Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319'
$wpf=Join-Path $fw 'WPF'
$exe=Join-Path $bundle 'app\AntigravityPet.exe'
$args=@('/nologo','/target:winexe','/optimize+','/utf8output',('/out:'+$exe))
foreach($n in 'System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Web.Extensions.dll','System.Xaml.dll'){$args+=('/r:'+(Join-Path $fw $n))}
foreach($n in 'WindowsBase.dll','PresentationCore.dll','PresentationFramework.dll'){$args+=('/r:'+(Join-Path $wpf $n))}
$args+=(Join-Path $bundle 'app\AntigravityPet.cs')
& (Join-Path $fw 'csc.exe') @args
if($LASTEXITCODE){throw 'WPF compilation failed'}
$runtime=Join-Path $bundle 'runtime';$src=Join-Path $bundle 'src';$licenses=Join-Path $bundle 'licenses'
foreach($dir in $runtime,$src,$licenses){$null=New-Item -ItemType Directory -Path $dir}
if((Get-AuthenticodeSignature -FilePath $NodeExe).Status -ne 'Valid'){throw 'Node binary must have a valid signature'}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $runtime 'node.exe')
Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $licenses 'Node.js.LICENSE')
Copy-Item -LiteralPath (Join-Path $bundle 'LICENSE') -Destination (Join-Path $licenses 'AntigravityPet.LICENSE')
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $licenses 'T3-Pet-Bridge.LICENSE')
foreach($f in 'observer.mjs','dispatch.mjs','launch.mjs'){Copy-Item -LiteralPath (Join-Path $root "src/$f") -Destination $src}
foreach($f in 'Start-T3-Pet.cmd','README-portable.txt','NOTICE.md'){Copy-Item -LiteralPath (Join-Path $root $f) -Destination $bundle}
& (Join-Path $runtime 'node.exe') --check (Join-Path $bundle 'sidecars/panel/server.mjs')
if($LASTEXITCODE){throw 'Panel syntax failed'}
$zip=Join-Path $OutDir 'T3-Pet-Bridge-Windows-x64.zip'
Compress-Archive -LiteralPath $bundle -DestinationPath $zip -CompressionLevel Optimal
$hash=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText((Join-Path $OutDir 'SHA256SUMS.txt'),"$hash  T3-Pet-Bridge-Windows-x64.zip"+[Environment]::NewLine)
Write-Output "Built $zip"
