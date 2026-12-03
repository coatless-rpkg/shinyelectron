# What Microsoft Defender and PowerShell recorded, for the "Usage helper
# under Windows Defender" job in .github/workflows/e2e.yaml:
#
# - Defender's detections (Get-MpThreatDetection),
# - Defender's event log: detections (1116), actions taken on them (1117),
#   and attack surface reduction blocks and audits (1121, 1122),
# - PowerShell's event 4104 at Warning level, which PowerShell writes by
#   itself for a script block it finds suspicious.
#
# Everything is printed. A Defender record of the AMSI test string, named
# Virus:Win32/MpTest!amsi, is canary.ps1's and expected, whenever it comes:
# Defender reports its action on a detection some seconds later. Any other
# Defender record since protection was turned on fails the step, as does a
# suspicious script block holding the helper's script. Script blocks are
# listed by when they were logged: before the helper ran, while the helper
# and the app ran, or by this step's own scripts. The AMSI test string is
# replaced wherever it turns up, as in canary.ps1, so that the job's log
# never holds it. Written for Windows PowerShell 5.1.

$ErrorActionPreference = 'Stop'

$Started = Get-Date
$OnSince = Join-Path $env:RUNNER_TEMP 'defender-on.txt'
$CanaryDone = Join-Path $env:RUNNER_TEMP 'defender-canary.txt'
# The test string, in two halves so that this file does not hold it whole,
# and the name of its detection. PowerShell names ignore case, so no other
# variable here may be called $canary.
$Canary = 'AMSI Test Sample: ' + '7e72c3ce-861b-4339-8740-0ac1484c1386'
$CanaryThreat = 'MpTest!amsi'
# Lines of the helper's script (WINDOWS_SCRIPT in resource-usage.js) that no
# other script in this job holds.
$HelperText = @('[Console]::In.ReadLine()', 'FROM Win32_Process')

function Hide-Canary([string]$Text) { $Text.Replace($Canary, '<AMSI test string>') }

function Read-Time([string]$File) {
  if (Test-Path $File) {
    [datetime]::Parse((Get-Content $File), $null, [System.Globalization.DateTimeStyles]::RoundtripKind).ToLocalTime()
  } else {
    $null
  }
}

$since = Read-Time $OnSince
$line = Read-Time $CanaryDone
if (-not $since) {
  Write-Host '::warning::Protection was not shown to be on, so nothing here is judged; the records are only printed.'
  $since = $Started.AddHours(-3)
}
Write-Host "Protection on since:            $($since.ToString('o'))"
if ($line) {
  Write-Host "The helper and the app ran from: $($line.ToString('o'))"
} elseif (Test-Path $OnSince) {
  Write-Host '::warning::The AMSI test string was not shown to be blocked, so nothing here is judged; the records are only printed.'
}
Write-Host "This step started:              $($Started.ToString('o'))"
$judge = [bool]$line

function Get-Part([datetime]$Time) {
  if (-not $line) { 'unknown' }
  elseif ($Time -lt $line) { 'before the helper' }
  elseif ($Time -lt $Started) { 'the helper and the app' }
  else { 'this step' }
}

$problems = @()

Write-Host ''
Write-Host '===== Get-MpThreatDetection'
$detections = @(Get-MpThreatDetection -ErrorAction SilentlyContinue |
    Where-Object { $_.InitialDetectionTime -ge $since } | Sort-Object InitialDetectionTime)
if ($detections.Count -eq 0) { Write-Host '(none)' }
foreach ($detection in $detections) {
  $threat = Get-MpThreat -ThreatID $detection.ThreatID -ErrorAction SilentlyContinue | Select-Object -First 1
  $isCanary = "$($threat.ThreatName)".Contains($CanaryThreat)
  $whose = if ($isCanary) { 'the AMSI test string' } else { Get-Part $detection.InitialDetectionTime }
  Write-Host "[$whose] $($detection.InitialDetectionTime.ToString('o'))  threat $($detection.ThreatID) $($threat.ThreatName)"
  Write-Host "    process: $($detection.ProcessName)"
  Write-Host "    resources: $(@($detection.Resources) -join '; ')"
  if (-not $isCanary) {
    $problems += "Defender detected $($threat.ThreatName) in $($detection.ProcessName) ($(@($detection.Resources) -join '; '))"
  }
}

