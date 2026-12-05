// scripts/lib/codex-verdict.mjs — does this PR carry an independent REVIEW: PASS
// for its CURRENT head, from the right reviewer, agreeing with the PR's impact
// flags? (ITS-1727, blocker R-15; ITS-2115 design D3, D4; GOV-11 §2.1
// independent second-party review; AGENTS.md "Cross-model review".)
//
// Pure. The workflow (.github/workflows/cross-review.yml) fetches the PR, its
// issue comments and reviews and hands them here; the harness
// (scripts/check-codex-review-gate.mjs) pins the rules below with fixtures.
// The file keeps its name and every export it had under codex-review.yml.
//
// The rules, each of which closes a way a stale, forged or self-issued pass
// could count:
//   1. AUTHOR — only an allowed reviewer login counts, and which one depends on
//      who wrote the PR (D4): a PR by soc2doc-claude[bot] or a human is
//      reviewed by soc2doc-codex[bot]; a PR by soc2doc-codex[bot] is reviewed
//      by soc2doc-claude[bot]. The PR author never counts as its own reviewer.
//      A human pasting "REVIEW: PASS" is never a reviewer.
//   2. VERDICT — the body contains the exact token `REVIEW: PASS` at a line
//      start (so "REVIEW: PASS was not reached" and quoted text do not match),
//      and no `REVIEW: FAIL` later in the same body.
//   3. HEAD — the body names the PR head SHA (at least 7 hex chars, a prefix
//      of the current head). A pass on an older commit is void the moment a
//      new commit is pushed; the reviewer re-runs after every fix (AGENTS.md).
//   4. The newest qualifying verdict wins; a later FAIL from the reviewer on
//      the same head voids an earlier PASS. "Newest" is the LAST EDIT
//      (updatedAt, falling back to createdAt), so editing an older comment
//      into a FAIL after a PASS revokes the PASS. Dismissed reviews never count.
//   7. COMMENTS ONLY (revision 3): verdicts are PR (issue) comments. An item
//      with kind "review" (a PR review object) never counts: review edits
//      carry no edit time, and the review event runs PR-controlled YAML.
//   6. LOGINS are fixed: the gate always uses the two App logins below. There
//      is no repository variable or input that can widen or replace them.
//   5. FLAGS (D3) — on every PR the Codex side reviews (i.e. not authored by
//      Codex, so not a follow-up), the winning PASS also carries
//        FLAGS: changelog=<yes|no> docs=<yes|no> website=<yes|no>
//      and it must equal the PR body's `## Impact flags`. A "no" passes only
//      when the reviewer also says no, so nothing is skipped silently.
//      Follow-up PRs (authored by soc2doc-codex[bot]) need no FLAGS line.
//
// Verdict format (AGENTS.md):
//   REVIEW: PASS <head-sha>
//   FLAGS: changelog=yes docs=no website=no
//   <findings kept / rejected, with reasons>

import { flagValues, CODEX_LOGIN, CLAUDE_LOGIN } from "./pr-governance.mjs";

export { CODEX_LOGIN, CLAUDE_LOGIN };
export const DEFAULT_ALLOWED_LOGINS = Object.freeze([CODEX_LOGIN]);
export const DEFAULT_CLAUDE_LOGINS = Object.freeze([CLAUDE_LOGIN]);
export const PASS_TOKEN = "REVIEW: PASS";
export const FAIL_TOKEN = "REVIEW: FAIL";
export const FLAGS_TOKEN = "FLAGS:";

const PASS_RE = /^\s*REVIEW:\s*PASS\b/m;
const FAIL_RE = /^\s*REVIEW:\s*FAIL\b/m;
const FLAGS_RE = /^[ \t]*FLAGS:[ \t]*changelog=(yes|no)[ \t]+docs=(yes|no)[ \t]+website=(yes|no)[ \t]*$/m;
const lower = (s) => String(s || "").toLowerCase();

export function parseAllowedLogins(raw, fallback = DEFAULT_ALLOWED_LOGINS) {
  const list = String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [...fallback];
}

function normaliseSha(sha) {
  return String(sha || "").trim().toLowerCase();
}

// Does the body name a prefix (>= 7 hex) of headSha?
export function mentionsHead(body, headSha) {
  const head = normaliseSha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return false;
  const hexes = String(body || "").match(/\b[0-9a-f]{7,40}\b/gi) || [];
  return hexes.some((h) => head.startsWith(h.toLowerCase()));
}

export function verdictOf(body) {
  const text = String(body || "");
  const pass = text.search(PASS_RE);
  const fail = text.search(FAIL_RE);
  if (pass < 0 && fail < 0) return null;
  if (pass >= 0 && (fail < 0 || pass > fail)) return "PASS";
  return "FAIL";
}

