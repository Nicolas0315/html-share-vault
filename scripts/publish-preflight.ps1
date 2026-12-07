param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"
Push-Location $Root

try {
  if (-not (Get-Command gitleaks -ErrorAction SilentlyContinue)) {
    throw "gitleaks is required"
  }

  gitleaks detect --source . --config .gitleaks.toml --verbose
  if ($LASTEXITCODE -ne 0) { throw "gitleaks failed" }

  $patterns = @(
    '(?<![A-Za-z0-9_])[A-Za-z]:[/\\]Users[/\\](?!Public(?![A-Za-z0-9._-])|Default(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+',
    '(?<![A-Za-z0-9_:])/Users/(?!Shared(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+',
    '\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b',
    'sk-[A-Za-z0-9_-]{20,}',
    'ghp_[A-Za-z0-9_]{20,}'
  )
  $blockedHex32Sha256 = @(
    '202a0f9bcc981d67fc96bd99ad992252c53c4807a406963f40d02cf04e2858dd'
  )

  $files = git ls-files
  foreach ($pattern in $patterns) {
    $hits = $files | ForEach-Object {
      if (Test-Path -LiteralPath $_) {
        Select-String -Path $_ -Pattern $pattern -ErrorAction SilentlyContinue
      }
    }
    if ($hits) {
      $hits | ForEach-Object { Write-Error "$($_.Path):$($_.LineNumber):$($_.Line.Trim())" }
      throw "tracked leak pattern matched: $pattern"
    }
  }

  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    foreach ($file in $files) {
      if (-not (Test-Path -LiteralPath $file)) { continue }
      $lineNo = 0
      foreach ($line in [System.IO.File]::ReadLines((Resolve-Path -LiteralPath $file).Path)) {
        $lineNo++
        foreach ($m in [regex]::Matches($line, '\b[0-9a-fA-F]{32}\b')) {
          $bytes = [System.Text.Encoding]::ASCII.GetBytes($m.Value.ToLowerInvariant())
          $digest = -join ($sha256.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
          if ($blockedHex32Sha256 -contains $digest) {
            Write-Error "${file}:${lineNo}:blocked 32-hex identifier digest matched"
            throw "tracked leak identifier digest matched"
          }
        }
      }
    }
  }
  finally {
    $sha256.Dispose()
  }

  if (git ls-files wrangler.toml) {
    throw "wrangler.toml must stay untracked"
  }

  npm run check
  if ($LASTEXITCODE -ne 0) { throw "npm run check failed" }
  npm test
  if ($LASTEXITCODE -ne 0) { throw "npm test failed" }

  Write-Host "publish preflight ok"
}
finally {
  Pop-Location
}
