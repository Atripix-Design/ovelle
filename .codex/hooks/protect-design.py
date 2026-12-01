"""Require owner review before Codex directly edits protected design files."""
import json
import re
import shlex
import sys
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1]
INFRASTRUCTURE = ("design-constraints.json", ".codex/hooks.json", "protect-design.py")
WIRES = {"LiveWorkspace.tsx": "WorkspaceRail", "check-fbla-demo.mjs": "assertWorkspaceRail"}


def read_only(command):
    # Compound shell commands and substitutions can execute writes.
    if re.search(r"[;&|<>\x60$\r\n]", command):
        return False
    try:
        words = shlex.split(command)
    except ValueError:
        return False
    if not words:
        return False
    if words[0] in {"cat", "head", "tail", "wc", "nl", "stat"}:
        return True
    if words[0] == "rg":
        return not any(word in {"--pre", "--pre-glob"} or word.startswith("--pre=") for word in words)
    return words[:2] in (["git", "diff"], ["git", "status"], ["git", "show"]) and not any(
        word.startswith(("--output", "--ext-diff", "--textconv")) for word in words
    )


def affected(payload):
    tool = payload.get("tool_name")
    args = payload.get("tool_input", {})
    command = args.get("command", "") if isinstance(args, dict) else args
    if not isinstance(command, str):
        return []
    if tool == "apply_patch":
        targets = re.findall(r"^\*\*\* (?:Add File:|Update File:|Delete File:|Move to:) (.+)$", command, re.M)
    elif tool == "Bash" and not read_only(command):
        targets = [command]
    else:
        return []
    rules = json.loads((CONFIG / "design-constraints.json").read_text())
    matches = []
    for code, rule in rules.items():
        names = [Path(path).name for path in rule["protectedFiles"]]
        if any(any(name in target for name in (*names, *INFRASTRUCTURE)) for target in targets):
            matches.append(code)
        elif tool == "Bash" and (
            ("AGENTS.md" in command and code in command)
            or any(name in command and marker in command for name, marker in WIRES.items())
        ):
            matches.append(code)
        elif tool == "apply_patch":
            for target in targets:
                name = Path(target).name
                marker = code if name == "AGENTS.md" else WIRES.get(name)
                removes_file = f"*** Delete File: {target}" in command or f"*** Update File: {target}\n*** Move to:" in command
                if marker and (removes_file or any(line.startswith("-") and marker in line for line in command.splitlines())):
                    matches.append(code)
                    break
    return matches


blocked = affected(json.load(sys.stdin))
if blocked:
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": (
            f"Owner design constraint {', '.join(blocked)} protects this edit. "
            "An explicit removal request is required. The owner controls the hook in Codex Settings > Hooks."
        ),
    }}))
