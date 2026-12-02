# Windows SAPI TTS bridge for animation-2d.
#
# Called by CommandTtsProvider via a command template. Uses System.Speech
# (classic SAPI voices installed on this machine), fully offline.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File sapi_tts.ps1 `
#     -TextFile <utf8 text> -OutputPath <wav> -VoiceName <name|sapi-*> `
#     -Language zh -Speed 1.0
#   powershell ... -File sapi_tts.ps1 -Probe      # list installed voices as JSON
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

param(
  [string]$TextFile = "",
  [string]$OutputPath = "",
  [string]$VoiceName = "",
  [string]$Language = "zh",
  [double]$Speed = 1.0,
  [switch]$Probe
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer

try {
  if ($Probe) {
    $voices = @()
    foreach ($v in $synth.GetInstalledVoices()) {
      if ($v.Enabled) {
        $voices += [pscustomobject]@{
          name    = $v.VoiceInfo.Name
          culture = $v.VoiceInfo.Culture.Name
        }
      }
    }
    ConvertTo-Json -InputObject @($voices) -Compress
    exit 0
  }

  if ([string]::IsNullOrWhiteSpace($TextFile)) { throw "TextFile is required" }
  if ([string]::IsNullOrWhiteSpace($OutputPath)) { throw "OutputPath is required" }

  $installed = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })

  # Pick a voice: exact name first (unless it is an internal id like sapi-zh-default),
  # then the first installed voice whose culture matches the language prefix.
  $selected = $null
  if ($VoiceName -and ($VoiceName -notlike "sapi-*")) {
    $selected = $installed | Where-Object { $_.VoiceInfo.Name -eq $VoiceName } | Select-Object -First 1
  }
  if (-not $selected -and $Language) {
    $selected = $installed | Where-Object { $_.VoiceInfo.Culture.Name -like "$Language*" } | Select-Object -First 1
  }
  if ($selected) {
    try { $synth.SelectVoice($selected.VoiceInfo.Name) } catch { }
  }

  # Speed 1.0 -> rate 0; 0.5 -> -5; 2.0 -> +10 (SAPI range is -10..10).
  $rate = [int][Math]::Round(($Speed - 1.0) * 10)
  if ($rate -lt -10) { $rate = -10 }
  if ($rate -gt 10) { $rate = 10 }
  $synth.Rate = $rate

  $text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
  if ([string]::IsNullOrWhiteSpace($text)) { throw "text is empty" }

  $dir = [System.IO.Path]::GetDirectoryName($OutputPath)
  if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }

  $synth.SetOutputToWaveFile($OutputPath)
  $synth.Speak($text)
}
finally {
  try {
    $synth.SetOutputToNull()
    $synth.Dispose()
  } catch { }
}
