$ErrorActionPreference = "Stop"

# --antigravity: the caller is Antigravity, which reads a top-level {"decision","reason"}.
# --escalate-as-deny: the caller runs an "ask" as allow (Codex, Grok in full access).
$dialect = if ($args -contains "--antigravity") { "antigravity" } else { "claude" }
$escalateAsDeny = $args -contains "--escalate-as-deny" -or $env:T3RESEARCH_TOOL_GUARD_ESCALATE -eq "deny"

function Write-Decision([string]$permission, [string]$reason) {
  if ($dialect -eq "antigravity") {
    @{ decision = $permission; reason = $reason } | ConvertTo-Json -Compress
  } elseif ($permission -eq "deny") {
    @{
      hookSpecificOutput = @{
        hookEventName = "PreToolUse"
        permissionDecision = "deny"
        permissionDecisionReason = $reason
      }
    } | ConvertTo-Json -Compress -Depth 4
  }
  exit 0
}

# A hook entry does nothing outside a session that an enabled d4research environment launched.
if ([string]::IsNullOrWhiteSpace($env:T3RESEARCH_TOOL_GUARD_MODE)) {
  Write-Decision "allow" "Tool Guard is not enabled for this session."
}

$scriptDirectory = $PSScriptRoot
$integrationDirectory = Split-Path $scriptDirectory -Parent
$guardMode = if ($env:T3RESEARCH_TOOL_GUARD_MODE -eq "shadow") { "shadow" } else { "enforcement" }
$profileName = if ($guardMode -eq "shadow") { "local-coding-shadow" } else { "local-coding" }
$policyDirectory = if ($env:T3RESEARCH_TOOL_GUARD_POLICY_DIR) {
  $env:T3RESEARCH_TOOL_GUARD_POLICY_DIR
} else {
  Join-Path (Join-Path $integrationDirectory "profiles") $profileName
}
$dataDirectory = if ($env:T3RESEARCH_TOOL_GUARD_DATA_DIR) {
  $env:T3RESEARCH_TOOL_GUARD_DATA_DIR
} else {
  Join-Path $integrationDirectory "audit"
}
$guardBinary = if ($env:T3RESEARCH_TOOL_GUARD_BIN) {
  $env:T3RESEARCH_TOOL_GUARD_BIN
} else {
  "tg.exe"
}
# A hook that prints nothing is an allow to Claude and Codex, so a Core that cannot run
# has to deny instead.
if ($null -eq (Get-Command $guardBinary -ErrorAction SilentlyContinue)) {
  Write-Decision "deny" "Tool Guard Core was not found, so this call was denied. Install Core or disable Tool Guard in d4research Settings."
}

# An error that ends this script prints nothing, which Claude and Codex read as allow.
trap { Write-Decision "deny" "Tool Guard failed, so this call was denied." }

