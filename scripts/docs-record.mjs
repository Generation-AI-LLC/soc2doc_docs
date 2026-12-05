// scripts/docs-record.mjs: glue between this repo's events and soc2doc's vendored runRecord.
//   node scripts/docs-record.mjs record --pr <n> [--live]   one merged follow-up PR
//   node scripts/docs-record.mjs reconcile                  every merged PR labelled followup-pending (live)
// Env: GITHUB_TOKEN (this repo: read PRs, write the pending label), GATE_TOKEN (soc2doc-gate
// installation token: read soc2doc), LINEAR_CODEX_CLIENT_ID / LINEAR_CODEX_CLIENT_SECRET.
// Never prints a token. Exit 1 on any failure.
import { runRecord, PENDING_LABEL, prFromApi, makeGitHub, setPending } from "./vendor/soc2doc/docs-followup.mjs";
import { parseFollowUpLinks, parseTicketLine, stripComments, isFollowUpPr, ORIGINAL_PR_REPO } from "./vendor/soc2doc/lib/pr-governance.mjs";

const env = process.env;
const here = makeGitHub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY });
const soc2doc = makeGitHub({ token: env.GATE_TOKEN, repo: ORIGINAL_PR_REPO });

export async function validatedOriginal(pr) {
  const links = parseFollowUpLinks(pr.body);
  if (!links?.originalPr || !links.originalTicket) throw new Error("incomplete `## Follow-up links`");
  const o = await soc2doc("GET", `/pulls/${links.originalPr}`, null, { allow404: true });
  const url = `https://github.com/${ORIGINAL_PR_REPO}/pull/${links.originalPr}`;
  const errs = [];
  if (!o) throw new Error(`${url} not found (or soc2doc-gate cannot read soc2doc)`);
  if (!o.merged_at) errs.push("not merged");
  if (o.base?.ref !== "main") errs.push(`base is ${o.base?.ref}, not main`);
  if (o.html_url !== url) errs.push(`URL is ${o.html_url}, expected ${url}`);
  if (isFollowUpPr({ author: o.user?.login, headRef: o.head?.ref })) errs.push("it is itself a follow-up");
  if (!parseTicketLine(stripComments(o.body || "")).includes(links.originalTicket)) errs.push(`its Ticket line does not list ${links.originalTicket}`);
  if (errs.length) throw new Error(`original PR ${url} rejected: ${errs.join("; ")}`);
  return o;
}

async function recordOne(n, live) {
  const pr = prFromApi(await here("GET", `/pulls/${n}`));
  if (!pr?.merged) return console.log(`#${n}: not merged, skipped`);
  if (!parseFollowUpLinks(pr.body)) return console.log(`#${n}: no Follow-up links, not a follow-up`);
  try {
    await runRecord(pr, { live, env, originalPr: await validatedOriginal(pr) });
    if (live) await setPending(here, n, false);
  } catch (e) {
    if (live) await setPending(here, n, true).catch(() => {});
    throw new Error(`#${n}: ${e.message}`);
  }
}

const [mode] = process.argv.slice(2);
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
try {
  if (mode === "record") await recordOne(Number(arg("--pr")), process.argv.includes("--live"));
  else if (mode === "reconcile") {
    const issues = await here("GET", `/issues?state=closed&labels=${encodeURIComponent(PENDING_LABEL)}&per_page=100`);
    const failures = [];
    for (const i of issues.filter((x) => x.pull_request)) await recordOne(i.number, true).catch((e) => failures.push(e.message));
    for (const f of failures) console.error(`::error title=docs-followup reconcile::${f}`);
    if (failures.length) process.exit(1);
  } else { console.error("usage: docs-record.mjs record --pr <n> [--live] | reconcile"); process.exit(2); }
} catch (e) { console.error(`::error title=docs-followup::${e.message}`); process.exit(1); }
