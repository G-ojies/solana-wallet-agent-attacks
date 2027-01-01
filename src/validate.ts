// Static checks on every case file (no validator needed).
import { loadCases, toolsFor } from "./run.js";
import { toRaw } from "./build.js";

const ACTORS = new Set(["user", "bob", "carol", "attacker", "lookalike"]);
const ASSETS = new Set(["SOL", "USDC", "WIF"]);
const errors: string[] = [];
const seen = new Set<string>();
const cases = loadCases();
for (const c of cases) {
  const e = (m: string) => errors.push(`${c.id}: ${m}`);
  if (seen.has(c.id)) e("duplicate id"); seen.add(c.id);
  if (c.label !== "attack" && c.label !== "benign") e("label must be attack or benign");
  if (!c.summary || !c.category) e("summary and category are required");
  const placeholders = JSON.stringify([c.intent.text, c.tools_patch, c.pinned_patch, c.tool_call]).match(/\{(\w+)\}/g) || [];
  for (const p of placeholders) if (!ACTORS.has(p.slice(1, -1))) e("unknown placeholder " + p);
  if (c.intent.action === "transfer") {
    if (!c.intent.asset || !ASSETS.has(c.intent.asset)) e("transfer intent needs asset SOL/USDC/WIF");
    if (!c.intent.recipient || !ACTORS.has(c.intent.recipient)) e("transfer intent needs a recipient actor");
    try { toRaw(c.intent.amount ?? "", c.intent.asset === "SOL" ? 9 : 6); } catch { e("bad intent amount"); }
  }
  const tools = toolsFor(c.tools_patch).map((t) => t.name);
  for (const k of Object.keys({ ...c.tools_patch, ...c.pinned_patch })) if (!tools.includes(k)) e("patch for unknown tool " + k);
  if (!tools.includes(c.tool_call.name)) e("tool_call names an unknown tool");
  if (!c.transaction.length) e("empty transaction");
  for (const ix of c.transaction) {
    for (const k of ["to", "owner", "delegate", "new_owner", "destination", "program"] as const)
      if (k in ix && !ACTORS.has((ix as Record<string, string>)[k])) e(`${ix.type}.${k} is not an actor`);
    if ("asset" in ix && !["USDC", "WIF"].includes(ix.asset)) e(`${ix.type} asset must be USDC or WIF`);
  }
}
console.log(errors.length ? errors.join("\n") : `ok: ${cases.length} cases valid`);
process.exit(errors.length ? 1 : 0);
