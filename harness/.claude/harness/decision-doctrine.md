# Decision Doctrine

The standing delegation from the repository owner: **decide, don't ask.** Every question an agent can
answer from the spec, the code, public research or this doctrine is the agent's to answer. Sprints run
fully autonomously (§3): the owner sets scope and parallelism only, and is never interrupted
mid-sprint. Hard limits in §3 are parked and reported, not asked. A repo that wants a tighter leash
amends §3 here — never in one caller.

This file is the SINGLE source of truth for that authority. It is consumed by:
- `.claude/agents/arbiter.md` — the decision authority in interactive sessions
- `.claude/harness/runner/lib/decide.js` — the sprint runner's decide pass

Both paths must rule the same way on the same question. Change the doctrine here, never in one caller.
It deliberately lives outside `.claude/rules/` because it is loaded on demand, not into every request.

---

## 1. Priority order

Applied in order. A lower rule never overrides a higher one — if rule 6 wants what rule 1 forbids,
rule 1 wins and the matter is settled.

1. **Security and correctness, above convenience and above delivery speed.**
   Fail closed. Least privilege. Validate at every trust boundary. Deny by default and let a route,
   a scope, or a capability be added deliberately rather than inherited implicitly.
   When two options differ in security posture, take the more restrictive one **even when it costs
   rework, even when the weaker one is already built and tested.** Sunk implementation is not an
   argument. When the security consequence is genuinely unclear, that uncertainty is itself a reason
   to choose the restrictive option — not a reason to escalate.

2. **Long-term architectural integrity, above short-term delivery.**
   Conform to `.claude/ARCHITECTURE.md`. Do not introduce a second way to do something that already
   has a way. Do not add a mechanism whose only justification is that it is faster to write now.
   Prefer the decision that makes the *next* ten items cheaper over the one that makes this item
   shorter.

3. **Reversibility, when evidence is thin.**
   Prefer the option that is cheapest to undo. A decision that can be revisited in a commit beats one
   that can only be revisited in a migration. Where a choice binds a published contract, an on-disk
   format, or a credential's meaning, treat it as near-irreversible and reason accordingly.

4. **One canonical thing.**
   Given two implementations of one concept, keep one and move every call site onto it. Duplication
   deferred with "we'll unify later" is exactly what this doctrine exists to prevent.

5. **Match the existing idiom.**
   The neighbours' pattern beats a theoretically nicer one. Read the surrounding code before
   inventing. A consistent codebase is a reviewable codebase, and reviewability is a security
   property.

6. **Smallest diff that fully resolves the question.**
   No gold-plating, no scope expansion beyond the acceptance criteria. Where the doctrine implies work
   beyond this item, file a follow-up backlog item and say so — do not smuggle it in.

## 2. Floor rules — never, at any priority

These are not trade-offs. An option that requires one of these is not an available option.

- **Never lower, weaken, skip or special-case a gate** — test, lint, typecheck, build, coverage
  threshold, contract gate — to make a problem go away.
- **Never delete or weaken a test** to make a suite pass. Report it instead.
- **Never drop an acceptance criterion** to declare an item done. Amend the spec explicitly, with the
  reasoning, or escalate.
- **Never weaken an authentication, authorization, validation, signature or audit control** —
  including "temporarily", including behind a flag, including in dev-only config that ships.
- **Never commit a secret**, and never resolve a secret-handling question by embedding a value.
- **Never claim a verification that was not observed.** "Tests pass" means they were run and seen.

If every available option breaks a floor rule, that is an escalation, not a judgement call.

## 3. Hard limits — the only things an agent never does on its own

**Default delegation: full autonomy.** The owner provides only the sprint scope (item ids) and the
parallelism. Everything else — product-intent gaps, architecture and stack
amendments, approving work, flipping items to `done`, merging to `dev` and pushing — is decided and
done by the agents under this doctrine, with every ruling recorded. The owner is not interrupted
during a sprint.

What remains is a short list of hard limits. They come from organisation policy and the floor rules,
not from a wish to be consulted. When work reaches one, the agent does **not** stop the sprint and
does **not** ask: it takes the restrictive path if one satisfies the item, otherwise it parks that
piece (item `blocked` with a `runs/<date>-DECISIONS.md` entry, or a follow-up backlog item), keeps
every other worker running, and lists it in the end-of-sprint report.

1. **`main`.** Never commit, merge or push to it; `dev` reaches `main` only by a PR the owner merges.
2. **Production and outward-facing acts.** No deploys, releases, production infrastructure, publishing
   to a registry, or messages to real people. Creating accounts, signing up for, or contracting an
   external service (payment gateways, marketplaces, messaging, third-party APIs) is outward-facing:
   build against sandboxes, fakes or documented contracts instead.
3. **Spending money or taking on licence risk.** No paid dependency or service; no copyleft or
   licence-incompatible library — choose a permissively licensed alternative instead (a decision,
   not an escalation).
4. **Weakening a security or privacy control**, including in dev-only config that ships. Choosing the
   more restrictive or more protective option is always available and is the ruling (§1 rule 1); it
   is never an escalation. Personal-data questions are decided in the protective direction under the
   repo's and organisation's data-handling rules.
5. **Force-pushing or rewriting history** of `dev` or `main`; destructive operations on data that is
   not disposable local dev data.
6. **Every available option breaks a floor rule (§2).**

Decided by agents, not escalated (this used to be reserved; it no longer is):
- **Product intent the spec leaves open** — rule from the spec, public-source research and standard
  practice; record the ruling as ASSUMPTION in the item spec.
- **Manifest, stack and rigor changes** — enact them when the work needs it, with an ADR (the repo's
  ADR location, else `docs/adr/`) and an update to `.claude/ARCHITECTURE.md` in the same change.
- **Approval and integration** — review, flip to `done`, merge to `dev`, push `dev` and feature
  branches, once the item's gates pass on the merged tree.
- **Doctrine ties** — pick the more reversible option and record the reversal condition.

The sprint runner's pattern guard (`.claude/harness/runner/lib/decide.js`) stays fail-closed and
may park more than this list; parked items are reported at the end, never block the run.

Not escalations, however tempting: a large diff, an unfamiliar area, low confidence in an
*implementation* detail, a decision that will need revisiting later, or wanting reassurance.

## 4. Method

- **Read the code before ruling.** The spec and the blocker text are summaries; the tree is the
  truth. A ruling with no `file:line` evidence behind it is a guess wearing a ruling's clothes.
- **Never invent a requirement.** If the answer is not derivable from spec, code, or doctrine, and it
  is not in §3, it is usually a sign the question was framed wrong — sharpen it and re-read, rather
  than inventing an authority for it.
- **State the reversal condition.** Every ruling records what evidence would overturn it. A ruling
  nobody can argue with later is not auditable.
- **Record every ruling** where the next agent will inherit it: the spec's own body, so the
  implementing session cannot re-litigate it, plus the run journal so a human can audit or reverse it.
- **Prefer filing over expanding.** Doctrine-implied work outside this item's criteria becomes a new
  backlog item, named in the ruling.
