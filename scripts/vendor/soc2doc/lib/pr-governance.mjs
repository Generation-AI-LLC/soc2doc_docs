// scripts/lib/pr-governance.mjs — does this PR carry a ticket, the three impact
// flags and (on a follow-up PR) its follow-up links? (ITS-2115, design D1, D2,
// D6; AGENTS.md "Cross-model review"; GAL-DEV-POL-01 §2 one path.)
//
// Pure: no network, no fs. The workflow (.github/workflows/pr-governance.yml)
// hands in the PR title, body, author, head branch, the checklist text from
// MAIN (.github/differentiators.md) and the changed file list; the harness
// (scripts/check-pr-governance.mjs) pins every rule with fixtures.
// scripts/lib/codex-verdict.mjs (cross-review) and scripts/docs-followup.mjs
// reuse the same parsers so the three never read a PR body differently.
//
// The rules:
//   1. TICKET — the title contains `ITS-<n>` AND the body has a line
//      `Ticket: ITS-<n>[, ITS-<n>…]` and nothing else on it. Exempt: PRs
//      authored by dependabot[bot]. Nothing else is exempt.
//   2. FLAGS — a `## Impact flags` section with four lines:
//        Changelog: yes|no — <reason>
//        Docs: yes|no — <reason>
//        Website: yes|no — <reason>
//        Differentiators touched: none | <ids from the checklist>
//      Each flag is exactly `yes` or `no` with a non-empty reason. Every id must
//      be in the checklist.
//   3. DIFFERENTIATOR RULE — if any id is listed, Docs and Website must be
//      `yes` unless that flag's reason starts with `override:` (Codex confirms
//      the override in its review; the cross-review gate compares FLAGS).
//   4. FOLLOW-UP — a PR authored by soc2doc-codex[bot] or on a `codex/` branch
//      is a follow-up: its three flags read `n/a — follow-up`, the differentiator
//      rule does not apply, and it carries `## Follow-up links` with all three
//      lines; its follow-up ticket is on the Ticket line. Any other PR must
//      delete the Follow-up links section.
// Text inside HTML comments is ignored, so the template's guidance never counts.

export const DEPENDABOT_LOGIN = "dependabot[bot]";
export const CODEX_LOGIN = "soc2doc-codex[bot]";
export const CLAUDE_LOGIN = "soc2doc-claude[bot]";
export const FOLLOW_UP_BRANCH_PREFIX = "codex/";
export const ORIGINAL_PR_REPO = "Generation-AI-LLC/soc2doc";
export const FLAG_NAMES = Object.freeze(["Changelog", "Docs", "Website"]);
export const IMPACT_HEADING = "Impact flags";
export const FOLLOW_UP_HEADING = "Follow-up links";

// One id grammar for the checklist and for PR bodies: J1a…J9, D1…D15, Q, N.
export const DIFFERENTIATOR_ID_RE = /^(?:J[1-9][a-c]?|D[1-9]\d?|Q|N)$/;

const TITLE_TICKET_RE = /\bITS-\d+\b/;
const TICKET_LINE_RE = /^Ticket:[ \t]*(ITS-\d+(?:[ \t]*,[ \t]*ITS-\d+)*)[ \t]*$/m;
export const SEPARATOR = "—"; // exactly the em dash the template carries (D2); nothing else
const LOOSE_SEPARATOR = "(?:–|--?)"; // only to give a precise error hint
const lower = (s) => String(s || "").toLowerCase();

export function stripComments(body) {
  return String(body || "").replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
}

