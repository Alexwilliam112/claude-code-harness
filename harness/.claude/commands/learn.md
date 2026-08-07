---
description: Extract reusable patterns from this session into a learned skill for future sessions.
---

# /learn

1. Review this session for extractable patterns: error resolutions with non-obvious root causes, workarounds for library/tool quirks, effective debugging sequences, project conventions discovered the hard way, user corrections worth institutionalizing.
2. Skip trivia: typos, one-off outages, anything the repo's docs already state.
3. For each pattern (usually 1, max 2), draft `.claude/skills/learned/<kebab-name>.md`:
```markdown
---
name: <kebab-name>
description: <one line — when this applies (used for future recall)>
---
# <Pattern name>
**Extracted:** <date> · **Context:** <when this applies>

## Problem
## Solution        (the reusable move, with code if applicable)
## When to apply   (trigger conditions)
```
4. Check `.claude/skills/learned/` for an existing skill covering it — update rather than duplicate.
5. Show the draft; save only on user confirmation.
