# The update rehearsal on Windows, one stage per call:
#
#   windows.ps1 install   run the 1.0.0 installer, then read what it installed
#   windows.ps1 serve     serve build-1.1.0 with the guide's npx command
#   windows.ps1 update    Help > About > Check for Updates, Download, Restart
#   windows.ps1 check     1.1.0 replaced 1.0.0 and runs; the logs agree
#   windows.ps1 npx       the guide's hint for a PowerShell that blocks scripts
#   windows.ps1 collect   stop everything and print the logs
#
# It follows "Rehearse an update locally" in vignettes/auto-updates.qmd and
# expects the two builds that build.R leaves under $RUNNER_TEMP/update-rehearsal.
# Written for Windows PowerShell 5.1, the PowerShell a Windows user has.
#
# The installed app cannot be driven by Playwright, since its fuses turn off
# --inspect. The menu and the dialogs are found and pressed through UI
# Automation instead, as a screen reader would.

param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('install', 'serve', 'update', 'check', 'npx', 'collect')]
  [string]$Stage
)

$ErrorActionPreference = 'Stop'

$Slug = 'shinyelectron-update-rehearsal'
$AppName = 'Update Rehearsal'
$Work = Join-Path $env:RUNNER_TEMP 'update-rehearsal'
$Evidence = Join-Path $Work 'evidence'
$ServerLog = Join-Path $Evidence 'server.log'
$ServerErrors = Join-Path $Evidence 'server-errors.log'
$ServerPid = Join-Path $Evidence 'server.pid'
$RestartPressed = Join-Path $Evidence 'restart-pressed.txt'
# Where the guide says the logs are: %APPDATA%\<slug>\logs.
$GuideLogs = Join-Path $env:APPDATA (Join-Path $Slug 'logs')

New-Item -ItemType Directory -Force -Path $Evidence | Out-Null

function Stop-Rehearsal([string]$Message) {
  Write-Host "::error::$Message"
  throw $Message
}

# Runs $Test every second until it returns something, or gives up.
function Wait-Until([scriptblock]$Test, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ($true) {
    $value = & $Test
    if ($value) { return $value }
    if ((Get-Date) -gt $deadline) { return $null }
    Start-Sleep -Seconds 1
  }
}

# The app's log folder. electron-log and the shell both write under the app's
# own data folder, which Electron names after the app. The folder under the
# product name is looked at too, so that a wrong guide shows up as a wrong
# folder and not as a missing log.
function Get-Logs {
  foreach ($name in $Slug, $AppName) {
    $folder = Join-Path $env:APPDATA (Join-Path $name 'logs')
    if (Test-Path $folder) { return $folder }
  }
  $GuideLogs
}

# The shell's own log, one file a day.
function Get-AppLog { Join-Path (Get-Logs) 'app-*.log' }

# The updater's log, which electron-log writes.
function Get-UpdaterLog { Join-Path (Get-Logs) 'main.log' }

function Dist([string]$Version) {
  Join-Path $Work "build-$Version\electron-app\dist"
}

function Installer([string]$Version) {
  Join-Path (Dist $Version) "$Slug-Setup-$Version-x64.exe"
}

# Text files other programs may still be writing.
function Read-Shared([string]$Pattern) {
  $text = ''
  foreach ($file in @(Get-Item -Path $Pattern -ErrorAction SilentlyContinue)) {
    try {
      $stream = New-Object System.IO.FileStream($file.FullName, 'Open', 'Read', 'ReadWrite,Delete')
      $reader = New-Object System.IO.StreamReader($stream)
      $text += $reader.ReadToEnd()
      $reader.Dispose()
    } catch {
      Write-Host "Could not read $($file.FullName): $($_.Exception.Message)"
    }
  }
  $text
}

function Test-Log([string]$Pattern, [string]$Text) {
  (Read-Shared $Pattern).Contains($Text)
}

function Show-File([string]$Title, [string]$Pattern) {
  Write-Host ''
  Write-Host "----- $Title"
  $text = Read-Shared $Pattern
  if ($text) { Write-Host $text.TrimEnd() } else { Write-Host '(nothing)' }
  Write-Host '-----'
}

