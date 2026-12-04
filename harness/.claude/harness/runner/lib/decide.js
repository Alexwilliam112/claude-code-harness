#!/usr/bin/env node
/**
 * Autonomous resolution of a blocked backlog item.
 *
 * run-backlog.js deliberately refuses to guess: an item that hits a real
 * decision is parked at `blocked` with a question, and the run moves on. That
 * is correct for a supervised night — but it means one ambiguous spec can strand
 * a whole dependency chain until a human reads the journal.
 *
 * This module answers the answerable ones and escalates the rest.
 *
 * The escalation boundary is deterministic and evaluated BEFORE any model sees
 * the blocker. A model asked "may you decide this yourself?" will almost always
 * say yes, so self-classification cannot be the only guard: a regex pre-filter
 * holds back the categories where a wrong autonomous call is expensive or
 * irreversible (secrets, production data, anything outward-facing, dependency
 * major bumps, weakening a security posture). Everything else — naming, shape,
 * placement, which of two implementations to keep — is exactly the kind of
 * call that should not cost a night of progress.
 *
 * Every decision is appended to the item spec AND journalled, so a human can
 * audit or reverse each one in the morning.
 *
 * Zero-dep. Session layer injectable for tests.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const u = require('../../lib/utils');

/**
 * Blockers that must NOT be auto-decided, however confident the model is.
 * Matched case-insensitively against the decision question + summary.
 *
 * This is a PRE-FILTER, not the escalation policy — the policy is §3 of
 * `.claude/harness/decision-doctrine.md`, which the deciding session also
 * applies. The regex layer exists because a model asked "may you decide this
 * yourself?" will almost always say yes, so self-classification cannot be the
 * only guard. Two layers, both fail-closed.
 *
 * Data-loss patterns are kept deliberately: a false positive costs one
 * escalation, a false negative costs data.
 */
const ESCALATE_PATTERNS = [
  /\bsecret|credential|api[ -]?key|token\b.*\b(rotate|commit|store)\b/i,
  /\bproduction\b.*\b(data|database|delete|drop|wipe)\b/i,
  /\bforce[- ]push|rewrite history|reset --hard\b.*\borigin\b/i,
  /\bmerge\b.*\b(into )?(main|master)\b/i,
  /\bmajor[- ]version\b|\bbreaking change\b.*\bdependency\b/i,
  /\b(licen[cs]e|GPL|copyleft)\b/i,
  /\b(disable|weaken|bypass|skip)\b.*\b(auth|authz|csrf|signature|validation|security)\b/i,
  /\bsend\b.*\b(email|notification)\b.*\b(user|customer)\b/i,
  /\bdeploy|release to production\b/i,
  // Destructive schema/data operations — not cheaply reversible.
  /\b(drop|truncate|delete)\b.*\b(table|column|schema|index|constraint)\b/i,
  /\b(destructive|irreversible|data[- ]loss|backfill)\b.*\bmigration\b/i,
  /\bmigration\b.*\b(down|rollback|undo)\b.*\b(data|drop|destroy)\b/i,
  // PII / retention / residency — doctrine §3.5, never a mechanism question.
  /\b(PII|personal data|GDPR|retention|data residency|anonymi[sz]e)\b/i,
  // Publishing outward. Doctrine §3.4.
  /\b(publish|push)\b.*\b(registry|npm|package|image|docker hub)\b/i,
  // Widening who or what can reach the system — the permissive direction is
  // always the owner's call, even when it looks like plumbing.
  /\b(open|expose|allow|whitelist|allowlist)\b.*\b(public|internet|0\.0\.0\.0|any origin|\*)\b/i,
  /\b(grant|elevate|escalate)\b.*\b(superadmin|admin|root|privilege)\b/i,
];

function shouldEscalate(text) {
  const hay = String(text || '');
  return ESCALATE_PATTERNS.find((re) => re.test(hay)) || null;
}

/**
 * Recover the blocker for an item from the DECISIONS journals.
 *
 * The runner writes the question there and only a bare `blocked` status to the
 * spec, so for an item blocked by a different process this is the only record
 * of WHY. Newest journal wins.
 */
function readBlocker(repoDir, id) {
  const dir = u.runsDir(repoDir);
  const files = u.listFiles(dir, '-DECISIONS.md').sort().reverse();
  const heading = new RegExp(`^## 0*${String(id).replace(/^0+/, '')}\\b`, 'm');
  for (const file of files) {
    const content = u.readFile(file);
    if (!content) continue;
    const lines = content.split('\n');
    const start = lines.findIndex((l) => heading.test(l));
    if (start === -1) continue;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^## /.test(lines[i])) { end = i; break; }
    }
    const section = lines.slice(start, end).join('\n').trim();
    // An already-resolved section is history, not an open blocker.
    if (/\*\*RESOLVED/i.test(section)) continue;
    return { file, section };
  }
  return null;
}

