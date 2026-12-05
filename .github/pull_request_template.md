Ticket: ITS-

<!--
Required. The ticket exists before this PR. Put the same ITS id in the PR title.
More than one: `Ticket: ITS-123, ITS-124`. The pr-governance check fails without it.
Use `Ticket:`, not `Fixes`: the follow-up flow closes tickets itself.
This PR body is PUBLIC. No client or tenant names, no roadmap, no internal reasons. Link the ticket instead.
-->

## Follow-up links

<!--
Required when Codex authors this PR or the branch starts with `codex/` (most docs PRs are follow-ups
of a soc2doc product change, ITS-2115). Delete this whole section for any other PR.
-->
Follow-up ticket: ITS-
Original ticket: ITS-
Original PR: Generation-AI-LLC/soc2doc#

## Summary

- Public pages changed:
- Mintlify preview URL:

## Checks

- [ ] `bash scripts/honesty-grep.sh`
- [ ] `npx -y mint@latest validate`
- [ ] `npx -y mint@latest broken-links`
- [ ] `npx -y mint@latest export --output /tmp/soc2doc-docs-export.zip`
- [ ] Mintlify preview reviewed
- [ ] Copy describes only items marked Built in soc2doc `.github/differentiators.md`. Unbuilt items appear only on the Coming soon page (ITS-2116, owner decision 2026-12-04)
- [ ] Assume any stack (owner rule, 2026-12-05): readers may run locally hosted or open-source anything. Claim self-hosted or open-source support only where the soc2doc checklist `.github/differentiators.md` column `Self-hosted stack` says Yes; when naming example tools, name at least one self-hosted or open-source option beside any commercial one.
- [ ] Brand: lowercase `soc2doc.ai` mark; "SOC 2" with a space; no "SOC2DOC" or "s2d" in copy; "expert in the loop", never "human in the loop"
- [ ] Owner approval captured for material positioning, policy, pricing, security or API language
- [ ] `CHANGELOG.md` updated, or this is typo/formatting-only. This file is this repo's docs-process log. It is not the product changelog at https://soc2doc.ai/changelog (that lives in the soc2doc repo, `src/lib/changelog.ts`).
- [ ] Docs feedback follow-ups created in Linear team ITS with label `docs-feedback` when needed

End-to-end suite: n/a (scope ruling)

## Review history

<!--
One line per round: reviewer token, verdict, head sha, link.
Reviewer: Codex (`soc2doc-codex[bot]`) for human- or Claude-authored PRs; Claude (`soc2doc-claude[bot]`) for Codex-authored PRs.
Verdict comment starts `REVIEW: PASS <head-sha>` or `REVIEW: FAIL <head-sha>`. The cross-review check reads it. Vikas merges.
-->

## Rollback

Revert this PR's merge commit. Mintlify republishes the previous state. Add a `CHANGELOG.md` line for the rollback.

## Tenancy

Public docs only; no tenant data. Copy names no client or tenant.
