#!/usr/bin/env bash
#
# Install (or update) the harness into a target repo.
#
#   ./install.sh /path/to/project [--force]
#
# Copies harness/ (CLAUDE.md + .claude/) into the target. Existing files are
# preserved unless --force; repo-specific files (ARCHITECTURE.md, agents-config,
# runner.json, profile-overrides, backlog/, sessions/, learned skills) are
# NEVER overwritten, even with --force.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/harness"
TARGET="${1:-}"
FORCE=0
[[ "${2:-}" == "--force" ]] && FORCE=1

if [[ -z "$TARGET" || ! -d "$TARGET" ]]; then
  echo "usage: ./install.sh /path/to/project [--force]" >&2
  exit 1
fi
TARGET="$(cd "$TARGET" && pwd)"
if [[ ! -d "$TARGET/.git" ]]; then
  echo "warning: $TARGET is not a git repository (harness works best in one)" >&2
fi

# Files that belong to the target repo once created — never clobbered.
is_repo_specific() {
  case "$1" in
    .claude/ARCHITECTURE.md|.claude/agents-config.json|.claude/runner.json|\
    .claude/profile-overrides.json|.claude/project-profile.json|\
    .claude/backlog/*|.claude/sessions/*|.claude/skills/learned/*|.claude/evals/*|\
    .graphifyignore) return 0 ;;
    *) return 1 ;;
  esac
}

copied=0 skipped=0 kept=0
while IFS= read -r -d '' src_file; do
  rel="${src_file#"$SRC"/}"
  dest="$TARGET/$rel"
  if [[ -e "$dest" ]]; then
    if is_repo_specific "$rel"; then
      kept=$((kept+1)); continue
    fi
    if [[ $FORCE -eq 1 ]]; then
      mkdir -p "$(dirname "$dest")"; cp "$src_file" "$dest"; copied=$((copied+1))
    else
      skipped=$((skipped+1))
      [[ "$rel" == "CLAUDE.md" || "$rel" == ".claude/settings.json" ]] && \
        echo "  SKIPPED (exists, merge manually or --force): $rel"
    fi
  else
    mkdir -p "$(dirname "$dest")"; cp "$src_file" "$dest"; copied=$((copied+1))
  fi
done < <(find "$SRC" -type f -print0)

chmod +x "$TARGET/.claude/harness/hooks/"*.js "$TARGET/.claude/harness/lib/"*.js \
         "$TARGET/.claude/harness/runner/"*.js "$TARGET/.claude/harness/runner/"*.sh \
         "$TARGET/.claude/harness/test.sh" 2>/dev/null || true

# Harness-side graphify integration replaced by the official graphify plugin in v0.7.0.
for f in .claude/commands/graph.md .claude/skills/codebase-graph/SKILL.md \
         .claude/harness/lib/graph.js .claude/harness/runner/lib/graph.test.js .claude/graph.json; do
  if [[ -f "$TARGET/$f" ]] && grep -q "graphify" "$TARGET/$f"; then
    rm "$TARGET/$f" && echo "  removed superseded file: $f"
  fi
done
rmdir "$TARGET/.claude/skills/codebase-graph" 2>/dev/null || true

# The graphify plugin indexes the repo; keep the harness's own code and the graph output out of it.
GI="$TARGET/.graphifyignore"
touch "$GI"
for entry in ".claude/" "graphify-out/"; do
  grep -qxF "$entry" "$GI" || echo "$entry" >> "$GI"
done

# devswarm integration removed in v0.6.0 — drop the harness's own copies (never user files).
for f in .claude/commands/swarm.md .claude/skills/devswarm/SKILL.md \
         .claude/harness/lib/devswarm.js .claude/harness/lib/mcp-json-repair.js \
         .claude/harness/runner/lib/devswarm.test.js; do
  if [[ -f "$TARGET/$f" ]] && grep -q "devswarm" "$TARGET/$f"; then
    rm "$TARGET/$f" && echo "  removed superseded file: $f"
  fi
done
rmdir "$TARGET/.claude/skills/devswarm" 2>/dev/null || true

# Superseded by /sprint (single autonomous runner) in v0.3.0.
if [[ -f "$TARGET/.claude/commands/run-backlog.md" ]] && grep -q "unattended backlog runner" "$TARGET/.claude/commands/run-backlog.md"; then
  rm "$TARGET/.claude/commands/run-backlog.md" && echo "  removed superseded command: .claude/commands/run-backlog.md (use /sprint)"
fi

# Idempotent .gitignore entries
GITIGNORE="$TARGET/.gitignore"
touch "$GITIGNORE"
# Runner process state stays local; journals, reports and DECISIONS are committed.
for entry in ".claude/sessions/" ".claude-harness-result.json" ".dev-logs/" \
             ".claude/backlog/runs/*.pid" ".claude/backlog/runs/.*.pid" \
             ".claude/backlog/runs/.builder-result.json" ".claude/backlog/runs/.supervisor-state.json" \
             ".claude/backlog/runs/*.log" "graphify-out/"; do
  grep -qxF "$entry" "$GITIGNORE" || echo "$entry" >> "$GITIGNORE"
done

echo ""
echo "harness installed into $TARGET"
echo "  files copied: $copied | skipped (existing): $skipped | repo-specific kept: $kept"
echo ""
if command -v uvx >/dev/null 2>&1; then
  echo "codebase graph: graphify plugin declared in .claude/settings.json — accept it when Claude Code asks, then /graphify ."
else
  echo "codebase graph (optional): the declared graphify plugin needs uv — https://docs.astral.sh/uv/ (then /graphify .)"
fi
echo ""
echo "next steps:"
echo "  1. cd $TARGET && claude"
echo "  2. run /init-harness   (captures stack & architecture, sets rigor tier, generates dev.sh)"
echo "  3. define work with /feature, then run it: /sprint <ids> parallel <N>"