# What the installer registered: the entry under Apps > Installed apps.
function Get-Installed {
  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($key in Get-ChildItem $root) {
      # An entry of some other program that cannot be read is not ours.
      $entry = $null
      try { $entry = Get-ItemProperty -Path $key.PSPath -ErrorAction Stop } catch { }
      if (-not $entry) { continue }
      $names = $entry.PSObject.Properties.Name
      if (($names -contains 'DisplayName') -and ($entry.DisplayName -like "$AppName*") -and
          ($names -contains 'UninstallString') -and ($entry.UninstallString -match '^"([^"]+)"')) {
        $folder = Split-Path -Parent $Matches[1]
        return [pscustomobject]@{
          Key = $key.Name
          DisplayName = $entry.DisplayName
          DisplayVersion = $entry.DisplayVersion
          Folder = $folder
          Exe = Join-Path $folder "$Slug.exe"
        }
      }
    }
  }
  $null
}

function Get-ExeVersion([string]$Exe) {
  if (Test-Path $Exe) { (Get-Item $Exe).VersionInfo.ProductVersion } else { $null }
}

function Get-AppProcesses {
  @(Get-Process -Name $Slug -ErrorAction SilentlyContinue)
}

function Stop-Tree([int]$Id) {
  $ErrorActionPreference = 'Continue'
  & taskkill.exe /F /T /PID $Id 2>&1 | Out-Null
}

function Stop-App {
  foreach ($process in Get-AppProcesses) { Stop-Tree $process.Id }
}

function Stop-Server {
  if (Test-Path $ServerPid) {
    Stop-Tree ([int](Get-Content $ServerPid))
    Remove-Item $ServerPid -Force
  }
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

# ---------------------------------------------------------------------------
# Windows and what is in them
# ---------------------------------------------------------------------------

$DesktopSource = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace Rehearsal {
  public class TopWindow {
    public IntPtr Handle;
    public int ProcessId;
    public bool Visible;
    public string Title;
    public string ClassName;
  }

  public static class Desktop {
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    // True when the thread that owns the window has not taken a message for
    // five seconds: for Electron's main window, a stalled main process.
    [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);

    // Every top-level window, dialogs that another window owns included.
    public static List<TopWindow> Windows() {
      var found = new List<TopWindow>();
      EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
        uint processId;
        GetWindowThreadProcessId(hwnd, out processId);
        var title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        var className = new StringBuilder(256);
        GetClassName(hwnd, className, className.Capacity);
        found.Add(new TopWindow {
          Handle = hwnd, ProcessId = (int)processId, Visible = IsWindowVisible(hwnd),
          Title = title.ToString(), ClassName = className.ToString()
        });
        return true;
      }, IntPtr.Zero);
      return found;
    }

    public static void Click(int x, int y) {
      SetCursorPos(x, y);
      mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }

    public static void Key(byte key) {
      keybd_event(key, 0, 0, UIntPtr.Zero);
      keybd_event(key, 0, 0x0002, UIntPtr.Zero);
    }
  }
}
'@

function Initialize-Desktop {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -TypeDefinition $DesktopSource
}

