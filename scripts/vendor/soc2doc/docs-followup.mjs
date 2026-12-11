#!/usr/bin/env node
// scripts/docs-followup.mjs — the post-merge half of the change record
// (ITS-2115 design D5, D6, D8). Replaces the Claude-Haiku authoring in the
// retired docs-sync.yml.
//
//   node scripts/docs-followup.mjs open      [--event <file>] [--live]
//   node scripts/docs-followup.mjs record    [--event <file>] [--live]
//   node scripts/docs-followup.mjs reconcile [--pr <n>]          (always live)
//   node scripts/docs-followup.mjs preflight                     (live, read only)
//   node scripts/docs-followup.mjs revoke-leftover [--pr <n>]  (cleanup step, if: always())
//   add --local to any live mode to use LINEAR_CODEX_TOKEN instead of the client
//   credentials (developer machine only; workflows never pass it)
//
// The event is the pull_request payload (GITHUB_EVENT_PATH in Actions, or
// --event for a local dry run). Without --live, open and record print the plan
// and touch nothing.
//
// open — on every merged ordinary PR (not a follow-up):
//   1. If any impact flag is yes: find or create ONE follow-up issue in team
//      ITS, as the Codex Linear app:
//        title    Follow-up: changelog/docs/website for <ITS-a[, ITS-b]> (PR #<n>)
//        labels   codex, Entity/SOC2doc, Source/Internal, Data/Public,
//                 Change class/Standard (Standard+ when Website is yes),
//                 Type/<FOLLOWUP_TYPE_LABEL, default Chore>
//        assignee LINEAR_FOLLOWUP_ASSIGNEE_ID (Vikas); delegate: the Codex app
//        relation related → EVERY ticket on the PR's Ticket line
//      On a re-run it reconciles an existing issue instead of skipping it:
//      every missing relation, label, assignee or delegate is added. It also
//      comments the link on the merged PR if that comment is missing.
//   2. Post the CHANGE RECORD on every ticket on the Ticket line (even when
//      every flag is no). The record lists the PR, the merged SHA, the merger,
//      the impact flags with reasons, the differentiators touched, the
//      cross-review verdict, every check run on the head with its conclusion,
//      the rollback line and the follow-up ticket. It is idempotent: a ticket
//      that already has the record for this PR is skipped.
// record — on a merged follow-up PR (`## Follow-up links`):
//   validates the original PR before writing anything. The original PR must
//   exist and be merged. It must not be a follow-up itself. Its Ticket line
//   must name the Original ticket. The follow-up issue's description must name
//   that PR. Then:
//     Communicated: changelog <url|n/a> · docs <url|n/a> · website <url|n/a> · PR <link>
//   is posted on every original ticket. The follow-up issue closes only when
//   every target it owes has been communicated, across every repo's record
//   comments on the original ticket. Otherwise the job says what is still owed
//   and keeps the issue open.
// reconcile — nightly, and on demand for one PR: re-runs open or record for
//   every merged PR labelled `followup-pending`.
// preflight — before the first live use (owner, via workflow_dispatch):
//   mints the token and checks that the team, every label, the assignee and
//   the app viewer resolve. It writes nothing.
//
// Fail loudly, leave a trail. Any Linear or GitHub error exits 1, and so does
// any mutation that returns success=false, a missing credential or a label
// that does not resolve. A live failure also puts the label `followup-pending`
// on the merged PR, so the gap is visible and the nightly reconcile retries
// it; success removes the label. The Linear token is minted per run from the
// client credentials (LINEAR_CODEX_CLIENT_ID / LINEAR_CODEX_CLIENT_SECRET) and
// revoked when the run ends. A failed revoke FAILS the run and labels the PR
// `followup-token-revoke-failed`. A static LINEAR_CODEX_TOKEN is accepted only
// with the explicit `--local` dev flag, never in a workflow. When
// LINEAR_TOKEN_FILE is set (every workflow job), the minted token is also
// written there (mode 0600, never printed) and deleted once revoked; a
// separate `if: always()` step runs `revoke-leftover`, which revokes whatever
// is still in the file, so a cancelled or failed run does not leave a 30-day
// token active. A runner killed outright runs no step at all: that residual
// is an owner-acceptance item (proposal 10e). The token is sent
// only in the Authorization header, and never printed, logged or put in
// an error message. Linear client credentials:
//   https://linear.app/developers/oauth-2-0-authentication#client-credentials-tokens

import { readFileSync, existsSync, writeFileSync, unlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  parseTicketLine,
  parseImpactFlags,
  parseFollowUpLinks,
  isFollowUpPr,
  stripComments,
  section,
  ORIGINAL_PR_REPO,
} from "./lib/pr-governance.mjs";

export const LINEAR_API = "https://api.linear.app/graphql";
export const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
export const LINEAR_REVOKE_URL = "https://api.linear.app/oauth/revoke";
// Same set in every repo: a client-credentials request with a different scope
// set replaces the app's existing tokens (Linear docs, "Client-credentials
// scope changes"). issues:create covers creating AND updating issues.
export const LINEAR_SCOPES = "read,issues:create,comments:create,app:assignable";
export const TEAM_KEY = "ITS";
export const SITE = "https://soc2doc.ai";
export const DOCS_SITE = "https://docs.soc2doc.ai";
export const TARGETS = Object.freeze(["changelog", "docs", "website"]);
// Linear label mapping (design D5): the design's short names are these grouped
// labels in the workspace. Every one is checked by `preflight` before go-live.
//   codex → codex · SOC2doc → Entity/SOC2doc · Internal → Source/Internal
//   Public → Data/Public · Change class → Change class/Standard | Standard+
//   Type → Type/<FOLLOWUP_TYPE_LABEL, default Chore>
export const BASE_LABELS = Object.freeze(["codex", "Entity/SOC2doc", "Source/Internal", "Data/Public"]);
export const PENDING_LABEL = "followup-pending";
export const REVOKE_FAILED_LABEL = "followup-token-revoke-failed";
// The required gate checks are trusted only from the soc2doc-gate GitHub App
// (repo variable GATE_APP_ID); the same id is pinned in the ruleset.
export const GATE_CHECKS = Object.freeze(["pr-governance", "cross-review"]);
export const REQUIRED_CHECKS = Object.freeze(["lint · build · check", "pr-governance", "cross-review"]);
const TIMEOUT_MS = 15_000;