const DOCTRINE_FILE = path.join('.claude', 'harness', 'decision-doctrine.md');

/**
 * The delegated decision doctrine, read from disk rather than inlined here, so
 * this module and the attended `arbiter` agent cannot drift apart — a repo where
 * the unattended path rules differently from the attended one is worse than
 * either alone.
 *
 * Returns null when unreadable, and callers MUST escalate on null rather than
 * fall back to a summary. A weaker doctrine that still reads as authoritative
 * would quietly drop the security-first ordering, which is the one property this
 * whole mechanism exists to guarantee. No doctrine, no autonomous decision.
 */
function readDoctrine(repoDir) {
  const text = u.readFile(path.join(repoDir, DOCTRINE_FILE));
  return text && text.trim() ? text.trim() : null;
}

function decisionPrompt(spec, blockerText, cfg, doctrine) {
  return `You are resolving a BLOCKED backlog item in an autonomous sprint. No human is in the loop, and the repository owner has delegated this decision to you.

## Item ${spec.id} — ${spec.title}
Spec file: ${spec.file}

## The blocker as recorded
${blockerText}

## How to decide
Rule under this doctrine, which is the owner's standing delegation. Apply its priority order exactly — security and correctness first, long-term architecture second. Escalate ONLY the categories its §3 reserves.

${doctrine}

Read the actual code before deciding — the spec and the blocker text are summaries, and the tree is the truth. A ruling with no \`file:line\` evidence behind it is a guess. ${cfg.base_branch ? `The integration branch is \`${cfg.base_branch}\`; work from what is on it now.` : ''}

## What to produce
Do NOT implement the item. Decide, and record the decision so the next session implements it correctly.

Write .claude-harness-result.json in the repo root:
- Decided: {"status":"completed","decision":"<the call, one sentence, unambiguous>","rationale":"<why this serves long-term maintainability — cite the files//patterns you read>","spec_amendment":"<markdown to append to the spec so the implementing session cannot re-litigate: the decision, its consequences, and anything now out of scope>"}
- Genuinely needs the owner: {"status":"blocked","summary":"<what you investigated>","blocker":{"decision_needed":"<the question, sharpened>","options":["<A + trade-off>","<B + trade-off>"],"recommendation":"<your pick + why>"}}

Escalate ONLY for a category the doctrine's §3 reserves — chiefly business intent the repository cannot answer (what the product should DO for a user), or every available option breaking a floor rule in §2. Ambiguity about naming, structure, placement, strictness, or which implementation survives is YOURS to settle; so is a decision you are merely uncertain about. Uncertainty about a SECURITY consequence resolves to the more restrictive option (§1 rule 1), never to an escalation.`;
}

/** Append the decision to the spec body so the implementing session inherits it. */
function amendSpec(specFile, id, decision, rationale, amendment) {
  const stamp = u.dateString();
  const block = [
    '',
    `## Decision — resolved autonomously ${stamp}`,
    '',
    `**Decision:** ${decision}`,
    '',
    `**Why:** ${rationale}`,
    ...(amendment ? ['', amendment] : []),
    '',
    `_Recorded by the sprint runner. Reverse it by editing this section and re-queueing the item._`,
    '',
  ].join('\n');
  fs.appendFileSync(specFile, block);
}

/** Journal every autonomous call, resolved or escalated, for the morning review. */
function journalDecision(repoDir, entry) {
  const stamp = u.dateString();
  const file = path.join(u.runsDir(repoDir), `${stamp}-DECISIONS.md`);
  const lines = [];
  if (!u.exists(file)) {
    lines.push(`# Decisions — ${stamp}`, '',
      'Entries marked AUTO were decided by the sprint runner and are already applied to the spec. ESCALATED entries are parked for the owner — answer them with /sprint-review.', '');
  }
  if (entry.status === 'decided') {
    lines.push(
      `## ${entry.id} — ${entry.title}`,
      `**AUTO-RESOLVED ${u.dateTimeString()}**`,
      `**Decision:** ${entry.decision}`,
      `**Why:** ${entry.rationale}`,
      `Item returned to \`ready\` with attempts reset.`,
      '');
  } else {
    lines.push(
      `## ${entry.id} — ${entry.title}`,
      `**ESCALATED — needs you.** ${entry.escalationReason}`,
      `**Decision needed:** ${entry.blocker && entry.blocker.decision_needed}`,
      ...((entry.blocker && entry.blocker.options) || []).map((o) => `- option: ${o}`),
      entry.blocker && entry.blocker.recommendation ? `**Runner recommendation:** ${entry.blocker.recommendation}` : '',
      '');
  }
  u.appendFile(file, lines.filter((l) => l !== '').join('\n') + '\n');
  return file;
}

