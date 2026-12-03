# Proves that Microsoft Defender really scans what PowerShell runs, for the
# "Usage helper under Windows Defender" job in .github/workflows/e2e.yaml.
#
# It hands Windows PowerShell the standard harmless AMSI test string, once
# typed as a command and once through -EncodedCommand, both with the flags
# the Resource Usage helper starts with. Antimalware that scans through AMSI
# must refuse both. If either runs, scanning is not on and the step fails,
# since a helper that then runs cleanly would have proven nothing.
#
# The test string itself never reaches the job's log, neither typed nor
# encoded: the runner writes the log to a file, which real-time protection
# would then flag as well.
# Afterwards the script waits for Defender to record the detections and
# writes the time to defender-canary.txt in the runner's temporary folder,
# for records.ps1. Written for Windows PowerShell 5.1.

$ErrorActionPreference = 'Stop'

$PowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
# The test string, in two halves so that this file does not hold it whole.
$Canary = 'AMSI Test Sample: ' + '7e72c3ce-861b-4339-8740-0ac1484c1386'
$Done = Join-Path $env:RUNNER_TEMP 'defender-canary.txt'

# Text for the log, with the test string replaced, typed or encoded:
# Defender decodes Base64 it finds in a file.
function Hide-Canary([string]$Text) {
  $Text.Replace($Canary, '<AMSI test string>').Replace($encoded, '<the AMSI test string, encoded>')
}

# Runs a program and returns its exit code, standard output and standard error.
function Invoke-Captured([string]$File, [string]$Arguments) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $File
  $info.Arguments = $Arguments
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.CreateNoWindow = $true
  $process = [System.Diagnostics.Process]::Start($info)
  $output = $process.StandardOutput.ReadToEndAsync()
  $errors = $process.StandardError.ReadToEndAsync()
  $process.WaitForExit()
  [pscustomobject]@{
    ExitCode = $process.ExitCode
    Output = $output.Result.Trim()
    Errors = $errors.Result.Trim()
  }
}

$started = Get-Date
# A command that only writes the string out.
$command = "'$Canary'"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$tries = [ordered]@{
  'typed as a command' = "-NoProfile -NonInteractive -Command `"$command`""
  'through -EncodedCommand' = "-NoProfile -NonInteractive -EncodedCommand $encoded"
}

$ran = @()
foreach ($way in $tries.Keys) {
  Write-Host ''
  Write-Host "The AMSI test string $way"
  Write-Host "  > powershell.exe $(Hide-Canary $tries[$way])"
  $result = Invoke-Captured $PowerShell $tries[$way]
  Write-Host "  exit code $($result.ExitCode)"
  Write-Host "  output: $(if ($result.Output) { Hide-Canary $result.Output } else { '(none)' })"
  Write-Host "  error:  $(if ($result.Errors) { Hide-Canary (($result.Errors -split "`r?`n" | Where-Object { $_ }) -join ' ') } else { '(none)' })"
  $blocked = $result.ExitCode -ne 0 -and ($result.Errors -replace '\s+', ' ') -match 'malicious content|ScriptContainedMaliciousContent'
  if ($blocked) {
    Write-Host '  PowerShell refused it: the antimalware scan is live.'
  } else {
    $ran += $way
  }
}
if ($ran.Count -gt 0) {
  foreach ($way in $ran) { Write-Host "::error::PowerShell ran the AMSI test string $way, so scanning is not on" }
  throw 'Defender does not scan what PowerShell runs: protection is not really on, and the helper would be tested against nothing'
}

# Defender's own record of the two refusals.
Write-Host ''
Write-Host "Defender's record of the test string:"
$deadline = (Get-Date).AddSeconds(90)
do {
  Start-Sleep -Seconds 5
  $found = @(Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.InitialDetectionTime -ge $started.AddSeconds(-5) })
} until ($found.Count -gt 0 -or (Get-Date) -gt $deadline)
if ($found.Count -eq 0) {
  Write-Host '::warning::Defender has recorded no detection of the test string, though PowerShell refused it'
} else {
  $found | Format-List ThreatID, InitialDetectionTime, ProcessName, Resources, ActionSuccess |
    Out-String -Width 300 | Write-Host
  foreach ($id in @($found | ForEach-Object { $_.ThreatID } | Sort-Object -Unique)) {
    Get-MpThreat -ThreatID $id -ErrorAction SilentlyContinue | Select-Object -First 1 |
      Format-List ThreatID, ThreatName, SeverityID | Out-String -Width 300 | Write-Host
  }
}
# A moment for the event log to catch up, so that the canary's events fall
# before the line.
Start-Sleep -Seconds 10
Set-Content -Path $Done -Value (Get-Date).ToString('o')
Write-Host "The helper and the app run from $(Get-Content $Done) on."
exit 0