// ── pure planning ─────────────────────────────────────────────────────────

export function changeClassFor(targets) {
  return targets.some((t) => t.name === "website") ? "Standard+" : "Standard";
}

export function buildFollowUpTitle(originalTickets, prNumber) {
  const list = Array.isArray(originalTickets) ? originalTickets.join(", ") : originalTickets;
  return `Follow-up: changelog/docs/website for ${list} (PR #${prNumber})`;
}

export function buildFollowUpDescription({ originalTickets, originalTicket, prNumber, prUrl, targets, changeClass, differentiators }) {
  const tickets = [].concat(originalTickets ?? originalTicket); // originalTicket: the revision-1 parameter, kept for vendored callers
  const lines = [
    `${tickets.join(", ")} merged in [PR #${prNumber}](${prUrl}). Its author flagged the customer-facing surfaces below; the code is shipped, the words are not yet.`,
    "",
    "## Targets",
    ...targets.map((t) => `- ${t.name}: ${t.reason}`),
    "",
    `Differentiators touched: ${differentiators.length ? differentiators.join(", ") : "none"}`,
    `Change class: ${changeClass}`,
    "",
    "## How to work it",
    `- Codex authors; Claude reviews; Vikas merges. Branch \`codex/<this ticket>-<slug>\`, one PR per repo (soc2doc for changelog and website, soc2doc_docs for docs).`,
    "- Each PR body carries `## Follow-up links` (this ticket, the first original ticket, the original PR) and `n/a — follow-up` on the three flags.",
    "- Changelog (`src/lib/changelog.ts`): date = the day it shipped to production, tag New, Improved or Fixed, sentence-case title, plain English, customer-visible only. No ticket ids, no client names.",
    "- Website and docs copy may describe only items marked Built in `.github/differentiators.md`. Unbuilt items appear only on the Coming soon page (ITS-2116, option B). Brand: lowercase soc2doc.ai, \"SOC 2\" with a space, \"expert in the loop\".",
    "- A website page change gets a mystery-shopper pass; changelog-only does not. End-to-end suite: n/a (scope ruling) until VB rules.",
    "- When the last follow-up PR merges, docs-followup.yml records where it was communicated on the original ticket(s) and closes this one.",
    "",
    `Original ticket: ${tickets.join(", ")}`,
    `Original PR: ${ORIGINAL_PR_REPO}#${prNumber}`,
  ];
  return lines.join("\n");
}

