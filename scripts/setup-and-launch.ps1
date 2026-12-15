param([switch]$NoOpen, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$StarportRoot = Split-Path -Parent $PSScriptRoot

try {
    $StarportNode = (Get-Command node.exe -ErrorAction Stop).Source
    $StarportVersion = (& $StarportNode --version).Trim()
    if ($LASTEXITCODE -ne 0 -or $StarportVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) {
        throw 'Starport requires Node.js 24 or newer. Install it from https://nodejs.org/ and run this launcher again.'
    }
    $StarportVendor = Join-Path $StarportRoot 'public\vendor'
    foreach ($StarportAsset in @('marked.min.js', 'katex.min.js', 'katex.min.css', 'fonts\archivo-latin-var.woff2')) {
        if (-not (Test-Path -LiteralPath (Join-Path $StarportVendor $StarportAsset) -PathType Leaf)) {
            throw 'Required UI assets are missing. Download the full Starport repository and extract the ZIP before starting.'
        }
    }
    $StarportLockHash = (Get-FileHash -LiteralPath (Join-Path $StarportRoot 'package-lock.json') -Algorithm SHA256).Hash
    $StarportData = if ($env:HARNESS_HUB_DATA) { $env:HARNESS_HUB_DATA } else { Join-Path $StarportRoot '.data' }
    $StarportStamp = Join-Path $StarportData 'dependencies.sha256'
    $StarportReady = (Test-Path -LiteralPath $StarportStamp) -and ((Get-Content -LiteralPath $StarportStamp -Raw).Trim() -eq $StarportLockHash)
    foreach ($StarportDependency in @('@anthropic-ai\claude-agent-sdk', 'dompurify', 'zod')) {
        if (-not (Test-Path -LiteralPath (Join-Path $StarportRoot ('node_modules\' + $StarportDependency + '\package.json')))) {
            $StarportReady = $false
        }
    }
    if ($CheckOnly) {
        if (-not $StarportReady) { throw 'Dependencies are not installed yet. Run Start StarPort.cmd once without -CheckOnly.' }
        Write-Output "Starport is ready ($StarportVersion)."
        exit 0
    }
    Push-Location -LiteralPath $StarportRoot
    try {
        if (-not $StarportReady) {
            $StarportNpm = (Get-Command npm.cmd -ErrorAction Stop).Source
            Write-Output 'Installing Starport dependencies...'
            # npm ci empties node_modules first, pulling files out from under a StarPort server that is still
            # running and the agents it started; an existing installation is updated in place from the lockfile.
            $StarportInstall = if (Test-Path -LiteralPath (Join-Path $StarportRoot 'node_modules')) { 'install' } else { 'ci' }
            & $StarportNpm $StarportInstall --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Check your network connection and try again.' }
            [System.IO.Directory]::CreateDirectory((Split-Path -Parent $StarportStamp)) | Out-Null
            [System.IO.File]::WriteAllText($StarportStamp, $StarportLockHash)
        }
        # launch.mjs builds the native window on demand after the server is healthy.
        if ($NoOpen) { & $StarportNode (Join-Path $PSScriptRoot 'launch.mjs') --no-open }
        else { & $StarportNode (Join-Path $PSScriptRoot 'launch.mjs') }
        if ($LASTEXITCODE -ne 0) { throw 'Starport failed to start. See .data/server.log for details.' }
    } finally { Pop-Location }
} catch {
    Write-Error $_ -ErrorAction Continue
    exit 1
}