Write-Host ''
Write-Host '===== Microsoft-Windows-Windows Defender/Operational, events 1116, 1117, 1121 and 1122'
$events = @(Get-WinEvent -FilterHashtable @{
    LogName = 'Microsoft-Windows-Windows Defender/Operational'; Id = 1116, 1117, 1121, 1122; StartTime = $since
  } -ErrorAction SilentlyContinue | Sort-Object TimeCreated)
if ($events.Count -eq 0) { Write-Host '(none)' }
foreach ($record in $events) {
  $isCanary = $record.Message.Contains($CanaryThreat)
  $whose = if ($isCanary) { 'the AMSI test string' } else { Get-Part $record.TimeCreated }
  Write-Host ''
  Write-Host "[$whose] $($record.TimeCreated.ToString('o'))  event $($record.Id), $($record.LevelDisplayName)"
  foreach ($row in ($record.Message -split "`r?`n" | Where-Object { $_.Trim() })) { Write-Host "    $(Hide-Canary $row.Trim())" }
  if (-not $isCanary) {
    $problems += "Defender event $($record.Id) at $($record.TimeCreated.ToString('o'))"
  }
}

Write-Host ''
Write-Host '===== Microsoft-Windows-PowerShell/Operational, event 4104 at Warning level'
Write-Host 'One line each: when, which part of the run, the script block, where it came from, how it starts.'
$blocks = @(Get-WinEvent -FilterHashtable @{
    LogName = 'Microsoft-Windows-PowerShell/Operational'; Id = 4104; Level = 3; StartTime = $since
  } -ErrorAction SilentlyContinue | Sort-Object TimeCreated)
if ($blocks.Count -eq 0) { Write-Host '(none)' }
foreach ($block in $blocks) {
  # The event's properties: part number, part count, script block text,
  # script block id, path.
  $text = [string]$block.Properties[2].Value
  $path = [string]$block.Properties[4].Value
  # The helper runs from -EncodedCommand, so its script block has no path.
  $helper = -not $path -and @($HelperText | Where-Object { $text.Contains($_) }).Count -eq $HelperText.Count
  $start = (($text -split "`r?`n" | ForEach-Object { $_.Trim() } |
      Where-Object { $_ -and $_ -notmatch '^#' } | Select-Object -First 3) -join ' | ')
  $start = Hide-Canary $start
  if ($start.Length -gt 160) { $start = $start.Substring(0, 160) + '...' }
  Write-Host "[$(Get-Part $block.TimeCreated)] $($block.TimeCreated.ToString('o'))  $($block.Properties[3].Value) part $($block.Properties[0].Value)/$($block.Properties[1].Value)  $(if ($path) { $path } else { '(no file)' })  $start"
  if ($helper) {
    Write-Host '    THE HELPER. Its whole text:'
    foreach ($row in ($text -split "`r?`n")) { Write-Host "    $(Hide-Canary $row)" }
    $problems += "PowerShell logged the helper's script as suspicious at $($block.TimeCreated.ToString('o'))"
  }
}

Write-Host ''
if (-not $judge) {
  Write-Host 'Nothing was judged.'
} elseif ($problems.Count -gt 0) {
  foreach ($problem in $problems) { Write-Host "::error::$problem" }
  throw 'Defender or PowerShell flagged something other than the AMSI test string'
} else {
  Write-Host 'Defender recorded nothing but the AMSI test string, and PowerShell did not log the helper as suspicious.'
}
exit 0