// The targets this ticket owes, read back from the description it was born with.
export function targetsFromDescription(description) {
  // Linear may re-render list markers as "*" and add blank lines; read tolerantly.
  const text = String(description || "").replace(/\r\n?/g, "\n");
  const m = text.match(/^#{1,3}[ \t]*Targets[ \t]*$/m);
  if (!m) return [];
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^#{1,3}\s|^Differentiators touched:/m);
  const block = next < 0 ? rest : rest.slice(0, next);
  return [...new Set([...block.matchAll(/^[-*][ \t]+(changelog|docs|website): /gm)].map((x) => x[1]))];
}

// pr: { number, title, body, author, headRef, url, merged }
// → { action: "skip"|"error"|"open", reason?, tickets, targets, audit, … }
// audit: true when a change record is owed on the tickets (every merged
// ordinary PR, even with all flags no).
export function planFollowUp(pr) {
  if (!pr?.merged) return { action: "skip", reason: "PR was closed without merging", audit: false, tickets: [] };
  if (isFollowUpPr(pr)) return { action: "skip", reason: "PR is itself a follow-up", audit: false, tickets: [] };
  const flags = parseImpactFlags(pr.body);
  if (!flags.present) return { action: "error", reason: "merged PR has no `## Impact flags` section — fix the body and re-run (gh workflow run docs-followup.yml -f mode=reconcile -f pr=<n>)" };
  const targets = [];
  const reasons = {};
  for (const name of TARGETS) {
    const f = flags.flags[name];
    if (!f || (f.value !== "yes" && f.value !== "no")) return { action: "error", reason: `merged PR's ${name} flag is missing or not yes/no` };
    reasons[name] = `${f.value} — ${f.reason}`;
    if (f.value === "yes") targets.push({ name, reason: f.reason });
  }
  const tickets = parseTicketLine(pr.body);
  if (!tickets.length) return { action: "error", reason: "merged PR has no `Ticket: ITS-<n>` line" };
  const differentiators = flags.differentiators?.ids || [];
  const base = { tickets, originalTicket: tickets[0], targets, flagReasons: reasons, differentiators, audit: true };
  if (!targets.length) return { ...base, action: "skip", reason: "all three impact flags are no (change record only)" };
  const changeClass = changeClassFor(targets);
  return {
    ...base,
    action: "open",
    changeClass,
    title: buildFollowUpTitle(tickets, pr.number),
    description: buildFollowUpDescription({ originalTickets: tickets, prNumber: pr.number, prUrl: pr.url, targets, changeClass, differentiators }),
  };
}

// The `## Rollback` section's first non-empty line, or a loud placeholder.
export function rollbackLine(body) {
  const text = section(stripComments(body), "Rollback");
  const line = text ? text.split("\n").map((l) => l.trim()).find(Boolean) : null;
  return line || "MISSING: the PR body has no ## Rollback line";
}

export const changeRecordMarker = (repo, number) => `Change record: ${repo}#${number}`;

// The SOC 2 change record posted on each original ticket at merge.
// input: { repo, pr, mergeSha, mergedBy, flagReasons, differentiators,
//          verdict: { url, title, checkUrl, appId } | null,
//          checks: [{ name, conclusion, appId?, url? }], gateAppId,
//          rollback, followUp: { identifier, url } | null }
// A gate check (pr-governance, cross-review) counts only when its source app
// is the soc2doc-gate app; anything else is shown as UNTRUSTED.
export function buildChangeRecord({ repo, pr, mergeSha, mergedBy, flagReasons, differentiators, verdict, checks, gateAppId, rollback, followUp }) {
  const trusted = (c) => !GATE_CHECKS.includes(c.name) || (gateAppId && String(c.appId) === String(gateAppId));
  const byName = new Map();
  for (const c of checks || []) if (trusted(c) || !byName.has(c.name)) byName.set(c.name, trusted(c) ? (c.conclusion || "pending") : `UNTRUSTED source app ${c.appId ?? "unknown"}`);
  const required = REQUIRED_CHECKS.map((n) => `${n}: ${byName.get(n) || "MISSING"}`);
  const others = [...byName].filter(([n]) => !REQUIRED_CHECKS.includes(n)).map(([n, c]) => `${n}: ${c}`);
  return [
    changeRecordMarker(repo, pr.number),
    `- PR: ${pr.url} · author ${pr.author || "UNKNOWN"}`,
    `- Approval: merged by ${mergedBy || "UNKNOWN"} at ${String(mergeSha || "").slice(0, 12) || "UNKNOWN"} (the merge is the owner's approval; agents never merge)`,
    `- Impact flags: changelog ${flagReasons.changelog} · docs ${flagReasons.docs} · website ${flagReasons.website}`,
    `- Differentiators touched: ${differentiators.length ? differentiators.join(", ") : "none"}`,
    `- Cross-review: ${verdict ? `${verdict.title} · verdict ${verdict.url} · check ${verdict.checkUrl} (source: soc2doc-gate app ${verdict.appId})` : "MISSING: no passing cross-review check from the soc2doc-gate app on the merged head"}`,
    `- Required checks: ${required.join(" · ")}`,
    ...(others.length ? [`- Other checks: ${others.join(" · ")}`] : []),
    `- Rollback: ${rollback}`,
    `- Follow-up: ${followUp ? `[${followUp.identifier}](${followUp.url})` : "none (all impact flags no)"}`,
  ].join("\n");
}

// Public URL for a changed soc2doc file, or null when it is not a public page.
const PRIVATE_ROUTES = /^(console|desk|stakeholder|api|ui-fixtures|login|demo-login|prototype|trust|nda|expert-agreement)(\/|$)/;
export function websiteUrlFor(file) {
  let m = file.match(/^content\/blog\/([^/]+)\.mdx$/);
  if (m) return `${SITE}/blog/${m[1]}`;
  m = file.match(/^src\/app\/(llms(?:-full)?\.txt)\/route\.ts$/);
  if (m) return `${SITE}/${m[1]}`;
  m = file.match(/^src\/app\/(.*?)\/?page\.tsx$/);
  if (!m) return null;
  const segments = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
  const cut = segments.findIndex((s) => s.startsWith("["));
  const route = (cut < 0 ? segments : segments.slice(0, cut)).join("/");
  if (PRIVATE_ROUTES.test(route)) return null;
  if (route === "changelog") return null; // the changelog is its own target
  return route ? `${SITE}/${route}` : `${SITE}/`;
}

// Docs URL for a changed soc2doc_docs file (Mintlify: path without .mdx; index → folder).
export function docsUrlFor(file) {
  if (!/\.mdx?$/.test(file) || /^(snippets|\.github)\//.test(file) || /(^|\/)(README|AGENTS|CHANGELOG|OPERATIONS)\.md$/.test(file)) return null;
  const route = file.replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "");
  return route ? `${DOCS_SITE}/${route}` : `${DOCS_SITE}/`;
}

// Top entry date in src/lib/changelog.ts (newest first), or null.
export function topChangelogDate(source) {
  const m = String(source || "").match(/date:\s*"(\d{4}-\d{2}-\d{2})"/);
  return m ? m[1] : null;
}

// files: changed paths of the merged follow-up PR. repo: "soc2doc" | "soc2doc_docs".
export function communicatedFrom(files, { repo = "soc2doc", changelogTopDate = null } = {}) {
  const out = { changelog: null, docs: null, website: null };
  if (repo === "soc2doc_docs") {
    const urls = [...new Set(files.map(docsUrlFor).filter(Boolean))];
    out.docs = urls.length ? urls.join(", ") : null;
    return out;
  }
  if (files.includes("src/lib/changelog.ts")) out.changelog = changelogTopDate ? `${SITE}/changelog#${changelogTopDate}` : `${SITE}/changelog`;
  const urls = [...new Set(files.map(websiteUrlFor).filter(Boolean))];
  out.website = urls.length ? urls.join(", ") : null;
  return out;
}

export function buildCommunicatedComment({ changelog, docs, website, prUrl }) {
  return `Communicated: changelog ${changelog || "n/a"} · docs ${docs || "n/a"} · website ${website || "n/a"} · PR ${prUrl}`;
}

// Which targets the original ticket's Communicated comments already cover
// (from every repo's record job, so a two-repo follow-up reconciles).
export function communicatedTargets(commentBodies) {
  const done = new Set();
  for (const body of commentBodies || []) {
    const m = String(body).match(/^Communicated: changelog (\S+) · docs (.+?) · website (.+?) · PR (\S+)/m);
    if (!m) continue;
    if (m[1] !== "n/a") done.add("changelog");
    if (m[2] !== "n/a") done.add("docs");
    if (m[3] !== "n/a") done.add("website");
  }
  return done;
}

export function remainingTargets(targets, done) {
  return targets.filter((t) => !done.has(t));
}

// pr as for planFollowUp; files: changed paths; changelogTopDate from the merge commit.
export function planRecord(pr, { files = [], repo = "soc2doc", changelogTopDate = null } = {}) {
  if (!pr?.merged) return { action: "skip", reason: "PR was closed without merging" };
  const links = parseFollowUpLinks(pr.body);
  if (!isFollowUpPr(pr) || !links) return { action: "skip", reason: "not a follow-up PR" };
  if (!links.followUpTicket || !links.originalTicket || !links.originalPr) {
    return { action: "error", reason: "merged follow-up PR has an incomplete `## Follow-up links` section" };
  }
  const originalPrNumber = Number(links.originalPr); // parseFollowUpLinks returns the PR number
  const communicated = communicatedFrom(files, { repo, changelogTopDate });
  return {
    action: "record",
    followUpTicket: links.followUpTicket,
    originalTicket: links.originalTicket,
    originalPrNumber,
    communicated,
    comment: buildCommunicatedComment({ ...communicated, prUrl: pr.url }),
  };
}

// Before record writes anything: is the claimed original real and consistent?
// originalPr: the GitHub pulls API object (or null); followUpIssue: { description }.
// → [] when valid, else the reasons.
export function validateOriginal({ plan, originalPr, followUpIssue }) {
  const errors = [];
  const ref = `${ORIGINAL_PR_REPO}#${plan.originalPrNumber}`;
  if (!Number.isInteger(plan.originalPrNumber) || plan.originalPrNumber < 1) return [`Original PR ${ref} is not a PR number`];
  if (!originalPr) return [`Original PR ${ref} does not exist`];
  if (!originalPr.merged_at) errors.push(`Original PR ${ref} is not merged`);
  if (originalPr.number !== undefined && originalPr.number !== plan.originalPrNumber) errors.push(`Original PR object is #${originalPr.number}, not #${plan.originalPrNumber}`);
  if (originalPr.base?.ref && originalPr.base.ref !== "main") errors.push(`Original PR ${ref} was merged into ${originalPr.base.ref}, not main`);
  if (originalPr.html_url && originalPr.html_url !== `https://github.com/${ORIGINAL_PR_REPO}/pull/${plan.originalPrNumber}`) errors.push(`Original PR URL ${originalPr.html_url} is not ${ref}`);
  const body = stripComments(originalPr.body || "");
  if (isFollowUpPr({ author: originalPr.user?.login, headRef: originalPr.head?.ref })) errors.push(`Original PR ${ref} is itself a follow-up`);
  const tickets = parseTicketLine(body);
  if (!tickets.includes(plan.originalTicket)) errors.push(`Original PR ${ref}'s Ticket line (${tickets.join(", ") || "none"}) does not name ${plan.originalTicket}`);
  if (!followUpIssue) errors.push(`follow-up ticket ${plan.followUpTicket} not found`);
  else if (!new RegExp(`^Original PR: ${ref.replace(/[.\-/#]/g, "\\$&")}\\s*$`, "m").test(String(followUpIssue.description || ""))) {
    errors.push(`follow-up ticket ${plan.followUpTicket} was not opened for ${ref}`);
  }
  return errors;
}

// What an existing follow-up issue is missing OR has wrong, against what open
// requires. A different assignee or delegate is corrected, not only a missing one.
// issue: { relatedIds: [], labelIds: [], assigneeId, delegateId }
export function followUpGaps(issue, { originalIds, labelIds, assigneeId, delegateId }) {
  return {
    relations: originalIds.filter((id) => !issue.relatedIds.includes(id)),
    labels: labelIds.filter((id) => !issue.labelIds.includes(id)),
    assignee: issue.assigneeId === assigneeId ? null : assigneeId,
    delegate: issue.delegateId === delegateId ? null : delegateId,
  };
}

export function prFromApi(p) {
  if (!p) return null;
  return {
    number: p.number,
    title: p.title || "",
    body: stripComments(p.body || ""),
    author: p.user?.login || "",
    headRef: p.head?.ref || "",
    headSha: p.head?.sha || null,
    url: p.html_url,
    merged: p.merged === true || Boolean(p.merged_at),
    mergeSha: p.merge_commit_sha || null,
    mergedBy: p.merged_by?.login || null,
  };
}
export function prFromEvent(event) {
  return prFromApi(event?.pull_request);
}

// ── network (behind --live) ───────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The Linear credential for this run: a token minted from the client
// credentials. LINEAR_CODEX_TOKEN is accepted only with { local: true } (the
// --local dev flag); workflows never pass it. Never logged.
// → { token, minted }
export async function linearToken(env, fetchImpl = fetch, { local = false } = {}) {
  if (env.LINEAR_CODEX_CLIENT_ID && env.LINEAR_CODEX_CLIENT_SECRET) {
    const res = await fetchImpl(LINEAR_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.LINEAR_CODEX_CLIENT_ID, client_secret: env.LINEAR_CODEX_CLIENT_SECRET, scope: LINEAR_SCOPES }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) throw new Error(`Linear token mint failed (HTTP ${res.status}${json.error ? `: ${json.error}` : ""})`);
    return { token: json.access_token, minted: true };
  }
  if (local && env.LINEAR_CODEX_TOKEN) return { token: env.LINEAR_CODEX_TOKEN, minted: false };
  if (env.LINEAR_CODEX_TOKEN) throw new Error("LINEAR_CODEX_TOKEN is set but static tokens are refused outside --local; use the client credentials LINEAR_CODEX_CLIENT_ID / LINEAR_CODEX_CLIENT_SECRET");
  throw new Error("no Linear credential: set the repo secrets LINEAR_CODEX_CLIENT_ID and LINEAR_CODEX_CLIENT_SECRET (Codex · GitHub Actions app)");
}

