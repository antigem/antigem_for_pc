# AntiGem in your browser (AntiGem web) for Windows: install, or update to the newest version. Installs the `antigem` command.
#
#   irm https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.ps1 | iex
#
# Then run `antigem` in a project folder and open the link it prints. Newer versions download by themselves and
# start the next time it starts (antigem --auto-update off turns that off).
# Needs Node.js 20 or newer. Windows 10 / 11 (x64; ARM runs the x64 build).
# Settings: ANTIGEM_WEB_HOME (default %USERPROFILE%\.antigem-web), ANTIGEM_WEB_VERSION (a release tag such as v0.3.1),
#           ANTIGEM_WEB_TARBALL (install this antigem-web-win32-x64.zip instead of downloading one).

function Install-AntigemWeb {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell 5 downloads very slowly while it draws a progress bar, and may not offer TLS 1.2 by itself
  $ProgressPreference = 'SilentlyContinue'
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

  $Repo = if ($env:ANTIGEM_WEB_REPO) { $env:ANTIGEM_WEB_REPO } else { 'antigem/antigem_vscode_extension' }
  $DefaultHome = Join-Path $HOME '.antigem-web'
  $AppHome = if ($env:ANTIGEM_WEB_HOME) { $env:ANTIGEM_WEB_HOME } else { $DefaultHome }
  $BinDir = Join-Path $AppHome 'bin'
  $Want = if ($env:ANTIGEM_WEB_VERSION) { $env:ANTIGEM_WEB_VERSION } else { 'latest' }
  $Target = 'win32-x64'
  $Package = "antigem-web-$Target.zip"
  $Headers = @{ 'User-Agent' = 'antigem-web' }

  function Fail([string]$Message) {
    Write-Host "antigem: $Message" -ForegroundColor Red
  }

  # ---- Node.js 20+
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Fail 'Node.js 20 or newer is needed: https://nodejs.org (or: winget install OpenJS.NodeJS.LTS), then run this again.'
    return
  }
  $major = [int](& node -p "process.versions.node.split('.')[0]")
  if ($major -lt 20) {
    Fail "Node.js 20 or newer is needed (found $(& node -v)). Update it, then run this again."
    return
  }

  $installed = $null
  $pkgJson = Join-Path $AppHome 'app\package.json'
  if (Test-Path $pkgJson) {
    try { $installed = (Get-Content $pkgJson -Raw | ConvertFrom-Json).version } catch { }
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("antigem-web-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp $Package
    if ($env:ANTIGEM_WEB_TARBALL) {
      if (-not (Test-Path $env:ANTIGEM_WEB_TARBALL)) { Fail "no such file: $($env:ANTIGEM_WEB_TARBALL)"; return }
      Copy-Item $env:ANTIGEM_WEB_TARBALL $zip
    } else {
      if ($Want -eq 'latest') {
        try { $tag = (Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest" -Headers $Headers).tag_name } catch { $tag = $null }
        if (-not $tag) { Fail "no release found at https://github.com/$Repo/releases (or GitHub could not be reached)."; return }
      } else { $tag = $Want }
      if ($installed -and $installed -eq $tag.TrimStart('v') -and -not $env:ANTIGEM_WEB_FORCE) {
        Write-Host "AntiGem web $installed is already the newest version. (set ANTIGEM_WEB_FORCE=1 to install it again)"
        return
      }
      $base = "https://github.com/$Repo/releases/download/$tag"
      Write-Host "Downloading AntiGem web $($tag.TrimStart('v')) ($Target)"
      try { Invoke-WebRequest "$base/$Package" -OutFile $zip -Headers $Headers -UseBasicParsing } catch { Fail "download failed: $base/$Package"; return }
      # the SHA-256 the release lists
      $sums = $null
      try { $sums = (Invoke-WebRequest "$base/SHA256SUMS.txt" -Headers $Headers -UseBasicParsing).Content } catch { }
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
      if ($sums) {
        $line = ($sums -split "`n") | Where-Object { $_ -match ("\s\*?" + [regex]::Escape($Package) + "\s*$") } | Select-Object -First 1
        if ($line) {
          $want = ($line -split '\s+')[0].ToLower()
          $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
          if ($want -ne $got) { Fail 'the download does not match its SHA-256; try again.'; return }
        }
      } else {
        Write-Host '(this release has no SHA256SUMS.txt: the download is not checked)'
      }
    }

    $x = Join-Path $tmp 'x'
    try { Expand-Archive -Path $zip -DestinationPath $x -Force } catch { Fail 'the download is damaged; try again.'; return }
    $unpacked = Join-Path $x "antigem-web-$Target"
    if (-not (Test-Path (Join-Path $unpacked 'dist\web-server.js'))) { Fail "this package is not AntiGem web for $Target."; return }
    $newVersion = (Get-Content (Join-Path $unpacked 'package.json') -Raw | ConvertFrom-Json).version
    if ($installed) { Write-Host "Updating AntiGem web $installed -> $newVersion" } else { Write-Host "Installing AntiGem web $newVersion" }

    # ---- put it in place (the old version goes only once the new one is unpacked)
    New-Item -ItemType Directory -Force -Path $AppHome | Out-Null
    $app = Join-Path $AppHome 'app'
    $old = Join-Path $AppHome 'app.old'
    if (Test-Path $old) { Remove-Item $old -Recurse -Force }
    if (Test-Path $app) {
      try { Move-Item $app $old } catch { Fail 'AntiGem web is running: stop it (Ctrl+C in its window), then run this again.'; return }
    }
    Move-Item $unpacked $app
    if (Test-Path $old) { Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }
    # a version AntiGem downloaded by itself earlier is not newer than this one
    foreach ($d in 'app.next', 'update') { $p = Join-Path $AppHome $d; if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue } }

    # ---- the antigem command
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    $homeLine = if ($AppHome -eq $DefaultHome) { '%USERPROFILE%\.antigem-web' } else { $AppHome }
    $cmd = @'
@echo off
setlocal
rem AntiGem in your browser (also: agm): antigem --help, antigem update, antigem uninstall
rem (Windows runs it in this window; --fg / --bg are accepted and change nothing here)
if not defined ANTIGEM_WEB_HOME set "ANTIGEM_WEB_HOME=__HOME__"
set "APP_HOME=%ANTIGEM_WEB_HOME%"
if /i "%~1"=="update" (powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/__REPO__/master/install-web.ps1 | iex" & exit /b)
if /i "%~1"=="uninstall" goto uninstall
where node >nul 2>nul || (echo antigem needs Node.js 20 or newer: https://nodejs.org & exit /b 1)
:start
if exist "%APP_HOME%\app.next\.ready" call :switch
if not exist "%APP_HOME%\app\dist\web-server.js" (echo AntiGem web is not installed in %APP_HOME%\app: run antigem update & exit /b 1)
set "ANTIGEM_WEB_INSTALLED=1"
node "%APP_HOME%\app\dist\web-server.js" %*
rem 75 = "Restart now" in the page: switch to the downloaded version and start again
rem (the page comes back by itself: the browser is not opened again)
if "%ERRORLEVEL%"=="75" (set "ANTIGEM_WEB_RESTARTED=1" & goto start)
exit /b %ERRORLEVEL%

:switch
rem a newer version AntiGem downloaded by itself (.ready is written last, so it is complete)
if exist "%APP_HOME%\app.old" rmdir /s /q "%APP_HOME%\app.old"
if exist "%APP_HOME%\app" move "%APP_HOME%\app" "%APP_HOME%\app.old" >nul || exit /b 0
move "%APP_HOME%\app.next" "%APP_HOME%\app" >nul || (move "%APP_HOME%\app.old" "%APP_HOME%\app" >nul & exit /b 0)
del "%APP_HOME%\app\.ready" >nul 2>nul
if exist "%APP_HOME%\app.old" rmdir /s /q "%APP_HOME%\app.old"
echo AntiGem web was updated.
exit /b 0

:uninstall
if exist "%~dp0agm.cmd" findstr /c:"antigem.cmd" "%~dp0agm.cmd" >nul 2>nul && del "%~dp0agm.cmd"
if exist "%APP_HOME%\app" rmdir /s /q "%APP_HOME%\app"
if exist "%APP_HOME%\app.next" rmdir /s /q "%APP_HOME%\app.next"
echo AntiGem web removed. Its settings stay in %APP_HOME%\state (delete that folder to remove them too).
(goto) 2>nul & del "%~f0"
'@
    $cmd = $cmd.Replace('__HOME__', $homeLine).Replace('__REPO__', $Repo)
    $cmdFile = Join-Path $BinDir 'antigem.cmd'
    # written beside, then swapped in (a running copy of the command reads its file as it goes)
    [IO.File]::WriteAllText("$cmdFile.new", ($cmd -replace "`r?`n", "`r`n"), [Text.Encoding]::ASCII)
    Move-Item "$cmdFile.new" $cmdFile -Force
    # agm: the same command, shorter to type (an agm.cmd that is something else is left alone)
    $agmFile = Join-Path $BinDir 'agm.cmd'
    $agmOk = $false
    if (-not (Test-Path $agmFile) -or ((Get-Content $agmFile -Raw) -match 'antigem\.cmd')) {
      [IO.File]::WriteAllText($agmFile, "@echo off`r`ncall `"%~dp0antigem.cmd`" %*`r`n", [Text.Encoding]::ASCII)
      $agmOk = $true
    }

    # ---- on the PATH (the user's own PATH; terminals opened from now on see it)
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $userPath) { $userPath = '' }
    $added = $false
    if (-not (($userPath -split ';') -contains $BinDir)) {
      try {
        [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $BinDir).TrimStart(';')), 'User')
        $env:Path = "$env:Path;$BinDir"
        $added = $true
      } catch { }
    }
    $onPath = (($userPath -split ';') -contains $BinDir) -or $added

    Write-Host ''
    Write-Host "AntiGem web $newVersion is installed." -ForegroundColor Green
    if ($agmOk) { Write-Host "  Command:   $cmdFile (or agm)" } else { Write-Host "  Command:   $cmdFile" }
    Write-Host "  Program:   $app"
    Write-Host "  Settings:  $(Join-Path $AppHome 'state')"
    Write-Host ''
    if ($added) {
      Write-Host "$BinDir was added to your PATH: open a new terminal window, then start it in a project folder with:  antigem"
    } elseif ($onPath) {
      Write-Host 'Start it in a project folder:  antigem'
    } else {
      Write-Host "$BinDir could not be added to your PATH, so typing just 'antigem' does not work yet."
      Write-Host "Add it in Settings > System > About > Advanced system settings > Environment Variables > Path (your user's), or run:"
      Write-Host "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';$BinDir', 'User')"
      Write-Host "Until then, start it with:  $cmdFile"
    }
    Write-Host 'Newer versions download by themselves and start the next time you start it.'
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-AntigemWeb
