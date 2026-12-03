# Microsoft Defender on the runner, for the "Usage helper under Windows
# Defender" job in .github/workflows/e2e.yaml:
#
#   protection.ps1 state   print how Defender is set up
#   protection.ps1 on      turn its protection on, then print it again
#
# "on" turns on real-time monitoring, script scanning, behavior monitoring,
# scanning of downloaded files (IOAV) and cloud protection, removes every
# excluded folder, process and extension, and adds the attack surface
# reduction rules for scripts and processes in block mode. Each setting is
# tried on its own and the system's answer printed, so one the runner refuses
# shows up by name. The step fails unless the essential ones took effect.
# Written for Windows PowerShell 5.1, run as the runner's administrator.

param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('state', 'on')]
  [string]$Stage
)

$ErrorActionPreference = 'Stop'

# When protection was turned on, for the records step.
$OnSince = Join-Path $env:RUNNER_TEMP 'defender-on.txt'

# The attack surface reduction rules about scripts and processes. The Office,
# Adobe Reader, email, USB, driver and server rules have nothing to act on
# here. The first is the one the helper's encoded command line is most
# likely to meet, so it must take effect; the others are added if they can be.
$Rules = [ordered]@{
  '5beb7efe-fd9a-4556-801d-275e5ffc04cc' = 'Block execution of potentially obfuscated scripts'
  'd3e037e1-3eb8-44c8-a917-57927947596d' = 'Block JavaScript or VBScript from launching downloaded executable content'
  'd1e49aac-8f56-4280-b9ba-993a6d77406c' = 'Block process creations originating from PSExec and WMI commands'
  'c0033c00-d16d-4114-a5a0-dc9b3a7d2ceb' = 'Block use of copied or impersonated system tools'
}
$Required = '5beb7efe-fd9a-4556-801d-275e5ffc04cc'
$RuleModes = @{ 0 = 'off'; 1 = 'block'; 2 = 'audit'; 6 = 'warn' }

$PolicyKeys = @(
  'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender',
  'HKLM:\SOFTWARE\Policies\Microsoft\Windows Advanced Threat Protection'
)

# The rules in effect, by lowercase id, with their mode. PowerShell names
# ignore case, so no variable here may share the name of $Rules above.
function Get-RulesInEffect {
  $preference = Get-MpPreference
  $ids = @($preference.AttackSurfaceReductionRules_Ids)
  $actions = @($preference.AttackSurfaceReductionRules_Actions)
  $inEffect = @{}
  for ($i = 0; $i -lt $ids.Count; $i++) {
    if ($ids[$i]) { $inEffect[$ids[$i].ToLowerInvariant()] = [int]$actions[$i] }
  }
  $inEffect
}

function Get-Exclusions {
  $preference = Get-MpPreference
  foreach ($kind in 'ExclusionPath', 'ExclusionProcess', 'ExclusionExtension') {
    foreach ($value in @($preference.$kind)) {
      if ($value) { [pscustomobject]@{ Kind = $kind; Value = $value } }
    }
  }
}

function Show-Policies {
  Write-Host 'Group Policy settings for Defender, which win over the preferences:'
  foreach ($key in $PolicyKeys) {
    if (-not (Test-Path $key)) {
      Write-Host "  $key does not exist"
      continue
    }
    foreach ($item in @(Get-Item $key) + @(Get-ChildItem $key -Recurse)) {
      $names = @($item.GetValueNames())
      if ($names.Count -eq 0) { Write-Host "  $($item.Name) (no values)" }
      foreach ($name in $names) { Write-Host "  $($item.Name)\$name = $($item.GetValue($name))" }
    }
  }
}

function Show-State([string]$When) {
  Write-Host "===== Defender $When"
  Get-Service WinDefend, WdNisSvc, Sense -ErrorAction SilentlyContinue |
    Format-Table Name, Status, StartType -AutoSize | Out-String -Width 200 | Write-Host
  try {
    Get-MpComputerStatus | Select-Object AMRunningMode, AMServiceEnabled, AntivirusEnabled,
      AntispywareEnabled, RealTimeProtectionEnabled, OnAccessProtectionEnabled,
      BehaviorMonitorEnabled, IoavProtectionEnabled, NISEnabled, IsTamperProtected,
      AMProductVersion, AMEngineVersion, AntivirusSignatureVersion, AntivirusSignatureLastUpdated |
      Format-List | Out-String -Width 200 | Write-Host
  } catch {
    Write-Host "Get-MpComputerStatus answered: $($_.Exception.Message)"
  }
  Get-MpPreference | Select-Object DisableRealtimeMonitoring, DisableScriptScanning,
    DisableBehaviorMonitoring, DisableIOAVProtection, DisableBlockAtFirstSeen,
    DisableArchiveScanning, DisableIntrusionPreventionSystem, MAPSReporting,
    SubmitSamplesConsent, CloudBlockLevel, PUAProtection, EnableNetworkProtection,
    EnableControlledFolderAccess, ExclusionPath, ExclusionProcess, ExclusionExtension |
    Format-List | Out-String -Width 200 | Write-Host
  Write-Host 'Attack surface reduction rules:'
  $inEffect = Get-RulesInEffect
  if ($inEffect.Count -eq 0) { Write-Host '  none' }
  foreach ($id in $inEffect.Keys) {
    $name = if ($Rules.Contains($id)) { $Rules[$id] } else { '(another rule)' }
    Write-Host "  $id  $($RuleModes[$inEffect[$id]])  $name"
  }
  Show-Policies
}