// Revoke a minted token. true only on HTTP 200.
export async function revokeLinearToken(token, fetchImpl = fetch) {
  const res = await fetchImpl(LINEAR_REVOKE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return res.status === 200;
}

// Synchronous revoke retry for the one case the cleanup step cannot cover
// (the token never reached the file): REVOKE_ATTEMPTS tries, backoff
// doubling from backoffMs (env LINEAR_REVOKE_BACKOFF_MS, default 1000).
export const REVOKE_ATTEMPTS = 3;
export function backoffFrom(env) {
  const n = Number(env?.LINEAR_REVOKE_BACKOFF_MS);
  return Number.isFinite(n) && n >= 0 && env?.LINEAR_REVOKE_BACKOFF_MS !== "" && env?.LINEAR_REVOKE_BACKOFF_MS !== undefined ? n : 1000;
}
export async function revokeWithRetry(token, fetchImpl = fetch, { attempts = REVOKE_ATTEMPTS, backoffMs = 1000 } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (await revokeLinearToken(token, fetchImpl).catch(() => false)) return true;
    if (i < attempts - 1 && backoffMs > 0) await new Promise((r) => setTimeout(r, backoffMs * 2 ** i));
  }
  return false;
}

// Mint → use → revoke. fn receives the linear() client. A failed revoke
// fails the run with code REVOKE_FAILED (runFailed says whether the work
// itself also failed); the caller labels the PR followup-token-revoke-failed.
export async function withLinear(env, fetchImpl, log, fn, { local = false } = {}) {
  const { token, minted } = await linearToken(env, fetchImpl, { local });
  // Hand the token to the always-run cleanup step before using it.
  // If the hand-over fails, revoke at once and stop: no unrecorded live token.
  if (minted && env.LINEAR_TOKEN_FILE) {
    try { writeFileSync(env.LINEAR_TOKEN_FILE, token, { mode: 0o600 }); }
    catch (w) {
      // No file means the cleanup step cannot retry, so retry here.
      const revoked = await revokeWithRetry(token, fetchImpl, { backoffMs: backoffFrom(env) });
      if (revoked) throw new Error(`could not write the Linear token file (${w.code || "error"}); token revoked, nothing ran`);
      const r = new Error(`could not write the Linear token file (${w.code || "error"}) and ${REVOKE_ATTEMPTS} revoke attempts failed: a live Linear token may remain. The owner must rotate the "Codex · GitHub Actions" app's client secret in Linear, which revokes every client-credentials token.`);
      r.code = "REVOKE_FAILED";
      r.runFailed = true;
      throw r;
    }
  }
  let result, err = null;
  try { result = await fn(makeLinear({ token, fetchImpl })); } catch (e) { err = e; }
  if (minted) {
    const revoked = await revokeLinearToken(token, fetchImpl).catch(() => false);
    if (!revoked) {
      // The file stays: the cleanup step retries the revoke.
      const r = new Error(`could not revoke this run's Linear token${err ? `; the run also failed: ${err.message}` : ""}`);
      r.code = "REVOKE_FAILED";
      r.runFailed = Boolean(err);
      throw r;
    }
    if (env.LINEAR_TOKEN_FILE && existsSync(env.LINEAR_TOKEN_FILE)) unlinkSync(env.LINEAR_TOKEN_FILE);
  }
  if (err) throw err;
  return result;
}

