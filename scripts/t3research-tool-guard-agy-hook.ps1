$ErrorActionPreference = "Stop"

# Antigravity protocol adapter for t3research-tool-guard-hook.ps1. Core reads Antigravity's
# own payload, so file tools are evaluated as well as shell commands.
try {
  $request = [Console]::In.ReadToEnd()
  $hook = Join-Path $PSScriptRoot "t3research-tool-guard-hook.ps1"
  $request | & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $hook --antigravity
  if ($LASTEXITCODE -ne 0) { throw "Tool Guard wrapper failed" }
} catch {
  @{ decision = "deny"; reason = "Tool Guard could not evaluate this call and failed closed." } |
    ConvertTo-Json -Compress
  exit 0
}