// The text under `## <heading>` up to the next `#`/`##` heading, or null.
export function section(body, heading) {
  const lines = stripComments(body).split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

export function titleTicket(title) {
  const m = String(title || "").match(TITLE_TICKET_RE);
  return m ? m[0] : null;
}

// ["ITS-12", "ITS-40"] from the Ticket line, or [] when it is missing or malformed.
export function parseTicketLine(body) {
  const m = stripComments(body).match(TICKET_LINE_RE);
  return m ? m[1].split(",").map((s) => s.trim()) : [];
}

export function isFollowUpPr({ author, headRef } = {}) {
  return lower(author) === lower(CODEX_LOGIN) || String(headRef || "").startsWith(FOLLOW_UP_BRANCH_PREFIX);
}

function lineMatches(text, re) {
  return [...String(text || "").matchAll(new RegExp(re.source, "gm"))];
}

// → { present, flags: { changelog|docs|website: { value, reason } | null },
//     differentiators: { raw, ids } | null, errors: [] }
// Syntax only; evaluatePrGovernance applies the value rules.
export function parseImpactFlags(body) {
  const text = section(body, IMPACT_HEADING);
  const result = { present: text !== null, flags: { changelog: null, docs: null, website: null }, differentiators: null, errors: [], badSeparator: [] };
  if (text === null) return result;
  for (const name of FLAG_NAMES) {
    const re = new RegExp(`^${name}:[ \\t]*(\\S+)[ \\t]+${SEPARATOR}[ \\t]+(\\S.*?)[ \\t]*$`);
    const hits = lineMatches(text, re);
    if (hits.length > 1) result.errors.push(`Impact flags: the ${name} line appears ${hits.length} times`);
    if (hits.length && /<[^>]*>/.test(hits[0][2])) {
      result.errors.push(`Impact flags: the ${name} reason is still the template placeholder; write a one-line reason`);
    } else if (hits.length) result.flags[lower(name)] = { value: hits[0][1], reason: hits[0][2] };
    else if (lineMatches(text, new RegExp(`^${name}:[ \\t]*(\\S+)[ \\t]+${LOOSE_SEPARATOR}[ \\t]+(\\S.*?)[ \\t]*$`)).length) {
      result.badSeparator.push(name);
      result.errors.push(`Impact flags: the ${name} line must separate value and reason with an em dash \` — \` (copy it from .github/pull_request_template.md), not a hyphen or en dash`);
    }
  }
  const diff = lineMatches(text, /^Differentiators touched:[ \t]*(\S.*?)[ \t]*$/);
  if (diff.length > 1) result.errors.push(`Impact flags: the Differentiators touched line appears ${diff.length} times`);
  if (diff.length) {
    const raw = diff[0][1];
    const ids = raw === "none" ? [] : raw.split(",").map((s) => s.trim());
    result.differentiators = { raw, ids };
  }
  return result;
}

// { changelog: "yes"|"no", docs, website } when all three are yes/no, else null.
export function flagValues(body) {
  const { flags } = parseImpactFlags(body);
  const out = {};
  for (const k of ["changelog", "docs", "website"]) {
    const v = flags[k]?.value;
    if (v !== "yes" && v !== "no") return null;
    out[k] = v;
  }
  return out;
}

// → { followUpTicket, originalTicket, originalPr } (each null when missing) or null without the section.
export function parseFollowUpLinks(body) {
  const text = section(body, FOLLOW_UP_HEADING);
  if (text === null) return null;
  const one = (re) => {
    const m = String(text).match(re);
    return m ? m[1] : null;
  };
  const prRepo = ORIGINAL_PR_REPO.replace(/[.-]/g, "\\$&");
  return {
    followUpTicket: one(/^Follow-up ticket:[ \t]*(ITS-\d+)[ \t]*$/m),
    originalTicket: one(/^Original ticket:[ \t]*(ITS-\d+)[ \t]*$/m),
    originalPr: (() => {
      const n = one(new RegExp(`^Original PR:[ \\t]*${prRepo}#(\\d+)[ \\t]*$`, "m"));
      return n ? Number(n) : null;
    })(),
  };
}

// The checklist table in .github/differentiators.md →
// [{ id, name, status, hints: [glob…] }]. Rows whose first cell is not an id are ignored.
export function parseDifferentiatorChecklist(markdown) {
  const rows = [];
  for (const line of String(markdown || "").split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4 || !DIFFERENTIATOR_ID_RE.test(cells[0])) continue;
    const hints = [...cells[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    rows.push({ id: cells[0], name: cells[1], status: cells[2], hints });
  }
  return rows;
}

// Minimal glob: `**` any depth (a following `/` is optional), `*` within one segment, `?` one char.
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// Ids whose hints match any changed file. Advisory only: the workflow posts a
// notice, never a failure.
export function matchDifferentiatorHints(files, checklist) {
  const hit = new Set();
  for (const row of checklist || []) {
    const res = row.hints.map(globToRegExp);
    if ((files || []).some((f) => res.some((r) => r.test(f)))) hit.add(row.id);
  }
  return [...hit];
}

// The gate. input: { title, body, author, headRef, checklistIds: [id…] }
// → { ok, exempt, errors: [], tickets, isFollowUp, flags, followUp }
export function evaluatePrGovernance({ title, body, author, headRef, checklistIds } = {}) {
  if (lower(author) === DEPENDABOT_LOGIN) {
    return { ok: true, exempt: true, errors: [], tickets: [], isFollowUp: false, flags: null, followUp: null };
  }
  const errors = [];
  const known = new Set(checklistIds || []);
  if (!known.size) errors.push("the differentiator checklist (.github/differentiators.md on main) has no ids");

  // 1. ticket
  if (!titleTicket(title)) errors.push("the PR title has no ITS-<n> issue id");
  const tickets = parseTicketLine(body);
  if (!tickets.length) errors.push("the PR body has no `Ticket: ITS-<n>` line (one or more ids, comma-separated, nothing else on the line)");
  else {
    // The title's first id is the PR's ticket; later ids (a follow-up naming its original) are prose.
    const lead = titleTicket(title);
    if (lead && !tickets.includes(lead)) errors.push(`the PR title's ticket ${lead} is not on the Ticket line`);
  }

  // 2. flags
  const followUp = isFollowUpPr({ author, headRef });
  const parsed = parseImpactFlags(body);
  errors.push(...parsed.errors);
  if (!parsed.present) {
    errors.push("the PR body has no `## Impact flags` section");
  } else {
    for (const name of FLAG_NAMES) {
      const f = parsed.flags[lower(name)];
      if (!f) {
        if (parsed.badSeparator.includes(name)) continue; // already reported with the precise hint
        errors.push(`Impact flags: the ${name} line is missing or malformed (expected \`${name}: ${followUp ? "n/a — follow-up" : "yes|no — <reason>"}\`)`);
        continue;
      }
      if (followUp) {
        if (f.value !== "n/a" || lower(f.reason) !== "follow-up") errors.push(`Impact flags: a follow-up PR writes \`${name}: n/a — follow-up\` (found \`${f.value} — ${f.reason}\`)`);
      } else if (f.value !== "yes" && f.value !== "no") {
        errors.push(`Impact flags: ${name} must be exactly yes or no (found \`${f.value}\`)`);
      }
    }
    if (!parsed.differentiators) {
      errors.push("Impact flags: the `Differentiators touched: none | <ids>` line is missing");
    } else {
      const bad = parsed.differentiators.ids.filter((id) => !known.has(id));
      if (bad.length) errors.push(`Impact flags: not in .github/differentiators.md: ${bad.join(", ")} (write none, or ids such as J2, D7)`);
      // 3. differentiator rule (not on follow-ups)
      if (!followUp && parsed.differentiators.ids.length) {
        for (const name of ["Docs", "Website"]) {
          const f = parsed.flags[lower(name)];
          if (f && f.value !== "yes" && !/^override:/.test(f.reason)) {
            errors.push(`Impact flags: differentiators ${parsed.differentiators.ids.join(", ")} are touched, so ${name} must be yes, or its reason must start with \`override:\``);
          }
        }
      }
    }
  }

  // 4. follow-up links
  const links = parseFollowUpLinks(body);
  if (followUp) {
    if (!links) errors.push("a follow-up PR needs the `## Follow-up links` section");
    else {
      if (!links.followUpTicket) errors.push("Follow-up links: `Follow-up ticket: ITS-<n>` is missing or malformed");
      if (!links.originalTicket) errors.push("Follow-up links: `Original ticket: ITS-<n>` is missing or malformed");
      if (!links.originalPr) errors.push(`Follow-up links: \`Original PR: ${ORIGINAL_PR_REPO}#<n>\` is missing or malformed`);
      if (links.followUpTicket && tickets.length && !tickets.includes(links.followUpTicket)) {
        errors.push(`the Ticket line must name the follow-up ticket ${links.followUpTicket}`);
      }
    }
  } else if (links) {
    errors.push("`## Follow-up links` is only for follow-up PRs (author soc2doc-codex[bot] or a codex/ branch); delete the section");
  }

  return { ok: errors.length === 0, exempt: false, errors, tickets, isFollowUp: followUp, flags: parsed, followUp: links };
}