export function makeLinear({ token, fetchImpl = fetch }) {
  if (!token) throw new Error("no Linear token: the follow-up cannot be written to Linear");
  return async function linear(query, variables = {}) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      let res;
      try {
        res = await fetchImpl(LINEAR_API, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        if (attempt === 3) throw new Error(`Linear request failed after 3 attempts (${e?.name || "error"})`);
        await sleep(attempt * 2000);
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 3) throw new Error(`Linear HTTP ${res.status} after 3 attempts`);
        await sleep(attempt * 2000);
        continue;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.errors?.length) {
        throw new Error(`Linear error (HTTP ${res.status}): ${(json.errors || []).map((e) => e.message).join("; ") || "no detail"}`);
      }
      return json.data;
    }
  };
}

// A mutation payload must say success: true, or the run fails.
export function must(payload, what) {
  if (!payload?.success) throw new Error(`Linear ${what} returned success=false`);
  return payload;
}

export function makeGitHub({ token, repo, fetchImpl = fetch }) {
  if (!token) throw new Error("GITHUB_TOKEN is not set");
  return async function gh(method, path, body, { allow404 = false, base } = {}) {
    const res = await fetchImpl(`https://api.github.com/repos/${base || repo}${path}`, {
      method,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}

const Q = {
  team: `query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key states { nodes { id name type } } } } }`,
  labels: `query { issueLabels(first: 250) { nodes { id name isGroup team { key } parent { name } } } }`,
  viewer: `query { viewer { id name } }`,
  user: `query($id: String!) { user(id: $id) { id name active } }`,
  issue: `query($id: String!) { issue(id: $id) { id identifier url title description state { type } assignee { id } delegate { id } labels { nodes { id } } relations { nodes { relatedIssue { id } } } inverseRelations { nodes { issue { id } } } comments(first: 250) { nodes { body } } } }`,
  byTitle: `query($title: String!) { issues(first: 5, filter: { team: { key: { eq: "${TEAM_KEY}" } }, title: { eq: $title } }) { nodes { id identifier url state { type } } } }`,
  create: `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }`,
  relate: `mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`,
  comment: `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`,
  update: `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
};

// "Parent/Name" or "name" → label id, from ITS-team or workspace labels.
export function resolveLabelIds(wanted, nodes) {
  const usable = nodes.filter((n) => !n.isGroup && (!n.team || n.team.key === TEAM_KEY));
  return wanted.map((w) => {
    const [parent, name] = w.includes("/") ? w.split("/") : [null, w];
    const hits = usable.filter((n) => n.name === name && (parent ? n.parent?.name === parent : !n.parent));
    if (hits.length !== 1) throw new Error(`Linear label "${w}" ${hits.length ? "is ambiguous" : "was not found"} in team ${TEAM_KEY}`);
    return hits[0].id;
  });
}

function footer(env) {
  const run = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : "local run";
  return `\n\n— docs-followup.yml as the Codex Linear app (ITS-2115) · ${run}`;
}

const issueShape = (i) => ({
  relatedIds: [...(i.relations?.nodes || []).map((r) => r.relatedIssue?.id), ...(i.inverseRelations?.nodes || []).map((r) => r.issue?.id)].filter(Boolean),
  labelIds: (i.labels?.nodes || []).map((l) => l.id),
  assigneeId: i.assignee?.id || null,
  delegateId: i.delegate?.id || null,
});

async function getIssue(linear, id) {
  return (await linear(Q.issue, { id })).issue || null;
}

async function commentOnce(linear, issue, marker, body) {
  if ((issue.comments?.nodes || []).some((c) => String(c.body).startsWith(marker))) return false;
  must((await linear(Q.comment, { input: { issueId: issue.id, body } })).commentCreate, `commentCreate on ${issue.identifier}`);
  return true;
}

async function ghCommentOnce(gh, number, marker, body) {
  const comments = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh("GET", `/issues/${number}/comments?per_page=100&page=${page}`);
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  if (comments.some((c) => String(c.body || "").includes(marker))) return false;
  await gh("POST", `/issues/${number}/comments`, { body });
  return true;
}

// The merged head's check runs and the passing cross-review verdict. For the
// gate checks only runs from the soc2doc-gate app (gateAppId) count; the
// newest such run per name wins. Other checks: newest run per name.
export function evidenceFromRuns(runs, gateAppId) {
  const byTime = [...(runs || [])].sort((a, b) => Date.parse(a.completed_at || a.started_at || 0) - Date.parse(b.completed_at || b.started_at || 0));
  const latest = new Map();
  const fromGate = (r) => gateAppId && String(r.app?.id) === String(gateAppId);
  for (const r of byTime) {
    if (GATE_CHECKS.includes(r.name) && !fromGate(r) && latest.has(r.name) && fromGate(latest.get(r.name))) continue; // never let a look-alike displace the gate's run
    latest.set(r.name, r);
  }
  const checks = [...latest.values()].map((r) => ({ name: r.name, conclusion: r.conclusion || r.status, appId: r.app?.id ?? null, url: r.html_url || null }));
  const xr = latest.get("cross-review");
  const verdict = xr && fromGate(xr) && xr.conclusion === "success"
    ? { title: xr.output?.title || "REVIEW: PASS", url: xr.details_url || xr.html_url, checkUrl: xr.html_url, appId: xr.app.id }
    : null;
  return { checks, verdict };
}

async function headEvidence(gh, sha, gateAppId) {
  if (!sha) return { checks: [], verdict: null };
  const res = await gh("GET", `/commits/${sha}/check-runs?per_page=100`);
  return evidenceFromRuns(res?.check_runs || [], gateAppId);
}

export async function runOpen(pr, { live, local = false, env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  const plan = planFollowUp(pr);
  log(JSON.stringify({ mode: "open", pr: pr?.number, action: plan.action, reason: plan.reason, tickets: plan.tickets, title: plan.title, targets: plan.targets, changeClass: plan.changeClass }));
  if (plan.action === "error") throw new Error(plan.reason);
  if (!plan.audit || !live) return plan;
  return withLinear(env, fetchImpl, log, (linear) => openLive(pr, plan, { env, fetchImpl, log, linear }), { local });
}

async function openLive(pr, plan, { env, fetchImpl, log, linear }) {
  const gh = makeGitHub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, fetchImpl });
  const originals = [];
  for (const t of plan.tickets) {
    const o = await getIssue(linear, t);
    if (!o) throw new Error(`original ticket ${t} not found`);
    originals.push(o);
  }

  let issue = null;
  let created = false;
  if (plan.action === "open") {
    const assigneeId = env.LINEAR_FOLLOWUP_ASSIGNEE_ID;
    if (!assigneeId) throw new Error("LINEAR_FOLLOWUP_ASSIGNEE_ID is not set (repo variable: Vikas's Linear user id; every ticket is assigned at creation)");
    const team = (await linear(Q.team, { key: TEAM_KEY })).teams.nodes[0];
    if (!team) throw new Error(`Linear team ${TEAM_KEY} not visible to the Codex app`);
    const labelIds = resolveLabelIds(
      [...BASE_LABELS, `Change class/${plan.changeClass}`, `Type/${env.FOLLOWUP_TYPE_LABEL || "Chore"}`],
      (await linear(Q.labels)).issueLabels.nodes,
    );
    const delegateId = (await linear(Q.viewer)).viewer.id; // D5: always delegated to the Codex app; no off switch

    const existing = (await linear(Q.byTitle, { title: plan.title })).issues.nodes.filter((n) => n.state?.type !== "canceled");
    if (existing.length) {
      issue = existing[0];
      log(`follow-up already exists: ${issue.identifier} — reconciling`);
    } else {
      const input = { teamId: team.id, title: plan.title, description: plan.description, labelIds, assigneeId, delegateId };
      issue = must((await linear(Q.create, { input })).issueCreate, "issueCreate").issue;
      if (!issue?.id) throw new Error("Linear issueCreate returned no issue");
      created = true;
    }
    // Reconcile: whether new or existing, every required property must hold.
    const full = await getIssue(linear, issue.id);
    if (!full) throw new Error(`follow-up ${issue.identifier} vanished after create`);
    const gaps = followUpGaps(issueShape(full), { originalIds: originals.map((o) => o.id), labelIds, assigneeId, delegateId });
    for (const relatedIssueId of gaps.relations) {
      must((await linear(Q.relate, { input: { issueId: full.id, relatedIssueId, type: "related" } })).issueRelationCreate, "issueRelationCreate");
    }
    const update = {};
    if (gaps.labels.length) update.labelIds = [...new Set([...issueShape(full).labelIds, ...labelIds])];
    if (gaps.assignee) update.assigneeId = gaps.assignee;
    if (gaps.delegate) update.delegateId = gaps.delegate;
    if (Object.keys(update).length) must((await linear(Q.update, { id: full.id, input: update })).issueUpdate, "issueUpdate (reconcile)");
    const marker = `Follow-up for changelog/docs/website: [${issue.identifier}]`;
    await ghCommentOnce(gh, pr.number, marker, `${marker}(${issue.url}) (${plan.targets.map((t) => t.name).join(", ")}).\nCodex authors it; Claude reviews; Vikas merges.`);
  }

  // The change record on every original ticket (D8 audit trail).
  const repoName = String(env.GITHUB_REPOSITORY || ORIGINAL_PR_REPO);
  if (!env.GATE_APP_ID) throw new Error("GATE_APP_ID is not set (repo variable: the soc2doc-gate app id; the change record trusts gate checks only from it)");
  const { checks, verdict } = await headEvidence(gh, pr.headSha, env.GATE_APP_ID);
  const record = buildChangeRecord({
    repo: repoName, pr, mergeSha: pr.mergeSha, mergedBy: pr.mergedBy, flagReasons: plan.flagReasons,
    differentiators: plan.differentiators, verdict, checks, gateAppId: env.GATE_APP_ID, rollback: rollbackLine(pr.body),
    followUp: issue ? { identifier: issue.identifier, url: issue.url } : null,
  });
  for (const o of originals) await commentOnce(linear, o, changeRecordMarker(repoName, pr.number), record + footer(env));
  log(issue ? `${created ? "opened" : "reconciled"} ${issue.identifier} ${issue.url}; change record on ${plan.tickets.join(", ")}` : `change record on ${plan.tickets.join(", ")}`);
  return { ...plan, issue, created, record };
}

// originalPr (optional): the original PR's GitHub API object, already fetched
// by the caller. soc2doc_docs passes it (fetched with the soc2doc-gate token,
// which can read the private soc2doc repo); it is validated again here.
export async function runRecord(pr, { live, local = false, env = process.env, fetchImpl = fetch, log = console.log, files: givenFiles, changelogSource, originalPr: givenOriginalPr } = {}) {
  const repoName = String(env.GITHUB_REPOSITORY || ORIGINAL_PR_REPO).split("/")[1];
  let files = givenFiles;
  let gh = null;
  if (live && pr?.merged) gh = makeGitHub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, fetchImpl });
  if (!files && gh) {
    files = [];
    for (let page = 1; page <= 30; page++) {
      const batch = await gh("GET", `/pulls/${pr.number}/files?per_page=100&page=${page}`);
      files.push(...batch.map((f) => f.filename));
      if (batch.length < 100) break;
    }
  }
  const source = changelogSource ?? (existsSync("src/lib/changelog.ts") ? readFileSync("src/lib/changelog.ts", "utf8") : "");
  const plan = planRecord(pr, { files: files || [], repo: repoName, changelogTopDate: topChangelogDate(source) });
  log(JSON.stringify({ mode: "record", pr: pr?.number, action: plan.action, reason: plan.reason, comment: plan.comment }));
  if (plan.action === "error") throw new Error(plan.reason);
  if (plan.action !== "record" || !live) return plan;
  return withLinear(env, fetchImpl, log, (linear) => recordLive(pr, plan, { env, log, linear, gh, givenOriginalPr }), { local });
}

async function recordLive(pr, plan, { env, log, linear, gh, givenOriginalPr }) {
  const followUp = await getIssue(linear, plan.followUpTicket);
  const originalPr = givenOriginalPr !== undefined ? givenOriginalPr : await gh("GET", `/pulls/${plan.originalPrNumber}`, null, { allow404: true, base: ORIGINAL_PR_REPO });
  const problems = validateOriginal({ plan, originalPr, followUpIssue: followUp });
  if (problems.length) throw new Error(`refusing to record: ${problems.join("; ")}`);

  // Every ticket on the original PR's Ticket line gets the Communicated line.
  const tickets = parseTicketLine(stripComments(originalPr.body || ""));
  const originals = [];
  for (const t of tickets) {
    const o = await getIssue(linear, t);
    if (!o) throw new Error(`original ticket ${t} not found`);
    originals.push(o);
  }
  for (const o of originals) {
    if ((o.comments?.nodes || []).some((c) => String(c.body).includes(`· PR ${pr.url}`))) { log(`Communicated record for this PR already on ${o.identifier}`); continue; }
    must((await linear(Q.comment, { input: { issueId: o.id, body: plan.comment + footer(env) } })).commentCreate, `commentCreate on ${o.identifier}`);
  }

  const primary = originals.find((o) => o.identifier === plan.originalTicket);
  if (!primary) throw new Error(`original ticket ${plan.originalTicket} is not on the original PR's Ticket line`);
  const owed = targetsFromDescription(followUp.description);
  // Never close on missing evidence: a follow-up without readable targets is an error, not "nothing owed".
  if (!owed.length) throw new Error(`follow-up ${plan.followUpTicket} has no readable \`## Targets\` list; fix its description and re-run reconcile`);
  const done = communicatedTargets([...(primary.comments?.nodes || []).map((c) => c.body), plan.comment]);
  const remaining = remainingTargets(owed, done);
  const team = (await linear(Q.team, { key: TEAM_KEY })).teams.nodes[0];
  const states = team.states.nodes;
  if (!remaining.length) {
    const doneState = states.find((s) => s.type === "completed" && s.name === "Done") || states.find((s) => s.type === "completed");
    must((await linear(Q.comment, {
      input: {
        issueId: followUp.id,
        body: `Closing: every flagged target is communicated (${owed.join(", ") || "none listed"}). Last PR: ${pr.url}. Record on ${tickets.join(", ")}: ${plan.comment}${footer(env)}`,
      },
    })).commentCreate, "commentCreate (closing)");
    if (followUp.state?.type !== "completed") must((await linear(Q.update, { id: followUp.id, input: { stateId: doneState.id } })).issueUpdate, "issueUpdate (close)");
    log(`closed ${plan.followUpTicket}`);
  } else {
    must((await linear(Q.comment, { input: { issueId: followUp.id, body: `PR ${pr.url} merged. Still owed: ${remaining.join(", ")}. Kept open.${footer(env)}` } })).commentCreate, "commentCreate (owed)");
    // The Linear GitHub integration may have closed it on this merge; reopen while targets remain.
    if (followUp.state?.type === "completed") {
      const started = states.find((s) => s.type === "started" && s.name === "In Progress") || states.find((s) => s.type === "started");
      must((await linear(Q.update, { id: followUp.id, input: { stateId: started.id } })).issueUpdate, "issueUpdate (reopen)");
    }
    log(`${plan.followUpTicket} kept open; owed: ${remaining.join(", ")}`);
  }
  return { ...plan, remaining, tickets };
}

// Mark or clear the durable failure state on the merged PR.
export async function setPending(gh, number, pending) {
  if (pending) await gh("POST", `/issues/${number}/labels`, { labels: [PENDING_LABEL] });
  else await gh("DELETE", `/issues/${number}/labels/${encodeURIComponent(PENDING_LABEL)}`, null, { allow404: true });
}

// Which labels a failure leaves on the merged PR: a revoke failure gets its
// own security label; a failure of the work itself keeps followup-pending.
export function failureLabels(e) {
  if (e?.code === "REVOKE_FAILED") return e.runFailed ? [REVOKE_FAILED_LABEL, PENDING_LABEL] : [REVOKE_FAILED_LABEL];
  return [PENDING_LABEL];
}

export async function markFailure(gh, number, e) {
  await gh("POST", `/issues/${number}/labels`, { labels: failureLabels(e) });
}

// Cleanup step (if: always()): revoke any token a cancelled/failed run left in
// LINEAR_TOKEN_FILE. → { revoked: boolean | null } (null: nothing to revoke).
// On failure it labels the PR followup-token-revoke-failed and throws.
export async function runRevokeLeftover({ prNumber, env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  const file = env.LINEAR_TOKEN_FILE;
  if (!file || !existsSync(file)) { log("no leftover Linear token"); return { revoked: null }; }
  const token = readFileSync(file, "utf8").trim();
  const revoked = token ? await revokeLinearToken(token, fetchImpl).catch(() => false) : true;
  if (revoked) { unlinkSync(file); log("leftover Linear token revoked"); return { revoked: true }; }
  if (prNumber && env.GITHUB_TOKEN) {
    const gh = makeGitHub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, fetchImpl });
    await gh("POST", `/issues/${Number(prNumber)}/labels`, { labels: [REVOKE_FAILED_LABEL] });
  }
  const e = new Error("cleanup could not revoke the leftover Linear token; the owner rotates the app's client secret");
  e.code = "REVOKE_FAILED";
  throw e;
}

async function runFor(pr, opts) {
  return isFollowUpPr(pr) && parseFollowUpLinks(pr.body) ? runRecord(pr, opts) : runOpen(pr, opts);
}

// Re-run every merged PR labelled followup-pending (or one PR). Returns failures.
export async function runReconcile({ prNumber, local = false, env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  const gh = makeGitHub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, fetchImpl });
  let numbers = [];
  if (prNumber) numbers = [Number(prNumber)];
  else {
    for (let page = 1; page <= 10; page++) {
      const batch = await gh("GET", `/issues?state=closed&labels=${encodeURIComponent(PENDING_LABEL)}&per_page=100&page=${page}`);
      numbers.push(...batch.filter((i) => i.pull_request).map((i) => i.number));
      if (batch.length < 100) break;
    }
  }
  const failures = [];
  for (const n of numbers) {
    const pr = prFromApi(await gh("GET", `/pulls/${n}`));
    if (!pr?.merged) { log(`#${n}: not merged, skipped`); continue; }
    try {
      await runFor(pr, { live: true, local, env, fetchImpl, log });
      await setPending(gh, n, false);
      log(`#${n}: reconciled`);
    } catch (e) {
      failures.push(`#${n}: ${e.message}`);
      await markFailure(gh, n, e).catch(() => {});
    }
  }
  return failures;
}

// Read-only go-live check (owner): credentials, team, labels, assignee, viewer.
export async function runPreflight({ local = false, env = process.env, fetchImpl = fetch, log = console.log } = {}) {
  return withLinear(env, fetchImpl, log, (linear) => preflightLive(linear, { env, log }), { local });
}

async function preflightLive(linear, { env, log }) {
  const team = (await linear(Q.team, { key: TEAM_KEY })).teams.nodes[0];
  if (!team) throw new Error(`team ${TEAM_KEY} not visible`);
  log(`ok  team ${TEAM_KEY}`);
  const wanted = [...BASE_LABELS, "Change class/Standard", "Change class/Standard+", `Type/${env.FOLLOWUP_TYPE_LABEL || "Chore"}`];
  resolveLabelIds(wanted, (await linear(Q.labels)).issueLabels.nodes);
  log(`ok  labels ${wanted.join(", ")}`);
  if (!env.LINEAR_FOLLOWUP_ASSIGNEE_ID) throw new Error("LINEAR_FOLLOWUP_ASSIGNEE_ID is not set");
  const user = (await linear(Q.user, { id: env.LINEAR_FOLLOWUP_ASSIGNEE_ID })).user;
  if (!user?.active) throw new Error("the assignee is not an active Linear user");
  log(`ok  assignee ${user.name}`);
  if (!env.GATE_APP_ID) throw new Error("GATE_APP_ID is not set (repo variable)");
  log(`ok  gate app id ${env.GATE_APP_ID}`);
  const viewer = (await linear(Q.viewer)).viewer;
  log(`ok  app viewer ${viewer.name} (delegate)`);
  return true;
}

// ── CLI ───────────────────────────────────────────────────────────────────

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv) {
  const mode = argv[0];
  const live = argv.includes("--live");
  const local = argv.includes("--local"); // developer machine only; no workflow passes it
  try {
    if (mode === "preflight") { await runPreflight({ local }); return 0; }
    if (mode === "revoke-leftover") { await runRevokeLeftover({ prNumber: arg(argv, "--pr") }); return 0; }
    if (mode === "reconcile") {
      const failures = await runReconcile({ prNumber: arg(argv, "--pr"), local });
      for (const f of failures) console.error(`::error title=docs-followup reconcile::${f}`);
      return failures.length ? 1 : 0;
    }
  } catch (e) {
    console.error(`::error title=docs-followup ${mode} failed::${e.message}`);
    return 1;
  }
  const eventPath = arg(argv, "--event") || process.env.GITHUB_EVENT_PATH;
  if (!["open", "record"].includes(mode) || !eventPath) {
    console.error("usage: node scripts/docs-followup.mjs open|record [--event <file>] [--live] | reconcile [--pr <n>] | preflight | revoke-leftover [--pr <n>]");
    return 2;
  }
  const pr = prFromEvent(JSON.parse(readFileSync(eventPath, "utf8")));
  if (!pr) {
    console.error("docs-followup: the event carries no pull_request");
    return 1;
  }
  const gh = live && process.env.GITHUB_TOKEN ? makeGitHub({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY }) : null;
  try {
    if (mode === "open") await runOpen(pr, { live, local });
    else await runRecord(pr, { live, local });
    if (gh && pr.merged) await setPending(gh, pr.number, false);
    return 0;
  } catch (e) {
    // Messages are built here and never include a token.
    console.error(`::error title=docs-followup ${mode} failed::${e.message}`);
    if (gh && pr.merged) await markFailure(gh, pr.number, e).catch(() => console.error(`::error::could not label #${pr.number} ${failureLabels(e).join(", ")}`));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.argv.slice(2)));
}