function Save-Screenshot([string]$Name) {
  try {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save((Join-Path $Evidence "$Name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
  } catch {
    Write-Host "No screenshot for ${Name}: $($_.Exception.Message)"
  }
}

# The app's visible top-level windows: its main window, an open menu, a dialog.
function Get-AppWindows {
  $ids = @(Get-AppProcesses | ForEach-Object { $_.Id })
  @([Rehearsal.Desktop]::Windows() | Where-Object { $_.Visible -and ($ids -contains $_.ProcessId) })
}

function Get-MainWindow {
  Get-AppWindows | Where-Object { $_.ClassName -eq 'Chrome_WidgetWin_1' -and $_.Title } | Select-Object -First 1
}

# A message box of the app by its title.
function Get-Dialog([string]$Title) {
  Get-AppWindows | Where-Object { $_.Title -eq $Title } | Select-Object -First 1
}

function Get-Element($Window) {
  try {
    [System.Windows.Automation.AutomationElement]::FromHandle($Window.Handle)
  } catch {
    $null
  }
}

# The first element with this exact name: in one window, or in any of the app's.
function Find-Named([string]$Name, $Window = $null) {
  $condition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty, $Name)
  $windows = if ($Window) { @($Window) } else { Get-AppWindows }
  foreach ($one in $windows) {
    $root = Get-Element $one
    if (-not $root) { continue }
    try {
      $found = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
      if ($found) { return $found }
    } catch { }
  }
  $null
}

# The kind and name of everything in a window, as UI Automation reports it.
function Get-Contents($Window, [int]$Most = 300) {
  $root = Get-Element $Window
  if (-not $root) { return @() }
  $lines = @()
  try {
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($element in $all) {
      $kind = $element.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
      $lines += "${kind}: $($element.Current.Name)"
      if ($lines.Count -ge $Most) { break }
    }
  } catch {
    $lines += "(could not read: $($_.Exception.Message))"
  }
  $lines
}

function Show-Windows {
  $front = [Rehearsal.Desktop]::GetForegroundWindow()
  foreach ($window in Get-AppWindows) {
    $mark = if ($window.Handle -eq $front) { ' (in front)' } else { '' }
    Write-Host "Window [$($window.ClassName)] '$($window.Title)'$mark"
    foreach ($line in Get-Contents $window 80) { Write-Host "    $line" }
  }
}

# The app's processes and everything they started, R and taskkill among them,
# with what they were started with; whether the app's windows still answer;
# and the state of the main process's first thread. For a handover that stalls.
function Show-AppState {
  Write-Host ''
  Write-Host "----- The app's processes and what they started, at $((Get-Date).ToUniversalTime().ToString('o'))"
  $all = @(Get-CimInstance Win32_Process)
  $ids = @($all | Where-Object { $_.Name -eq "$Slug.exe" -or $_.Name -like "$Slug-Setup-*" } | ForEach-Object { [int]$_.ProcessId })
  do {
    $more = @($all | Where-Object { ($ids -contains [int]$_.ParentProcessId) -and -not ($ids -contains [int]$_.ProcessId) } |
        ForEach-Object { [int]$_.ProcessId })
    $ids += $more
  } while ($more.Count -gt 0)
  $shown = @($all | Where-Object { ($ids -contains [int]$_.ProcessId) -or $_.Name -match '^(Rscript|Rterm|R|taskkill)\.exe$' })
  if ($shown.Count -eq 0) { Write-Host '(none)' }
  foreach ($process in $shown) {
    $cpu = [math]::Round(([double]$process.KernelModeTime + [double]$process.UserModeTime) / 1e7, 1)
    $line = "$($process.Name)  pid $($process.ProcessId)  parent $($process.ParentProcessId)  started $($process.CreationDate.ToUniversalTime().ToString('o'))  cpu ${cpu}s"
    Write-Host $line
    $command = "$($process.CommandLine)"
    if ($command.Length -gt 300) { $command = $command.Substring(0, 300) + '...' }
    if ($command) { Write-Host "    $command" }
  }
  foreach ($window in [Rehearsal.Desktop]::Windows()) {
    if ($window.Visible -and ($ids -contains $window.ProcessId) -and $window.Title) {
      Write-Host "Window '$($window.Title)' of pid $($window.ProcessId): hung $([Rehearsal.Desktop]::IsHungAppWindow($window.Handle))"
    }
  }
  $main = @(Get-AppProcesses | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }) | Select-Object -First 1
  if ($main) {
    $thread = $main.Threads | Select-Object -First 1
    $wait = if ("$($thread.ThreadState)" -eq 'Wait') { ", waiting for $($thread.WaitReason)" } else { '' }
    Write-Host "The main process, pid $($main.Id): $($main.Threads.Count) threads; its first thread is $($thread.ThreadState)$wait, cpu $([math]::Round($thread.TotalProcessorTime.TotalSeconds, 1))s"
  }
  Write-Host '-----'
}

