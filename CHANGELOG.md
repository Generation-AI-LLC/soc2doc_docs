# Changelog

## 2026-12-05

- Change control for docs (ITS-2115): every PR names its Linear ticket (`pr-governance`), carries the other agent's review verdict (`cross-review`), and docs follow-ups of a soc2doc product change are recorded on the original ticket (`docs-followup`). Gate code is vendored from soc2doc under `scripts/vendor/soc2doc/` and checked for drift daily. Copy rules: Built items only (unbuilt items go to the Coming soon page) and "assume any stack". Evidence library: the Link card no longer names specific vendors and says the library stores the link without syncing the source.

## 2026-07-12

- Added `product/third-parties.mdx` (Product > Ongoing management): how the console reads a report's providers, cloud hosts, and subservice organizations into a reviewable map — suggestions only, never auto-confirmed. Cross-linked from `product/after-the-review.mdx`'s One Plan card. Ref: ITS-184.

## 2026-07-09

- Added the post-launch docs operating process: CI checks, PR review expectations, feedback routing, urgent correction rules, rollback guidance, and public smoke checks.
- Revised the initial public docs voice to be calmer, more precise, and more practitioner-led while preserving the NDA-first and no-fabricated-API posture.
