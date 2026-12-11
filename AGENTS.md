# Project: soc2doc_docs

## Purpose

Docs-as-code source for `docs.soc2doc.ai`, the public Mintlify documentation site for soc2doc. This repo is separate from the main Next.js app and publishes through Mintlify.

## Ownership

- `docs.json` owns Mintlify site configuration, theme, navigation, footer, and brand tokens.
- `*.mdx` pages own public docs content. Keep them calm, precise, practitioner-led, and honest.
- `scripts/honesty-grep.sh` is the local content safety gate for banned brand tokens, fabricated API claims, false audit claims, and retired parent-brand references.
- `.github/workflows/docs-ci.yml` owns repository validation before merge and after pushes to `main` (check `Validate Mintlify docs`).
- `.github/workflows/pr-governance.yml` owns the ticket line and follow-up-links check (check `pr-governance`).
- `.github/workflows/cross-review.yml` owns the two-way review gate (check `cross-review`).
- `.github/workflows/docs-followup.yml` records a merged follow-up on its original Linear ticket and closes the follow-up ticket (ITS-2115).
- `.github/pull_request_template.md` owns the PR body format.
- `OPERATIONS.md` owns publishing, review, rollback, and feedback-routing rules.

## Local Contracts

- Public docs must not fabricate API endpoints, Trust Services Criteria, certification claims, audit authority, or gap-analysis capability for the free review.
- soc2doc never performs the SOC 2 audit; independent CPA firms do.
- The free Commitment Review mirrors commitments only. It does not score, grade, or perform gap analysis.
- Describe only capabilities whose status is Built in the soc2doc checklist `.github/differentiators.md`. Unbuilt items appear only on the soc2doc.ai Coming soon page (ITS-2116, decided 2026-12-04: option B).
- Assume any stack (owner rule, 2026-12-05): readers may run locally hosted or open-source anything. Claim self-hosted or open-source support only where the soc2doc checklist column `Self-hosted stack` says Yes; when naming example tools, name at least one self-hosted or open-source option beside any commercial one.
- Brand in copy: the lowercase `soc2doc.ai` mark; "SOC 2" with a space; never "SOC2DOC" or "s2d"; "expert in the loop", never "human in the loop".
- Use the soc2doc `--s2-*` palette only: navy `#0a1f3a`, green `#15803d` / `#16a34a`, Inter. Do not use reserved parent-brand colors or positioning-guide visual tokens.
- Parent-company naming is `Generation AI LLC`. Do not use retired parent-brand names in public docs.
- Never commit Mintlify, Vercel, database, API, or customer secrets.

## Work Guidance

- Every change goes through a pull request into `main`; merges publish through the connected Mintlify GitHub App. Vikas merges. No agent merges, and no one enables auto-merge.
- The Linear ticket (team ITS) exists before the PR. The PR title carries the ITS id and the body a `Ticket: ITS-<n>` line. The `pr-governance` check fails without it.
- Roles (ITS-2115): Codex is the primary author of docs changes; Claude is the adversarial reviewer. Workflows and instruction files in this repo: Claude authors, Codex reviews. The `cross-review` check accepts only the other agent's `REVIEW: PASS <head-sha>`.
- Verdicts are PR **comments** only: `REVIEW: PASS <head-sha>` or `REVIEW: FAIL <head-sha>`. PR reviews are not read by the gate. The `cross-review` gate orders verdicts by their last edit, so editing an old comment to FAIL revokes a PASS. A PASS posted before the last PR-body edit does not count.
- The required checks `pr-governance` and `cross-review` are posted by the `soc2doc-gate` app only. Never add a workflow that posts a check with either name.
- Follow-up PRs for a soc2doc product change: branch `codex/<follow-up ITS-n>-<slug>`, and the body's `## Follow-up links` block (follow-up ticket, original ticket, original PR). On merge, `docs-followup` records the docs URLs on the original ticket and closes the follow-up ticket.
- PR bodies are public. No client or tenant names, roadmap or internal reasons; link the ticket.
- Capture buyer confusion, docs corrections, and product questions as Linear issues in team ITS with label `docs-feedback`.
- Update `CHANGELOG.md` (this repo's docs-process log, not the product changelog at soc2doc.ai/changelog) for material content, navigation, process, or policy changes. Typos and formatting-only edits may skip it.
- Keep public docs factual and reserved. Avoid combative comparisons, hype, or copy that sounds like a sales page wearing a docs costume.

## Verification

- `bash scripts/honesty-grep.sh`
- `npx -y mint@latest validate`
- `npx -y mint@latest broken-links`
- `npx -y mint@latest export --output /tmp/soc2doc-docs-export.zip`
- Public post-publish smoke: `https://docs.soc2doc.ai`, `/llms.txt`, `/sitemap.xml`, and key pages return `200`.

## Child DOX Index

None.

## Content boundary — this repo is PUBLIC

Canonical structure rules live in the private repo: `soc2doc/STRUCTURE.md`. Binding here: content arrives only by deliberate, sanitized promotion — never sourced directly from PRDs or `.planning/`. No client/tenant names, no roadmap, no internal pricing mechanics (public price: One Plan, $999/mo), no security implementation detail. Task tracking: Linear team ITS, branch names from Linear, `Ticket: ITS-<n>` in every PR body.