# The call stack of the app's main thread, read by a debugger that attaches
# without stopping the process, when the machine has one. Only Windows' own
# symbols are fetched, so frames in the app show as offsets.
function Show-MainStack {
  $main = @(Get-AppProcesses | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }) | Select-Object -First 1
  if (-not $main) { return }
  $cdb = @("${env:ProgramFiles(x86)}\Windows Kits\10\Debuggers\x64\cdb.exe",
      "$env:ProgramFiles\Windows Kits\10\Debuggers\x64\cdb.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $cdb) {
    Write-Host 'This machine has no debugger (cdb.exe), so the main thread gives no call stack.'
    return
  }
  $symbols = Join-Path $env:RUNNER_TEMP 'symbols'
  Write-Host ''
  Write-Host "----- The call stack of the app's main thread, pid $($main.Id), from $cdb"
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $cdb
  $info.Arguments = "-pv -p $($main.Id) -y `"srv*$symbols*https://msdl.microsoft.com/download/symbols`" -c `"~0kn 50; q`""
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.CreateNoWindow = $true
  $debugger = [System.Diagnostics.Process]::Start($info)
  $output = $debugger.StandardOutput.ReadToEndAsync()
  $errors = $debugger.StandardError.ReadToEndAsync()
  if (-not $debugger.WaitForExit(240000)) {
    $debugger.Kill()
    Write-Host '(the debugger took more than four minutes and was stopped)'
  }
  Write-Host $output.Result.TrimEnd()
  if ($errors.Result.Trim()) { Write-Host $errors.Result.TrimEnd() }
  Write-Host '-----'
}

function Show-Dialog($Dialog) {
  Write-Host "Dialog '$($Dialog.Title)':"
  $contents = Get-Contents $Dialog
  foreach ($line in $contents) { Write-Host "    $line" }
  $contents
}

# Asks UI Automation to activate an element, the way a screen reader does.
# Returns how it was asked, or nothing when the element offers no way. A call
# that raises an error may still have worked, so the caller looks either way.
function Invoke-Element($Element) {
  $pattern = $null
  $how = $null
  try {
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
      $how = 'UI Automation Invoke'
      $pattern.Invoke()
    } elseif ($Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
      $how = 'UI Automation Expand'
      $pattern.Expand()
    }
  } catch {
    Write-Host "    UI Automation raised: $($_.Exception.Message)"
  }
  $how
}

function Invoke-Click($Element) {
  try {
    $box = $Element.Current.BoundingRectangle
    if ($box.IsEmpty) { return $null }
    [Rehearsal.Desktop]::Click([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2))
    'a mouse click'
  } catch {
    Write-Host "    Could not click it: $($_.Exception.Message)"
    $null
  }
}

# Chooses a menu item or a button: $Find returns it and $Done says when it
# has taken effect. UI Automation goes first. A mouse click on the same
# element, then the keys a person would press, follow if nothing happened.
function Select-Control([string]$Label, [scriptblock]$Find, [scriptblock]$Done, [byte[]]$Keys = @()) {
  $ways = @('automation', 'mouse')
  if ($Keys.Count -gt 0) { $ways += 'keys' }
  foreach ($way in $ways) {
    $how = $null
    if ($way -eq 'keys') {
      $main = Get-MainWindow
      if ($main) { [void][Rehearsal.Desktop]::SetForegroundWindow($main.Handle) }
      foreach ($key in $Keys) {
        [Rehearsal.Desktop]::Key($key)
        Start-Sleep -Milliseconds 300
      }
      $how = 'the keyboard'
    } else {
      $element = Wait-Until $Find 15
      if (-not $element) {
        Write-Host "    $Label is not among the app's windows"
        continue
      }
      if ($way -eq 'automation') { $how = Invoke-Element $element } else { $how = Invoke-Click $element }
    }
    if (-not $how) { continue }
    $result = Wait-Until $Done 15
    if ($result) {
      Write-Host "Chose $Label with $how"
      return $result
    }
    Write-Host "    $Label did not answer $how"
  }
  Save-Screenshot "stuck-at-$($Label -replace '[^A-Za-z]', '-')"
  Show-Windows
  Stop-Rehearsal "Could not choose $Label"
}

# ---------------------------------------------------------------------------
# Stages
# ---------------------------------------------------------------------------