# Runs one change and prints what the system answered. Returns whether it
# was accepted.
function Invoke-Change([string]$What, [scriptblock]$Change) {
  try {
    & $Change
    Write-Host "  accepted: $What"
    $true
  } catch {
    Write-Host "  REFUSED: $What. The system answered: $($_.Exception.Message)"
    $false
  }
}

function Enable-Protection {
  Show-State 'before'

  Write-Host '===== Turning protection on'
  $changes = [ordered]@{
    'real-time monitoring on' = { Set-MpPreference -DisableRealtimeMonitoring $false -ErrorAction Stop }
    'script scanning on' = { Set-MpPreference -DisableScriptScanning $false -ErrorAction Stop }
    'behavior monitoring on' = { Set-MpPreference -DisableBehaviorMonitoring $false -ErrorAction Stop }
    'scanning of downloaded files and attachments (IOAV) on' = { Set-MpPreference -DisableIOAVProtection $false -ErrorAction Stop }
    'block at first sight on' = { Set-MpPreference -DisableBlockAtFirstSeen $false -ErrorAction Stop }
    'archive scanning on' = { Set-MpPreference -DisableArchiveScanning $false -ErrorAction Stop }
    'network inspection on' = { Set-MpPreference -DisableIntrusionPreventionSystem $false -ErrorAction Stop }
    'cloud protection on, as a new Windows install has it' = { Set-MpPreference -MAPSReporting Advanced -ErrorAction Stop }
    'safe samples sent, as a new Windows install has it' = { Set-MpPreference -SubmitSamplesConsent SendSafeSamples -ErrorAction Stop }
  }
  foreach ($what in $changes.Keys) { [void](Invoke-Change $what $changes[$what]) }

  # Group Policy values that turn protection off or exclude folders would
  # win over the preferences, so they go too.
  foreach ($key in $PolicyKeys) {
    if (-not (Test-Path $key)) { continue }
    foreach ($item in @(Get-Item $key) + @(Get-ChildItem $key -Recurse)) {
      foreach ($name in @($item.GetValueNames())) {
        $value = $item.GetValue($name)
        $off = ($name -like 'Disable*' -and "$value" -ne '0') -or
          ($name -eq 'ForceDefenderPassiveMode' -and "$value" -ne '0') -or
          ($item.PSChildName -in 'Paths', 'Processes', 'Extensions' -and $item.Name -like '*\Exclusions\*')
        if ($off) {
          $path = $item.PSPath
          [void](Invoke-Change "remove the policy value $($item.Name)\$name ($value)" {
            Remove-ItemProperty -Path $path -Name $name -ErrorAction Stop
          }.GetNewClosure())
        }
      }
    }
  }

  foreach ($exclusion in @(Get-Exclusions)) {
    $kind = $exclusion.Kind
    $value = $exclusion.Value
    [void](Invoke-Change "remove the $kind exclusion $value" {
      $remove = @{ $kind = $value }
      Remove-MpPreference @remove -ErrorAction Stop
    }.GetNewClosure())
  }

  foreach ($id in $Rules.Keys) {
    [void](Invoke-Change "attack surface reduction rule $id in block mode ($($Rules[$id]))" {
      Add-MpPreference -AttackSurfaceReductionRules_Ids $id -AttackSurfaceReductionRules_Actions Enabled -ErrorAction Stop
    }.GetNewClosure())
  }

  # The service takes a moment to apply what it was told.
  $deadline = (Get-Date).AddSeconds(60)
  do {
    Start-Sleep -Seconds 5
    $status = Get-MpComputerStatus
  } until (($status.RealTimeProtectionEnabled -and $status.BehaviorMonitorEnabled -and
      $status.IoavProtectionEnabled -and $status.OnAccessProtectionEnabled) -or (Get-Date) -gt $deadline)

  Show-State 'after'

  $status = Get-MpComputerStatus
  $preference = Get-MpPreference
  $inEffect = Get-RulesInEffect
  $missing = @()
  if ($status.AMRunningMode -ne 'Normal') { $missing += "Defender runs in $($status.AMRunningMode) mode, not Normal" }
  foreach ($flag in 'AntivirusEnabled', 'RealTimeProtectionEnabled', 'OnAccessProtectionEnabled', 'BehaviorMonitorEnabled', 'IoavProtectionEnabled') {
    if (-not $status.$flag) { $missing += "$flag is $($status.$flag)" }
  }
  if ($preference.DisableScriptScanning) { $missing += 'script scanning is off' }
  foreach ($exclusion in @(Get-Exclusions)) { $missing += "the $($exclusion.Kind) exclusion $($exclusion.Value) remains" }
  if ($inEffect[$Required] -ne 1) { $missing += "the rule $Required ($($Rules[$Required])) is not in block mode" }
  foreach ($id in $Rules.Keys) {
    if ($id -ne $Required -and $inEffect[$id] -ne 1) {
      Write-Host "::warning::The rule $id ($($Rules[$id])) could not be put in block mode on this runner"
    }
  }
  if ($missing.Count -gt 0) {
    foreach ($line in $missing) { Write-Host "::error::$line" }
    throw 'Defender protection could not be turned on as asked'
  }
  Set-Content -Path $OnSince -Value (Get-Date).ToString('o')
  Write-Host 'Defender protection is on as asked.'
}

switch ($Stage) {
  'state' { Show-State 'as the runner image left it' }
  'on' { Enable-Protection }
}
exit 0
