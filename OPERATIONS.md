# Docs Operations

This repo publishes `docs.soc2doc.ai` through the Mintlify GitHub App. The docs are public product commitments, so changes move through the same basic control surface as product work: Linear issue, PR, checks, preview review, owner approval when needed, then merge.

## Change Control

Use a pull request for every change. A material change is any edit that changes product behavior, positioning, security/confidentiality language, pricing, API claims, navigation, or the operating process in this file.

Small typo fixes may merge with a short PR, but still run the gates and still carry a ticket.

Roles (ITS-2115): Codex authors docs changes and Claude reviews them. Workflow and instruction-file changes: Claude authors and Codex reviews. Vikas merges. No agent merges its own work or enables auto-merge.

Before merge:

1. The Linear ticket (team ITS) exists. The PR title carries the ITS id; the body carries `Ticket: ITS-<n>`.
2. A follow-up PR also carries the `## Follow-up links` block: `Follow-up ticket: ITS-<n>`, `Original ticket: ITS-<n>`, `Original PR: Generation-AI-LLC/soc2doc#<n>`.
3. Run `bash scripts/honesty-grep.sh`.
4. Run `npx -y mint@latest validate`.
5. Run `npx -y mint@latest broken-links`.
6. Run `npx -y mint@latest export --output /tmp/soc2doc-docs-export.zip`.
7. Review the Mintlify PR preview URL from the GitHub App.
8. The other agent posts `REVIEW: PASS <head-sha>` (the `cross-review` check).
9. Get owner approval for material product, positioning, security, pricing, or API language.

Copy may describe only capabilities marked Built in the soc2doc checklist `.github/differentiators.md`; unbuilt items appear only on the soc2doc.ai Coming soon page (ITS-2116, decided 2026-12-04: option B). Assume any stack (owner rule, 2026-12-05): readers may run locally hosted or open-source anything. Claim self-hosted or open-source support only where the soc2doc checklist column `Self-hosted stack` says Yes; when naming example tools, name at least one self-hosted or open-source option beside any commercial one. PR bodies are public: no client or tenant names, roadmap or internal reasons.

Merges to `main` publish through Mintlify. Do not bypass `main` for routine edits.

## Required Checks

The `main` ruleset ("main: PR + checks") requires a pull request and these checks:

- `pr-governance`: ticket line, and follow-up links on Codex-authored or `codex/` PRs.
- `cross-review`: the other agent's `REVIEW: PASS <head-sha>` for the current head.
- `Validate Mintlify docs`: `bash scripts/honesty-grep.sh`, `npx -y mint@latest validate`, `npx -y mint@latest broken-links`, `npx -y mint@latest export --output /tmp/soc2doc-docs-export.zip`.
- `Hacktron Security Check`: once the Hacktron App is enabled on this repo.

The end-to-end suite does not cover this repo (scope ruling). Follow-up PRs record `End-to-end suite: n/a (scope ruling)`.

Mintlify's GitHub App provides the preview deployment and deployment status. Treat a failed preview or export as blocking until resolved.

## Urgent Corrections

An urgent correction is one of:

- A false security, confidentiality, audit, API, legal, or pricing statement.
- A broken primary conversion path, such as the free review CTA.
- Public exposure of a customer name, customer report detail, secret, or non-public implementation detail.
- A docs error that could mislead a buyer, auditor, or customer into taking the wrong action.

For urgent corrections, open or link a Linear issue, make the smallest safe edit, run the gates, merge after owner approval, then add a short `CHANGELOG.md` note. If the current live docs are materially wrong, roll forward with the correction rather than waiting for a broader rewrite.

## Feedback Router

Every actionable docs signal gets a Linear issue in team ITS with label `docs-feedback`, assigned at creation (default: Vikas). The `SOC2DOC Platform Build` project is superseded; do not file there.

Use this routing:

- **Docs correction:** typo, broken link, outdated page, unclear step. Create `docs-feedback`.
- **Buyer confusion:** a prospect misunderstands what soc2doc does, what the free review includes, or how it differs from platforms. Create `docs-feedback` and link the page/quote.
- **Product question:** feedback exposes missing product behavior, pricing uncertainty, integration need, or support workflow. Create `docs-feedback` plus `Feature` or `Improvement` when appropriate.
- **Security/confidentiality concern:** create `docs-feedback`, mark priority High or Urgent depending on exposure, and notify Vikas.
- **API/developer request:** create `docs-feedback`; keep the docs honest that no public API is live until a real API ships.

Each issue should include the page URL, exact quoted feedback when available, expected correction or decision, and whether the change is public urgent or normal priority.

## Release Notes

`CHANGELOG.md` here is the docs-process log for this repo. It is not the product changelog at https://soc2doc.ai/changelog, which lives in the soc2doc repo (`src/lib/changelog.ts`) and is written by Codex in a soc2doc follow-up PR.

Update `CHANGELOG.md` for material content, navigation, process, or policy changes. Use short dated entries. Do not write diary entries; record what changed and why a reviewer would care.

## Follow-ups from product changes (ITS-2115)

1. A soc2doc app PR flags `Docs: yes` in its `## Impact flags`. After it merges, the soc2doc `docs-followup` workflow opens a follow-up ticket in ITS as the Codex Linear app.
2. Codex opens the docs PR here on branch `codex/<follow-up ITS-n>-<slug>` with the `## Follow-up links` block. Claude reviews it.
3. Vikas merges. This repo's `docs-followup` workflow comments on the original ticket:
   `Communicated: changelog n/a · docs <URLs> · website n/a · PR <link>`
   and closes the follow-up ticket with a closing comment.
4. If the workflow fails (Linear unreachable, token expired), the run is red. Fix the cause and re-run it. Do not record the result anywhere else.

## Rollback

Prefer a forward fix. If a published docs change must be reverted, revert the merge commit in GitHub, confirm the Mintlify deployment returns to a known-good state, and add a `CHANGELOG.md` entry explaining the rollback.

## Post-Publish Smoke

After a material merge, confirm these URLs return `200`:

- `https://docs.soc2doc.ai`
- `https://docs.soc2doc.ai/llms.txt`
- `https://docs.soc2doc.ai/sitemap.xml`
- `https://docs.soc2doc.ai/product/commitment-review`
- `https://docs.soc2doc.ai/product/confidentiality`
- `https://docs.soc2doc.ai/why/vs-vanta-drata-sprinto`
- `https://docs.soc2doc.ai/api/introduction`
