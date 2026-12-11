// scripts/vendor/check-drift.mjs: compare (default) or rewrite (--write) the vendored
// soc2doc modules against Generation-AI-LLC/soc2doc main. Token: GH_TOKEN (gate-app
// installation token in CI). Exit 1 on drift or on any fetch error; never print the token.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const SRC = "Generation-AI-LLC/soc2doc";
const FILES = ["scripts/lib/pr-governance.mjs", "scripts/lib/codex-verdict.mjs", "scripts/docs-followup.mjs"];
const local = (f) => f.replace(/^scripts\//, "scripts/vendor/soc2doc/");
const token = process.env.GH_TOKEN;
if (!token) { console.error("::error::GH_TOKEN is not set; cannot compare with soc2doc main"); process.exit(1); }
const api = async (path) => {
  const r = await fetch(`https://api.github.com/repos/${SRC}/${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json", "X-GitHub-Api-Version": "2022-11-28" } });
  if (!r.ok) throw new Error(`GitHub ${path}: HTTP ${r.status}`);
  return r;
};
const write = process.argv.includes("--write");
try {
  const sha = (await (await fetch(`https://api.github.com/repos/${SRC}/commits/main`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } })).json()).sha;
  if (!/^[0-9a-f]{40}$/.test(sha || "")) throw new Error("could not resolve soc2doc main");
  const drift = [], lines = [`# Vendored from ${SRC} at ${sha} on ${new Date().toISOString().slice(0, 10)}. Do not edit here: change soc2doc, then re-vendor.`];
  for (const f of FILES) {
    const upstream = Buffer.from(await (await api(`contents/${f}?ref=${sha}`)).arrayBuffer());
    if (write) writeFileSync(local(f), upstream);
    else if (!upstream.equals(readFileSync(local(f)))) drift.push(local(f));
    lines.push(`${createHash("sha256").update(upstream).digest("hex")}  ${local(f)}`);
  }
  if (write) { writeFileSync("scripts/vendor/soc2doc/VENDORED.txt", lines.join("\n") + "\n"); console.log(`re-vendored from ${SRC}@${sha.slice(0, 7)}`); }
  else if (drift.length) { console.error(`::error title=vendored soc2doc code drifted::${drift.join(", ")} differ from ${SRC}@${sha.slice(0, 7)}; re-vendor in a PR`); process.exit(1); }
  else console.log(`OK: vendored files match ${SRC}@${sha.slice(0, 7)}`);
} catch (e) { console.error(`::error::drift check failed: ${e.message}`); process.exit(1); }