// The reviewer's FLAGS line → { changelog, docs, website } or null.
export function parseVerdictFlags(body) {
  const m = String(body || "").match(FLAGS_RE);
  return m ? { changelog: m[1], docs: m[2], website: m[3] } : null;
}

// Which side reviews a PR by this author, and with which logins (D4).
export function reviewerLoginsFor(prAuthor, { codexLogins = DEFAULT_ALLOWED_LOGINS, claudeLogins = DEFAULT_CLAUDE_LOGINS } = {}) {
  const author = lower(prAuthor);
  const byCodex = codexLogins.some((l) => lower(l) === author);
  const side = byCodex ? "claude" : "codex";
  const logins = (byCodex ? claudeLogins : codexLogins).filter((l) => lower(l) !== author);
  return { side, logins };
}

// The time a verdict last changed: its last edit, else its creation.
export function verdictTime(item) {
  const t = Date.parse(item?.updatedAt || item?.createdAt || 0);
  return Number.isFinite(t) ? t : 0;
}

// items: [{ kind?, author, body, createdAt, updatedAt?, dismissed? }] — PR
// (issue) comments. kind "review" and dismissed items are ignored (rule 7).
// Returns { pass: boolean, reason, verdict?: item }.
export function findPassingVerdict(items, { headSha, allowedLogins = DEFAULT_ALLOWED_LOGINS } = {}) {
  const head = normaliseSha(headSha);
  if (!/^[0-9a-f]{40}$/.test(head)) return { pass: false, reason: "no head sha" };
  const allowed = new Set(allowedLogins.map((l) => l.toLowerCase()));
  if (!allowed.size) return { pass: false, reason: "no independent reviewer login is allowed for this PR" };
  const fromReviewer = (items || []).filter((i) => i?.kind !== "review" && !i?.dismissed && allowed.has(String(i?.author || "").toLowerCase()));
  if (!fromReviewer.length) return { pass: false, reason: `no comment or review from ${[...allowed].join(", ")}` };

  const forHead = fromReviewer
    .map((i) => ({ ...i, verdict: verdictOf(i.body) }))
    .filter((i) => i.verdict && mentionsHead(i.body, head))
    .sort((a, b) => verdictTime(a) - verdictTime(b));
  if (!forHead.length) {
    const anyVerdict = fromReviewer.some((i) => verdictOf(i.body));
    return {
      pass: false,
      reason: anyVerdict
        ? `a reviewer verdict was found, but none names the current head ${head.slice(0, 7)} — re-run the review on this commit`
        : "the reviewer has commented, but posted no REVIEW: PASS / REVIEW: FAIL verdict",
    };
  }
  const latest = forHead[forHead.length - 1];
  if (latest.verdict === "PASS") return { pass: true, reason: `REVIEW: PASS for ${head.slice(0, 7)} by ${latest.author}`, verdict: latest };
  return { pass: false, reason: `latest reviewer verdict for ${head.slice(0, 7)} is REVIEW: FAIL`, verdict: latest };
}

// The cross-review gate (D3 + D4).
// input: { items, headSha, prAuthor, prBody }. The reviewer logins are the
// two fixed App logins (rule 6); no caller can override them.
// → { pass, reason, side, reviewers, flagsRequired, verdict? }
export function evaluateCrossReview({ items, headSha, prAuthor, prBody } = {}) {
  const { side, logins } = reviewerLoginsFor(prAuthor, { codexLogins: DEFAULT_ALLOWED_LOGINS, claudeLogins: DEFAULT_CLAUDE_LOGINS });
  const flagsRequired = side === "codex";
  const base = { side, reviewers: logins, flagsRequired };
  const result = findPassingVerdict(items, { headSha, allowedLogins: logins });
  if (!result.pass) return { ...base, ...result };
  if (!flagsRequired) return { ...base, ...result };

  const body = flagValues(prBody);
  if (!body) return { ...base, pass: false, reason: "the PR body has no valid `## Impact flags` (each flag yes or no); fix the body, then the gate re-runs", verdict: result.verdict };
  const reviewer = parseVerdictFlags(result.verdict.body);
  if (!reviewer) return { ...base, pass: false, reason: `the PASS from ${result.verdict.author} carries no \`FLAGS: changelog=<yes|no> docs=<yes|no> website=<yes|no>\` line`, verdict: result.verdict };
  const diffs = ["changelog", "docs", "website"].filter((k) => body[k] !== reviewer[k]).map((k) => `${k}: PR says ${body[k]}, reviewer says ${reviewer[k]}`);
  if (diffs.length) return { ...base, pass: false, reason: `the reviewer's FLAGS differ from the PR's Impact flags (${diffs.join("; ")}); update the body or argue it in the review, then re-review`, verdict: result.verdict };
  return { ...base, pass: true, reason: `${result.reason}; FLAGS agree (changelog=${body.changelog} docs=${body.docs} website=${body.website})`, verdict: result.verdict };
}