function Invoke-Install {
  foreach ($version in '1.0.0', '1.1.0') {
    Write-Host "build-$version/electron-app/dist:"
    Get-ChildItem (Dist $version) | ForEach-Object { Write-Host ("  {0,12}  {1}" -f $_.Length, $_.Name) }
    # The names the guide gives: <slug>-Setup-<version>-x64.exe beside latest.yml.
    foreach ($file in (Installer $version), (Join-Path (Dist $version) 'latest.yml')) {
      if (-not (Test-Path $file)) { Stop-Rehearsal "The build did not write $file" }
    }
  }
  Show-File 'build-1.1.0/electron-app/dist/latest.yml, the manifest to be served' (Join-Path (Dist '1.1.0') 'latest.yml')

  # Unsigned: no certificate reaches the build, and Windows finds no signature.
  foreach ($name in 'CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD') {
    if (Test-Path "Env:$name") { Stop-Rehearsal "$name is set, so the build may be signed" }
  }
  foreach ($version in '1.0.0', '1.1.0') {
    $signature = Get-AuthenticodeSignature (Installer $version)
    Write-Host "Signature of the $version installer: $($signature.Status)"
    if ($signature.Status -ne 'NotSigned') { Stop-Rehearsal "The $version installer is signed" }
  }

  Write-Host "Running $(Installer '1.0.0') /S"
  $setup = Start-Process -FilePath (Installer '1.0.0') -ArgumentList '/S' -Wait -PassThru
  if ($setup.ExitCode -ne 0) { Stop-Rehearsal "The installer ended with exit code $($setup.ExitCode)" }

  $installed = Wait-Until { Get-Installed } 60
  if (-not $installed) { Stop-Rehearsal 'The installer registered no installed app' }
  $installed | Format-List | Out-String | Write-Host
  if (-not (Test-Path $installed.Exe)) {
    Get-ChildItem $installed.Folder | ForEach-Object { Write-Host "  $($_.Name)" }
    Stop-Rehearsal "The installed app has no $($installed.Exe)"
  }
  $version = Get-ExeVersion $installed.Exe
  Write-Host "Product version of $($installed.Exe): $version"
  if ($installed.DisplayVersion -ne '1.0.0' -or $version -notmatch '^1\.0\.0(\.0)?$') {
    Stop-Rehearsal "Expected 1.0.0 to be installed, found $($installed.DisplayVersion) and $version"
  }
  $signature = Get-AuthenticodeSignature $installed.Exe
  Write-Host "Signature of the installed app: $($signature.Status)"
  if ($signature.Status -ne 'NotSigned') { Stop-Rehearsal 'The installed app is signed' }

  # A signed build names its publisher here, and the updater then accepts
  # only an update signed by that publisher. An unsigned build names none.
  $config = Join-Path $installed.Folder 'resources\app-update.yml'
  Show-File "$config of the installed 1.0.0" $config
  $text = Read-Shared $config
  if (-not $text) { Stop-Rehearsal "$config is missing or empty" }
  if ($text -match 'publisherName') { Stop-Rehearsal 'app-update.yml names a publisher, so this build is not unsigned' }
  if ($text -notmatch 'provider:\s*generic' -or $text -notmatch 'url:\s*http://127\.0\.0\.1:8080/') {
    Stop-Rehearsal 'app-update.yml does not point at http://127.0.0.1:8080/'
  }
  Write-Host 'app-update.yml has no publisherName.'
}

