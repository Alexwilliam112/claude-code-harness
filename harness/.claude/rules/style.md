# Style Rules (scaled by rigor tier)

The formatter/linter from the profile is the authority on formatting — never hand-argue with it.

Every tier:
- Names say what things are/do; no `tmp`, `data2`, `handleStuff`.
- Functions do one thing; extract when a function needs internal section comments.
- Early returns over deep nesting (>3 levels is a smell).
- Named constants over magic numbers where meaning isn't obvious.
- Comments explain WHY (constraints, gotchas), never narrate WHAT the next line does.

standard adds:
- Files stay focused; split past ~400-800 lines when natural seams exist (follow repo norms).
- Public APIs get doc comments in the ecosystem's format (JSDoc/docstring/rustdoc/godoc).

full adds:
- Immutability by default where the language favors it (spread/copy over mutate) unless performance dictates otherwise — then comment why.
- No new lint suppressions without a justifying comment.

Always match the surrounding code first: existing idiom beats any rule here except core security rules.
