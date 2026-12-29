# Manina's installer, for Windows (x64), in PowerShell:
#
#   irm https://manina.ai/install.ps1 | iex
#
# It downloads the newest release from https://github.com/Manina-AI/manina/releases, checks it against the
# release's SHA256SUMS, and installs it the way install.sh does on macOS and Linux, so `manina update` keeps it up to
# date: %USERPROFILE%\.manina\versions\VERSION, the version in use named in current-version, and the command
# %USERPROFILE%\.manina\bin\manina.cmd, whose folder is put on the user's PATH.
#
# The iPhone's screen comes in over the local network, to native\receiver.exe: Windows Firewall lets it in once a rule
# says so. Making the rule needs an administrator, so Windows asks for one (once); turned down, Windows asks again the
# first time the iPhone mirrors.
#
# MANINA_VERSION=X installs that version; MANINA_HOME another folder than %USERPROFILE%\.manina; MANINA_RELEASE_URL
# where the archives are ({version} is filled in).
# Everything happens inside & { }: run through `irm | iex`, nothing it sets stays in the PowerShell window it was
# typed in.
& {
    Write-Host 'Anonymous Manina stats include install type and result, command names, tasks, device checks, Bluetooth retry counts, how its helper ended and whether you are signed in, have credit and have the current skill, never your text or screens. Opt out with DO_NOT_TRACK=1 or manina telemetry off.'
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest is many times slower drawing its progress bar
    # A throw, not exit: exit would close that window.
    function Fail($message) { throw "manina: $message" }

    # The processor as Windows names it, also from a 32-bit PowerShell. Not RuntimeInformation: Windows PowerShell
    # 5.1 may not have loaded it, and then it is empty.
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne 'AMD64') {
        Fail 'there is a build of Manina for Windows on x64 only'
    }
    $name = 'manina-windows-x64'
    $archive = "$name.zip"
    $wanted = "$env:MANINA_VERSION".TrimStart('v')
    if ($env:MANINA_RELEASE_URL) { $base = $env:MANINA_RELEASE_URL.Replace('{version}', $(if ($wanted) { $wanted } else { 'latest' })) }
    elseif ($wanted) { $base = "https://github.com/Manina-AI/manina/releases/download/v$wanted" }
    else { $base = 'https://github.com/Manina-AI/manina/releases/latest/download' }
    $home_ = if ($env:MANINA_HOME) { $env:MANINA_HOME } else { Join-Path $HOME '.manina' }
    foreach ($dir in 'staging', 'versions', 'bin') { New-Item -ItemType Directory -Force (Join-Path $home_ $dir) | Out-Null }
    $kind = if (-not (Test-Path (Join-Path $home_ 'managed-install.json'))) { 'new' } elseif ($env:MANINA_INSTALL_REASON -eq 'update') { 'update' } else { 'reinstall' }
    function InstallEnded($reason) {
        if ($env:DO_NOT_TRACK -and $env:DO_NOT_TRACK -ne '0') { return }
        $previousNotice = $env:MANINA_INSTALL_NOTICE
        try {
            $current = Get-Content (Join-Path $home_ 'current-version') -ErrorAction Stop
            if ($current -match '^0\.2\.(\d|1[0-3])$') { return }
            $env:MANINA_INSTALL_NOTICE = '7'
            & (Join-Path $home_ 'bin\manina.cmd') __install-ended $kind ps1 $reason | Out-Null
        } catch {} # An install must work even when stats do not.
        finally { $env:MANINA_INSTALL_NOTICE = $previousNotice }
    }
    $stage = Join-Path $home_ "staging\install-$PID"
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
    New-Item -ItemType Directory $stage | Out-Null
    try {
        $failure = 'download'
        Write-Host 'Downloading...'
        try {
            Invoke-WebRequest "$base/SHA256SUMS" -OutFile "$stage\SHA256SUMS" -UseBasicParsing
            Invoke-WebRequest "$base/$archive" -OutFile "$stage\$archive" -UseBasicParsing
        } catch { Fail "could not download from ${base}: $($_.Exception.Message)" }
        $failure = 'checksum'
        $sum = (Get-Content "$stage\SHA256SUMS" | ForEach-Object { $f = -split $_; if ($f[1] -eq $archive) { $f[0] } }) | Select-Object -First 1
        if (-not $sum) { Fail "the release's SHA256SUMS does not list $archive" }
        if ((Get-FileHash "$stage\$archive" -Algorithm SHA256).Hash -ne $sum) { Fail "$archive does not match the release's SHA256SUMS: nothing was installed" }
        $failure = 'unpack'
        # Windows' own tar.exe opens the zip, much faster than Expand-Archive.
        & "$env:SystemRoot\System32\tar.exe" -xf "$stage\$archive" -C $stage
        if ($LASTEXITCODE -ne 0) { Fail "could not unpack $archive" }
        Remove-Item "$stage\$archive"
        $failure = 'probe'
        # Set for this one run, then put back as they were.
        $kept = $env:MANINA_TELEMETRY, $env:MANINA_NO_UPDATE_CHECK
        $env:MANINA_TELEMETRY = '0'; $env:MANINA_NO_UPDATE_CHECK = '1'
        try { $said = "$(& "$stage\$name\manina.exe" version 2>$null)".Trim() }
        finally { $env:MANINA_TELEMETRY, $env:MANINA_NO_UPDATE_CHECK = $kept }
        if ($LASTEXITCODE -ne 0 -or $said -notmatch '^manina (\d[0-9A-Za-z.+-]*)$') { Fail "the downloaded program did not run on this computer ($said)" }
        $version = $Matches[1]
        if ($wanted -and $version -ne $wanted) { Fail "the release v$wanted holds manina $version" }

        $failure = 'install'
        # One move of a folder holding the program, so a failed move leaves no half-made version behind.
        $target = Join-Path $home_ "versions\$version"
        if (-not (Test-Path "$target\$name\manina.exe")) {
            Remove-Item -Recurse -Force $target -ErrorAction SilentlyContinue
            New-Item -ItemType Directory "$stage\version" | Out-Null
            Move-Item "$stage\$name" "$stage\version"
            Move-Item "$stage\version" $target
        } else {
            # Installed again: the files it lacks (a helper removed by security software, say) are put back, none of its own written over.
            $from = (Get-Item "$stage\$name").FullName
            Get-ChildItem -Recurse -File $from | ForEach-Object {
                $to = Join-Path "$target\$name" $_.FullName.Substring($from.Length)
                if (-not (Test-Path -LiteralPath $to)) { New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null; Copy-Item -LiteralPath $_.FullName $to }
            }
        }
        Set-Content "$stage\current-version" $version -Encoding ascii -NoNewline
        Move-Item -Force "$stage\current-version" (Join-Path $home_ 'current-version')
        Set-Content (Join-Path $home_ 'managed-install.json') '{"kind":"manina-managed-install","schemaVersion":1,"layout":"versions-v1"}' -Encoding ascii
    } catch {
        InstallEnded $failure
        throw
    } finally { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue }

    # The command: runs the version current-version names, so an update needs no new command, and says where the
    # install is (MANINA_MANAGED_INSTALL_ROOT), which is how `manina update` knows it may update it.
    $bin = Join-Path $home_ 'bin'
    Set-Content (Join-Path $bin 'manina.cmd') -Encoding ascii -Value @"