function Invoke-Serve {
  Write-Host "Windows PowerShell $($PSVersionTable.PSVersion)"
  Write-Host "npx is $((Get-Command npx).Source)"
  Get-ExecutionPolicy -List | Format-Table -AutoSize | Out-String | Write-Host

  # The guide's command line as it is typed at a PowerShell prompt, in the
  # folder that holds build-1.1.0. cmd.exe is only there to write what the
  # server prints to files: started this way the server holds none of this
  # step's own output, so it lives on when the step ends.
  Write-Host "PS $Work> $env:SERVE_COMMAND"
  $typed = "powershell.exe -NoProfile -Command $env:SERVE_COMMAND"
  $server = Start-Process -FilePath $env:ComSpec `
    -ArgumentList "/d /c `"$typed > `"$ServerLog`" 2> `"$ServerErrors`"`"" `
    -WorkingDirectory $Work -WindowStyle Hidden -PassThru
  Set-Content -Path $ServerPid -Value $server.Id

  $answered = Wait-Until {
    if ($server.HasExited) { return 'exited' }
    try {
      (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8080/' -TimeoutSec 5).StatusCode -eq 200
    } catch {
      $false
    }
  } 180
  Show-File 'What the server has printed' $ServerLog
  Show-File 'What the server has printed as errors' $ServerErrors
  if ($answered -ne $true) { Stop-Rehearsal 'The server did not start answering on http://127.0.0.1:8080/' }
  Write-Host 'The server answers on http://127.0.0.1:8080/'
}

function Invoke-Update {
  Initialize-Desktop
  $installed = Get-Installed
  if (-not $installed) { Stop-Rehearsal 'Nothing is installed' }

  Write-Host "Starting $($installed.Exe)"
  Start-Process -FilePath $installed.Exe
  $main = Wait-Until { Get-MainWindow } 120
  if (-not $main) { Stop-Rehearsal 'The installed app showed no window' }
  Write-Host "Its window: '$($main.Title)'"

  # A real start: the app's own R serves the Shiny app.
  if (-not (Wait-Until { Test-Log (Get-AppLog) 'Server ready on port' } 300)) {
    Save-Screenshot 'no-server'
    Stop-Rehearsal 'The Shiny app did not start in the installed app'
  }
  Write-Host 'The Shiny app is running in the installed 1.0.0.'
  # The check the app makes by itself three seconds after it starts.
  if (Wait-Until { Test-Log (Get-UpdaterLog) 'Found version 1.1.0' } 60) {
    Write-Host 'The startup check found 1.1.0.'
  } else {
    Write-Host 'The startup check has not found 1.1.0.'
  }
  [void][Rehearsal.Desktop]::SetForegroundWindow($main.Handle)
  Start-Sleep -Seconds 2
  Save-Screenshot '1-app-1.0.0'

  # Help > About. The keys: Alt to reach the menu bar, End for its last menu
  # and Down to open it, then Up for the menu's last item and Enter.
  [void](Select-Control 'Help' { Find-Named 'Help' } { Find-Named 'About' } ([byte[]](0x12, 0x23, 0x28)))
  Save-Screenshot '2-help-menu'
  $about = Select-Control 'About' { Find-Named 'About' } { Get-Dialog "About $AppName" } ([byte[]](0x26, 0x0D))
  Start-Sleep -Seconds 1
  Save-Screenshot '3-about'
  $contents = Show-Dialog $about
  if (-not ($contents -match 'Version 1\.0\.0')) { Stop-Rehearsal 'The About box does not say Version 1.0.0' }

  # Check for Updates
  $answer = Select-Control 'Check for Updates' { Find-Named 'Check for Updates' $about } { Get-Dialog 'Check for Updates' }
  Start-Sleep -Seconds 1
  Save-Screenshot '4-check-for-updates'
  $contents = Show-Dialog $answer
  if (-not ($contents -match 'Version 1\.1\.0 is available')) {
    Stop-Rehearsal 'Check for Updates did not answer "Version 1.1.0 is available"'
  }

  # Download
  [void](Select-Control 'Download' { Find-Named 'Download' $answer } { -not (Get-Dialog 'Check for Updates') })
  Write-Host 'Waiting for the download...'
  $next = Wait-Until {
    $ready = Get-Dialog 'Update Ready'
    if ($ready) { return $ready }
    # The app reports a failed download in another Check for Updates box.
    Get-Dialog 'Check for Updates'
  } 600
  Start-Sleep -Seconds 1
  Save-Screenshot '5-after-download'
  if (-not $next) {
    Show-Windows
    Stop-Rehearsal 'The app did not ask to restart within ten minutes of Download'
  }
  $contents = Show-Dialog $next
  if ($next.Title -ne 'Update Ready') { Stop-Rehearsal "The download failed: $($contents -join ' | ')" }

  # Restart
  Set-Content -Path $RestartPressed -Value (Get-Date).ToString('o')
  Write-Host "The app's processes before Restart: $((Get-AppProcesses | ForEach-Object { $_.Id }) -join ', ')"
  [void](Select-Control 'Restart' { Find-Named 'Restart' $next } { -not (Get-Dialog 'Update Ready') })
  Write-Host 'Restart chosen. The app hands over to the installer it downloaded.'
}

function Invoke-Check {
  Initialize-Desktop
  $pressed = [datetime]::Parse((Get-Content $RestartPressed), $null, [System.Globalization.DateTimeStyles]::RoundtripKind)

  # Restart stops the app's R, waiting ten seconds at most (the default
  # lifecycle.shutdown_timeout), and then hands over to the installer, which
  # electron-updater logs.
  $handover = 'Install on explicit quitAndInstall'
  $stalled = $null
  if (Wait-Until { Test-Log (Get-UpdaterLog) $handover } 90) {
    Write-Host 'The app handed over to the installer it downloaded.'
  } else {
    $stalled = 'The app did not hand over to the installer within 90 seconds of Restart'
    Write-Host "::error::$stalled"
    Save-Screenshot '6-no-handover'
    Show-AppState
    Show-MainStack
    Show-File "The app's own log" (Get-AppLog)
    # On Windows the app stops its R with taskkill and waits for it. If a
    # taskkill the app started is still there, end it and see whether the
    # app goes on: this only locates the stall, since a person would not
    # know to do it, and the step fails either way.
    $appIds = @(Get-AppProcesses | ForEach-Object { $_.Id })
    $kills = @(Get-CimInstance Win32_Process -Filter "Name = 'taskkill.exe'" |
        Where-Object { $appIds -contains [int]$_.ParentProcessId })
    if ($kills.Count -eq 0) { Stop-Rehearsal "$stalled, and no taskkill of the app's is running" }
    foreach ($kill in $kills) {
      Write-Host "Ending taskkill.exe, pid $($kill.ProcessId), which the app started at $($kill.CreationDate.ToUniversalTime().ToString('o'))"
      Stop-Process -Id $kill.ProcessId -Force
    }
    if (-not (Wait-Until { Test-Log (Get-UpdaterLog) $handover } 60)) {
      Show-AppState
      Show-File "The app's own log" (Get-AppLog)
      Stop-Rehearsal "$stalled, nor within 60 seconds of ending its taskkill"
    }
    Write-Host "The app handed over to the installer once its taskkill was ended. The rest is checked as usual; the step fails at the end."
  }

  # The installed app IS 1.1.0: the installed apps entry and the program file.
  $installed = Wait-Until {
    $now = Get-Installed
    if ($now -and $now.DisplayVersion -eq '1.1.0' -and (Get-ExeVersion $now.Exe) -match '^1\.1\.0(\.0)?$') { $now }
  } 600
  Save-Screenshot '6-after-restart'
  $now = Get-Installed
  if ($now) {
    $now | Format-List | Out-String | Write-Host
    Write-Host "Product version of $($now.Exe): $(Get-ExeVersion $now.Exe)"
  }
  if (-not $installed) {
    Show-AppState
    Stop-Rehearsal 'The installed app is not 1.1.0 ten minutes after Restart'
  }
  Write-Host 'The installed app is 1.1.0.'

  # And it is running again: a new process of the installed program with a window.
  $running = Wait-Until {
    @(Get-AppProcesses | Where-Object { $_.StartTime -gt $pressed.ToLocalTime() -and $_.Path -eq $installed.Exe })
  } 300
  if (-not $running) {
    Show-Windows
    Stop-Rehearsal 'The app did not start again after the update'
  }
  $main = Wait-Until { Get-MainWindow } 120
  Save-Screenshot '7-app-1.1.0'
  if (-not $main) { Stop-Rehearsal 'The updated app runs but shows no window' }
  Write-Host "The app runs again: process $(($running | ForEach-Object { $_.Id }) -join ', '), started $($running[0].StartTime.ToString('o')), window '$($main.Title)'."

  # The restarted app says it is 1.1.0, and its own check finds nothing newer.
  if (-not (Wait-Until { Test-Log (Get-AppLog) 'Version: 1.1.0' } 120)) {
    Stop-Rehearsal 'The restarted app did not log "Version: 1.1.0"'
  }
  if (-not (Wait-Until { Test-Log (Get-UpdaterLog) 'Update for version 1.1.0 is not available' } 120)) {
    Stop-Rehearsal 'The restarted app did not check for updates as version 1.1.0'
  }
  Write-Host 'The restarted app logs version 1.1.0 and finds no newer update.'

  Stop-App
  Stop-Server

  # The app's updater log shows the update found and downloaded.
  $logs = Get-Logs
  Write-Host "The app's logs are in $logs"
  if ($logs -ne $GuideLogs) { Stop-Rehearsal "The guide says the logs are in $GuideLogs" }
  $updater = Read-Shared (Get-UpdaterLog)
  foreach ($line in 'Found version 1.1.0', 'New version 1.1.0 has been downloaded', 'Update downloaded') {
    if (-not $updater.Contains($line)) { Stop-Rehearsal "The updater log $(Get-UpdaterLog) lacks: $line" }
    Write-Host "The updater log has: $line"
  }

  # The server's log shows the manifest request and the installer download.
  $server = Read-Shared $ServerLog
  foreach ($request in '"GET /latest.yml', "`"GET /$Slug-Setup-1.1.0-x64.exe") {
    if (-not $server.Contains($request)) { Stop-Rehearsal "The server log lacks a request for $request" }
    Write-Host "The server log has: $request"
  }
  if ($stalled) { Stop-Rehearsal $stalled }
}

# "If PowerShell refuses to run npx because running scripts is disabled, type
# npx.cmd in its place." Tried in both PowerShells under the policy that
# blocks scripts, which is the default on Windows clients. What happens is
# recorded as it is; only a hint that does not help fails the step.
function Invoke-Npx {
  Write-Host 'What npx means in PowerShell, in the order PowerShell tries them:'
  Get-Command npx -All -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host "  $($_.CommandType)  $($_.Source)" }
  # The message, without the spaces and line breaks PowerShell wraps it with.
  $refusal = 'runningscriptsisdisabled'
  $wrong = @()
  foreach ($shell in 'powershell.exe', 'pwsh.exe') {
    if (-not (Get-Command $shell -ErrorAction SilentlyContinue)) {
      Write-Host "$shell is not on this machine"
      continue
    }
    $policy = Invoke-Captured $shell '-NoProfile -ExecutionPolicy Restricted -Command Get-ExecutionPolicy'
    Write-Host ''
    Write-Host "$shell -NoProfile -ExecutionPolicy Restricted: the policy in effect is $($policy.Output)"
    foreach ($command in 'npx --version', 'npx.cmd --version') {
      $result = Invoke-Captured $shell "-NoProfile -ExecutionPolicy Restricted -Command $command"
      Write-Host "  > $command"
      Write-Host "    exit code $($result.ExitCode)"
      if ($result.Output) { Write-Host "    output: $($result.Output)" }
      if ($result.Errors) { Write-Host "    error:  $(($result.Errors -split "`r?`n" | Where-Object { $_ }) -join ' ')" }
      $refused = ($result.Errors -replace '\s+', '') -match $refusal
      if ($command -eq 'npx --version') {
        if ($result.ExitCode -eq 0) {
          Write-Host "::warning::$shell ran npx under the Restricted policy, so the hint was not needed here"
        } elseif (-not $refused) {
          Write-Host "::warning::$shell refused npx, but not because running scripts is disabled"
        } else {
          Write-Host '    npx is refused because running scripts is disabled, as the guide says.'
        }
      } elseif ($result.ExitCode -ne 0 -or $result.Output -notmatch '^\d+\.\d+\.\d+') {
        $wrong += "$shell did not run npx.cmd under the Restricted policy, so the hint does not help"
      } else {
        Write-Host '    npx.cmd runs in its place, as the guide says.'
      }
    }
  }
  if ($wrong.Count -gt 0) { Stop-Rehearsal ($wrong -join '; ') }
}