/**
 * Try to unblock one item.
 *
 * deps: { runSession, log }
 * @returns {Promise<{id, status:'decided'|'escalated', decision?, rationale?, escalationReason?}>}
 */
async function decideBlocked(repoDir, spec, cfg, deps = {}) {
  const runSession = deps.runSession || null;
  const log = deps.log || (() => {});

  const recorded = readBlocker(repoDir, spec.id);
  if (!recorded) {
    // Fail closed. Handing a model an item marked blocked with no recorded
    // question invites it to invent one and "resolve" it — the decision would
    // be untraceable and unreviewable. No question, no autonomous answer.
    const reason = 'the item is blocked with no recorded question in any DECISIONS journal — nothing to decide against';
    log(`[decide] ${spec.id}: ESCALATED — ${reason}`);
    journalDecision(repoDir, {
      id: spec.id, title: spec.title, status: 'escalated', escalationReason: reason,
      blocker: { decision_needed: `Why is item ${spec.id} blocked? No journal entry records it.` },
    });
    return { id: spec.id, status: 'escalated', escalationReason: reason };
  }
  const blockerText = recorded.section;

  const escalation = shouldEscalate(blockerText);
  if (escalation) {
    const reason = `matches a reserved category (${escalation}) — an autonomous call here is not reversible cheaply`;
    log(`[decide] ${spec.id}: ESCALATED — ${reason}`);
    journalDecision(repoDir, { id: spec.id, title: spec.title, status: 'escalated', escalationReason: reason, blocker: { decision_needed: blockerText.slice(0, 500) } });
    return { id: spec.id, status: 'escalated', escalationReason: reason };
  }

  if (!runSession) return { id: spec.id, status: 'escalated', escalationReason: 'no decision session available' };

  // Fail closed on a missing doctrine. Deciding without it would mean deciding
  // under whatever priorities the model brings, which is exactly the outcome
  // the doctrine exists to prevent.
  const doctrine = readDoctrine(repoDir);
  if (!doctrine) {
    const reason = `the decision doctrine (${DOCTRINE_FILE}) is missing or empty — refusing to decide without it`;
    log(`[decide] ${spec.id}: ESCALATED — ${reason}`);
    journalDecision(repoDir, {
      id: spec.id, title: spec.title, status: 'escalated', escalationReason: reason,
      blocker: { decision_needed: blockerText.slice(0, 500) },
    });
    return { id: spec.id, status: 'escalated', escalationReason: reason };
  }

  log(`[decide] ${spec.id}: deciding`);
  const res = await runSession({
    prompt: decisionPrompt(spec, blockerText, cfg, doctrine),
    cwd: repoDir,
    label: `${spec.id}:decide`,
  });

  if (!res || res.status !== 'completed' || !res.decision) {
    const reason = res && res.status === 'blocked'
      ? 'the deciding session judged this to need the owner'
      : 'the deciding session produced no decision';
    log(`[decide] ${spec.id}: ESCALATED — ${reason}`);
    journalDecision(repoDir, {
      id: spec.id, title: spec.title, status: 'escalated',
      escalationReason: reason, blocker: (res && res.blocker) || { decision_needed: blockerText.slice(0, 500) },
    });
    return { id: spec.id, status: 'escalated', escalationReason: reason };
  }

  amendSpec(spec.file, spec.id, res.decision, res.rationale || '(none recorded)', res.spec_amendment);
  journalDecision(repoDir, {
    id: spec.id, title: spec.title, status: 'decided',
    decision: res.decision, rationale: res.rationale || '(none recorded)',
  });
  log(`[decide] ${spec.id}: decided — ${String(res.decision).slice(0, 120)}`);
  return { id: spec.id, status: 'decided', decision: res.decision, rationale: res.rationale };
}

module.exports = { decideBlocked, readBlocker, shouldEscalate, journalDecision, amendSpec, readDoctrine, ESCALATE_PATTERNS, DOCTRINE_FILE };