New-Item -ItemType Directory -Force -Path $dataDirectory -ErrorAction SilentlyContinue | Out-Null
$request = [Console]::In.ReadToEnd()
# Grok runs this hook from ~/.claude/settings.json but sends camelCase toolName/toolInput,
# while Core reads Claude's tool_name/tool_input. A payload that fails to parse goes to Core
# unchanged, and Core fails closed.
if ($env:GROK_HOOK_EVENT) {
  try {
    $grokRequest = $request | ConvertFrom-Json
    if ($null -eq $grokRequest.tool_name -and $null -ne $grokRequest.toolName) {
      $toolName = switch ($grokRequest.toolName) {
        "run_terminal_command" { "Bash" }
        "search_replace" { "Edit" }
        default { $grokRequest.toolName }
      }
      $toolInput = $grokRequest.toolInput
      if ($null -ne $toolInput -and $null -eq $toolInput.file_path -and $null -ne $toolInput.path) {
        $toolInput | Add-Member -NotePropertyName file_path -NotePropertyValue $toolInput.path
      }
      $grokRequest | Add-Member -NotePropertyName tool_name -NotePropertyValue $toolName
      $grokRequest | Add-Member -NotePropertyName tool_input -NotePropertyValue $toolInput
      $request = $grokRequest | ConvertTo-Json -Compress -Depth 20
    }
  } catch {}
}
# Protect what the guard runs from: its policy, the managed install, and the provider
# configs that call this wrapper or can switch it off. Core's -protect-self would cover all
# of ~/.claude, which also blocks Claude's own memory and plan files.
$protectArguments = @("-protect-path", $policyDirectory, "-protect-path", $integrationDirectory)
if ([System.IO.Path]::IsPathRooted($guardBinary)) { $protectArguments += @("-protect-path", $guardBinary) }
# Providers also load config, hooks, and plugins from every project, and Core matches ** across
# path components. A pattern needs a drive root, so this covers the drive the agent works on.
$driveRoot = [System.IO.Path]::GetPathRoot((Get-Location).ProviderPath)
if ($driveRoot) {
  foreach ($protected in @(
      ".opencode", "opencode.json", "opencode.jsonc", ".claude\settings.json",
      ".claude\settings.local.json", ".codex\config.toml", ".codex\hooks.json",
      ".grok\settings.json", ".grok\hooks", ".pi\extensions"
    )) {
    $protectArguments += @("-protect-path", [System.IO.Path]::Combine($driveRoot, "**", $protected))
  }
}
$userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }
if ($userHome) {
  # The OpenCode directories hold the managed OpenCode plugin and any plugin that would load beside it.
  $openCodeConfig = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $userHome ".config" }
  $protectArguments += @(
    "-protect-path", (Join-Path $openCodeConfig "opencode"),
    "-protect-path", (Join-Path $userHome ".opencode")
  )
  foreach ($protected in @(
      ".claude\settings.json", ".claude\settings.local.json", ".claude\hooks",
      ".codex\hooks.json", ".codex\config.toml", ".gemini\config\hooks.json",
      ".gemini\settings.json", ".grok\settings.json", ".grok\hooks", ".pi\agent\extensions"
    )) {
    $protectArguments += @("-protect-path", (Join-Path $userHome $protected))
  }
}
# A provider instance with its own config home loads its hooks and extensions from there.
if ($env:CLAUDE_CONFIG_DIR -and [System.IO.Path]::IsPathRooted($env:CLAUDE_CONFIG_DIR)) {
  foreach ($protected in @("settings.json", "settings.local.json", "hooks")) {
    $protectArguments += @("-protect-path", (Join-Path $env:CLAUDE_CONFIG_DIR $protected))
  }
}
if ($env:CODEX_HOME -and [System.IO.Path]::IsPathRooted($env:CODEX_HOME)) {
  foreach ($protected in @("hooks.json", "config.toml")) {
    $protectArguments += @("-protect-path", (Join-Path $env:CODEX_HOME $protected))
  }
}
if ($env:PI_CODING_AGENT_DIR -and [System.IO.Path]::IsPathRooted($env:PI_CODING_AGENT_DIR)) {
  $protectArguments += @("-protect-path", (Join-Path $env:PI_CODING_AGENT_DIR "extensions"))
}
# Agy runs headless here and lets an "ask" through, Codex accepts only "deny" from
# PreToolUse and runs an "ask" as allow, and T3 approves a Grok "ask" in full access, so
# there a review rule has to block.
if ($dialect -eq "antigravity" -or $escalateAsDeny) { $protectArguments += @("-escalate-as", "deny") }
# -fail-closed-tools comes first: Core up to 0.8.1 stops at an unknown flag and then denies only
# when it has already read a fail-closed flag.
try {
  $decision = $request | & $guardBinary hook `
    -fail-closed-tools "bash,write,edit,multiedit,notebookedit,apply_patch,run_command,write_to_file,replace_file_content,multi_replace_file_content" `
    -policy-dir $policyDirectory `
    -mode $guardMode `
    -agent-id "d4research-local" `
    -dialect $dialect `
    -audit-log (Join-Path $dataDirectory "decisions.jsonl") `
    @protectArguments
  $guardExit = $LASTEXITCODE
} catch {
  $guardExit = 1
}
$decision = ($decision -join "`n")
# Core always exits 0 with a decision, so anything else means it did not run. Claude and Codex
# read a reply with no decision as an allow.
$decisionKey = if ($dialect -eq "antigravity") { '"decision"' } else { '"permissionDecision"' }
if ($guardExit -ne 0 -or $decision -cnotmatch ($decisionKey + '\s*:\s*"[a-z]')) {
  Write-Decision "deny" "Tool Guard Core failed, so this call was denied."
}
# An allow is silence: Codex reports an explicit one as a hook error, and Claude and Grok would
# skip their own approval prompts.
if ($decision.Contains('"permissionDecision":"allow"')) { exit 0 }
# The agent reads this reason, so a blocked review rule tells it what to do next.
$decision.Replace(
  "Escalation returned as a denial (-escalate-as deny): ",
  "Tool Guard review required; ask the user to run it. "
)
exit 0
