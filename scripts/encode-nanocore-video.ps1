param(
  [Parameter(Mandatory = $true)][string]$InputWebm,
  [Parameter(Mandatory = $true)][string]$OutputMp4,
  [string]$Crf = "23"
)

$ErrorActionPreference = "Stop"
$ff = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
if (-not $ff) {
  throw "ffmpeg.exe was not found on PATH. Install FFmpeg and run this script again."
}

& $ff.Source -y -i $InputWebm `
  -c:v libx264 -preset slow -crf $Crf -pix_fmt yuv420p `
  -movflags +faststart -an $OutputMp4

if ($LASTEXITCODE -ne 0) {
  throw "FFmpeg failed with exit code $LASTEXITCODE."
}

Write-Output "Encoded: $OutputMp4"