function Invoke-Collect {
  try {
    Initialize-Desktop
    Save-Screenshot '9-at-the-end'
    Show-Windows
    Show-AppState
  } catch {
    Write-Host "Could not look at the desktop: $($_.Exception.Message)"
  }
  Stop-App
  Stop-Server
  Show-File 'The server: standard output' $ServerLog
  Show-File 'The server: standard error' $ServerErrors
  Write-Host ''
  $logs = Get-Logs
  Write-Host "The app's log folder, ${logs}:"
  Get-ChildItem $logs -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ("  {0,10}  {1}" -f $_.Length, $_.Name) }
  Show-File "The updater's log, main.log" (Get-UpdaterLog)
  Show-File "The app's own log" (Get-AppLog)
  Copy-Item -Path (Join-Path $logs '*') -Destination $Evidence -ErrorAction SilentlyContinue
  $installed = Get-Installed
  if ($installed) {
    Write-Host "Installed at the end: $($installed.DisplayName), version $($installed.DisplayVersion), program file $(Get-ExeVersion $installed.Exe)"
  } else {
    Write-Host 'Nothing is installed at the end.'
  }
}

switch ($Stage) {
  'install' { Invoke-Install }
  'serve' { Invoke-Serve }
  'update' { Invoke-Update }
  'check' { Invoke-Check }
  'npx' { Invoke-Npx }
  'collect' { Invoke-Collect }
}

# A stage that got this far succeeded, whatever the last program it ran
# returned (taskkill, for one, when there was nothing left to stop).
exit 0
