# Install the plugin and the global files into ~/.claude (or $env:CLAUDE_CONFIG_DIR).
# -DryRun prints each step. Never overwrites: changed files are backed up first.
# bootstrap.sh does the same steps, in the same order (the "# step:" markers).
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'; $here = $PSScriptRoot; $dest = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$sawhome = if ($env:SAW_HOME) { $env:SAW_HOME } else { Join-Path $HOME '.saw' }
function Step($msg, [scriptblock]$do) { Write-Output "+ $msg"; if (-not $DryRun) { & $do } }
function Backup($f) { if (Test-Path $f) { $b = "$f.bak.$(Get-Date -Format yyyyMMddHHmmss)"; Step "copy $f $b" { Copy-Item $f $b } } }
Step "mkdir $dest" { New-Item -ItemType Directory -Force $dest | Out-Null }

# step: fragment
$frag = Join-Path $dest 'saw-workflow.md'; $src = Join-Path $here 'global/CLAUDE.md'
if (-not (Test-Path $frag) -or (Get-Content -Raw $frag) -ne (Get-Content -Raw $src)) { Backup $frag; Step "copy $src $frag" { Copy-Item $src $frag } }

# step: import
$md = Join-Path $dest 'CLAUDE.md'
if (-not ((Test-Path $md) -and (Get-Content $md) -contains '@saw-workflow.md')) { Backup $md; Step "append @saw-workflow.md to $md" { Add-Content -Encoding ascii $md "`n@saw-workflow.md" } }

# step: settings
$set = Join-Path $dest 'settings.json'
if (Test-Path $set) { Write-Output "kept: $set (merge the saw rules from global/settings.example.json by hand)" } else { Step "copy settings.example.json $set" { Copy-Item (Join-Path $here 'global/settings.example.json') $set } }

# step: config
# A commented ~/.saw/config.toml, only if there is none: every line is a default to change.
$cfg = Join-Path $sawhome 'config.toml'
if (Test-Path $cfg) { Write-Output "kept: $cfg" } else { Step "mkdir $sawhome" { New-Item -ItemType Directory -Force $sawhome | Out-Null }; Step "copy templates/global/config.toml $cfg" { Copy-Item (Join-Path $here 'templates/global/config.toml') $cfg } }

# step: plugins
# Last of the file steps: installing a plugin writes settings.json, which would stop the copy above.
# The marketplace, saw, the pinned mattpocock-skills and the three default mods.
if (-not $env:SAW_NO_PLUGIN -and (Get-Command claude -ErrorAction SilentlyContinue)) {
  Step "claude plugin marketplace add $here" { claude plugin marketplace add $here }
  Step "claude plugin install sams-agentic-workflow@sams-agentic-workflow" { claude plugin install sams-agentic-workflow@sams-agentic-workflow }
  foreach ($p in 'mattpocock-skills', 'prompt-band', 'dashboard-pane', 'workflow-pane') { Step "claude plugin install $p@sams-agentic-workflow" { claude plugin install "$p@sams-agentic-workflow"; if ($LASTEXITCODE -ne 0) { Write-Output "warn: $p not installed; saw still loads, only the features that use it are off" } } }
} else { Write-Output "skip: plugin install (claude not on PATH)" }

# step: trail
# Trail (code index) is required (plan 14 WP9). Installed only on the owner's yes; npm is the fallback.
if (Get-Command trail -ErrorAction SilentlyContinue) { Write-Output "ok: trail $(trail --version 2>$null | Select-Object -First 1)" }
else {
  $ans = ''; if (-not $DryRun -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) { $ans = Read-Host "trail isn't installed. Install it with 'bun add -g @trailhq/trail-code'? [y/N]" }
  if ($ans -match '^(y|yes)$') { if (Get-Command bun -ErrorAction SilentlyContinue) { Step "bun add -g @trailhq/trail-code" { bun add -g @trailhq/trail-code } } else { Step "npm install -g @trailhq/trail-code --ignore-scripts" { npm install -g @trailhq/trail-code --ignore-scripts } } }
  else { Write-Output "skip: trail not installed (required; later: bun add -g @trailhq/trail-code)" }
}

# step: graft
# graft is trail's old name: the two must not both serve the same repo.
if (Get-Command graft -ErrorAction SilentlyContinue) { Write-Output "migrate: graft is installed; trail replaces it. In each repo run 'trail init --agents claude' (moves the MCP server and hooks), then remove the old global graft skill and 'bun remove -g @nanonets/graft'" }

# step: doctor
# One OK, or the list of what to fix.
$saw = Join-Path $here 'bin/saw.cmd'
if (-not $DryRun -and (Get-Command bun -ErrorAction SilentlyContinue)) { & $saw doctor; if ($LASTEXITCODE -ne 0) { Write-Output "saw doctor: fix the items above, then run it again" } } else { Write-Output "+ $saw doctor" }