@echo off
setlocal
for %%I in ("%~dp0..") do set "MANINA_MANAGED_INSTALL_ROOT=%%~fI"
set /p MANINA_V=<"%MANINA_MANAGED_INSTALL_ROOT%\current-version"
"%MANINA_MANAGED_INSTALL_ROOT%\versions\%MANINA_V%\$name\manina.exe" %*
"@
    $path = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (($path -split ';') -contains $bin)) {
        [Environment]::SetEnvironmentVariable('Path', ($(if ($path) { "$path;" }) + $bin), 'User')
    }
    $env:Path = "$env:Path;$bin"
    Write-Host "Installed manina $version in $home_."
    InstallEnded
    # Another manina found first on the PATH (an older build) would run instead of this one: said loudly, with the fix.
    $first = Get-Command manina -All -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($first -and $first.Source -and ((Split-Path $first.Source -Parent) -ne $bin)) {
        Write-Host ''
        Write-Host "!! $($first.Source) is another manina, not this install: typing manina still runs it." -ForegroundColor Yellow
        Write-Host "!! To use this install instead, remove that file, or run this install's own: $bin\manina.cmd" -ForegroundColor Yellow
        Write-Host ''
    }

    # The firewall rule for the receiver, made by an administrator: Windows asks once.
    $receiver = Join-Path $target "$name\native\receiver.exe"
    $rule = "Manina AirPlay receiver $version"
    # Only from this network (the phone is on it), on any network profile: Windows marks many home networks Public.
    # Quoted for PowerShell and passed encoded, so no folder name changes the command run as administrator.
    $quote = { "'" + [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($args[0]) + "'" }
    $make = "New-NetFirewallRule -DisplayName $(& $quote $rule) -Direction Inbound -Program $(& $quote $receiver) -Action Allow -Profile Any -RemoteAddress LocalSubnet -ErrorAction Stop | Out-Null"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($make))
    if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
        Write-Host 'Windows asks for an administrator once, to let the iPhone''s screen in through the firewall.'
        $made = $false
        try {
            $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-EncodedCommand', $encoded
            $made = $p.ExitCode -eq 0
        } catch {}
        if (-not $made) { Write-Host 'No firewall rule was made: Windows asks again the first time the iPhone mirrors (choose Allow).' }
    }

    # An iPhone needs this PC's Bluetooth to act as a keyboard (an LE peripheral): the helper finds out only when it
    # starts, after sign-in, so it is said here first. Read only; nothing is changed, and an Android phone needs none.
    $bt = 'unknown'
    try {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
        $adapter = [Windows.Devices.Bluetooth.BluetoothAdapter, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
        $task = $asTask.MakeGenericMethod($adapter).Invoke($null, @($adapter::GetDefaultAsync()))
        if ($task.Wait(5000)) {
            $a = $task.Result
            $bt = if (-not $a) { 'none' } elseif (-not ($a.IsLowEnergySupported -and $a.IsPeripheralRoleSupported)) { 'no_peripheral' } else { 'ok' }
        }
    } catch {}
    if ($bt -eq 'none' -or $bt -eq 'no_peripheral') {
        Write-Host ''
        $why = if ($bt -eq 'none') { 'this PC has no Bluetooth adapter (or it is turned off in Device Manager)' } else { 'its Bluetooth radio cannot act as a keyboard (no LE peripheral role)' }
        Write-Host "!! An iPhone cannot be connected to this PC: $why." -ForegroundColor Yellow
        Write-Host '!! An Android phone over USB works. For an iPhone, a USB Bluetooth adapter that supports the peripheral role, with the built-in one turned off in Device Manager, may work (not tried).' -ForegroundColor Yellow
        Write-Host ''
    }

    Write-Host 'Update it later with: manina update'
    Write-Host ''
    # Someone typing in a PowerShell window starts it here: $bin is on this window's Path already (above). Run
    # without one (-NonInteractive, input redirected, CI, an agent) or with MANINA_NO_START=1: no question.
    $interactive = $Host.Name -eq 'ConsoleHost' -and -not [Console]::IsInputRedirected -and
        -not ([Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^[-/]noni' })
    if ($interactive -and -not $env:MANINA_NO_START) {
        $answer = Read-Host 'Start manina now? [Y/n]'
        if ($answer -eq '' -or $answer -match '^[Yy]') {
            & (Join-Path $bin 'manina.cmd')
            return
        }
        Write-Host ''
    }
    Write-Host 'Next (in a new terminal, or this one):'
    Write-Host '  manina                 open it: it leads you to sign in, connect your phone and give it a goal'
    Write-Host '  manina skill install   let Claude Code and Codex use the phone'
}
