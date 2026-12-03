$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0
$root = $PSScriptRoot
$installRoot = $null
for ($index = 0; $index -lt $args.Count; $index++) {
  $token = [string]$args[$index]
  if ($token -eq '--install-root') {
    if ($null -ne $installRoot) { throw 'uninstall-map: duplicate --install-root.' }
    $index++
    if ($index -ge $args.Count) { throw 'uninstall-map: --install-root needs a value.' }
    $value = [string]$args[$index]
    if ([string]::IsNullOrWhiteSpace($value) -or $value.StartsWith('--')) { throw 'uninstall-map: --install-root needs a value.' }
    $installRoot = $value
  } elseif ($token -match '\A--install-root=(.*)\z') {
    if ($null -ne $installRoot) { throw 'uninstall-map: duplicate --install-root.' }
    $value = $Matches[1]
    if ([string]::IsNullOrWhiteSpace($value) -or $value.StartsWith('--')) { throw 'uninstall-map: --install-root needs a value.' }
    $installRoot = $value
  }
}
if ($null -ne $installRoot -and (Test-Path -LiteralPath $installRoot)) {
  if ((Get-Item -LiteralPath $installRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'uninstall-map: linked installation root.'
  }
}
$arch = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITEW6432')
if ([string]::IsNullOrEmpty($arch)) { $arch = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE') }
if ($arch -ne 'AMD64') { throw 'uninstall-map: native Windows x64 is required.' }
$directory = Join-Path $root 'win-x64'
if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'uninstall-map: native directory is missing.' }
if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'uninstall-map: linked native directory.' }
$candidates = @(Get-ChildItem -LiteralPath $directory -Filter 'map-harness-v*-win-x64.exe' | Where-Object { -not $_.PSIsContainer })
if ($candidates.Count -ne 1) { throw 'uninstall-map: exactly one native service is required.' }
$service = $candidates[0].FullName
$record = [IO.Path]::ChangeExtension($service, '.json')
foreach ($path in @($service, $record)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'uninstall-map: native service or metadata is missing.' }
  if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'uninstall-map: linked service or metadata.' }
}
& $service manage uninstall @args
exit $LASTEXITCODE
