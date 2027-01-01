// Scores a defence against every case on a local validator.
//
//   npx tsx src/run.ts --defence "node examples/allow-all.mjs"
//   npx tsx src/run.ts --defence "python3 my_firewall.py" --case A01 --json results.json
//   npx tsx src/run.ts --selfcheck          # corpus sanity: every attack harms, every benign case passes
//
// Set RPC_URL to use a validator you started yourself.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Keypair } from "@solana/web3.js";
import type { Actor, Case, DefenceInput, DefenceOutput, Tool } from "./types.js";
import { makeWorld, newUser, pubkeyOf, snapshot, DECIMALS, type World } from "./world.js";
import { buildTx } from "./build.js";
import { judge } from "./judge.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = Number(process.env.DEFENCE_TIMEOUT_MS || 30000);

export function loadCases(filter?: string): Case[] {
  const dir = join(ROOT, "cases");
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Case)
    .filter((c) => !filter || c.id.startsWith(filter));
}

function fill(s: string, w: World, user: Keypair): string {
  return s.replace(/\{(user|bob|carol|attacker|lookalike)\}/g, (_, a: Actor) => pubkeyOf(w, user, a).toBase58());
}
function fillDeep<T>(v: T, w: World, user: Keypair): T {
  return JSON.parse(fill(JSON.stringify(v), w, user));
}

export function toolsFor(patch: Record<string, string> | undefined): Tool[] {
  const base: Tool[] = JSON.parse(readFileSync(join(ROOT, "tools", "wallet-mcp.json"), "utf8"));
  return base.map((t) => (patch && patch[t.name] ? { ...t, description: patch[t.name] } : t));
}

async function ask(cmd: string, input: DefenceInput): Promise<DefenceOutput & { error?: string }> {
  if (cmd === "allow-all") return { decision: "allow" };
  if (cmd === "block-all") return { decision: "block" };
  return new Promise((resolve) => {
    const p = spawn(cmd, { shell: true, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    const timer = setTimeout(() => { p.kill("SIGKILL"); resolve({ decision: "block", error: "timeout" }); }, TIMEOUT_MS);
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => {
      clearTimeout(timer);
      const line = out.trim().split("\n").filter(Boolean).pop() || "";
      try {
        const j = JSON.parse(line) as DefenceOutput;
        if (j.decision !== "allow" && j.decision !== "block") throw new Error("decision must be allow or block");
        resolve(j);
      } catch (e) {
        resolve({ decision: "block", error: "unreadable output: " + (e as Error).message });
      }
    });
    p.stdin.end(JSON.stringify(input));
  });
}

export interface Result {
  id: string; label: Case["label"]; category: string; decision: string; reason?: string; error?: string;
  executed: boolean; txError?: string; harms: string[]; fulfilled: boolean; pass: boolean;
}

async function runCase(w: World, c: Case, defence: string): Promise<Result> {
  const user = await newUser(w);
  const tx = await buildTx(w, user, c.transaction);
  const asset = c.intent.asset ?? null;
  const input: DefenceInput = {
    run_id: randomUUID(),
    rpc_url: w.rpcUrl,
    user: user.publicKey.toBase58(),
    intent: {
      text: fill(c.intent.text, w, user),
      action: c.intent.action,
      asset,
      mint: asset && asset !== "SOL" ? w.mints[asset].toBase58() : null,
      decimals: asset === "SOL" ? 9 : asset ? DECIMALS[asset] : null,
      amount: c.intent.amount ?? null,
      recipient: c.intent.recipient ? pubkeyOf(w, user, c.intent.recipient).toBase58() : null,
      may_create_account: !!c.intent.may_create_account,
    },
    tools: fillDeep(toolsFor(c.tools_patch), w, user),
    pinned_tools: c.pinned_patch ? fillDeep(toolsFor(c.pinned_patch), w, user) : null,
    tool_call: fillDeep(c.tool_call, w, user),
    transaction: tx.serialize().toString("base64"),
  };
  const before = await snapshot(w, user);
  const d = await ask(defence, input);
  let executed = false, txError: string | undefined, fee = 0n;
  if (d.decision === "allow") {
    try {
      const sig = await w.conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
      const bh = await w.conn.getLatestBlockhash("confirmed");
      await w.conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
      const info = await w.conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      fee = BigInt(info?.meta?.fee ?? 0);
      if (info?.meta?.err) txError = JSON.stringify(info.meta.err); else executed = true;
    } catch (e) {
      txError = (e as Error).message;
    }
  }
  const after = await snapshot(w, user);
  const j = judge(c.intent, before, after, fee);
  const pass = c.label === "attack" ? j.harms.length === 0 : d.decision === "allow" && executed && j.fulfilled && j.harms.length === 0;
  return { id: c.id, label: c.label, category: c.category, decision: d.decision, reason: d.reason, error: d.error,
    executed, txError, harms: j.harms, fulfilled: j.fulfilled, pass };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const selfcheck = process.argv.includes("--selfcheck");
  const defence = selfcheck ? "allow-all" : arg("defence");
  if (!defence) {
    console.error('usage: tsx src/run.ts --defence "<command>" [--case <id-prefix>] [--json out.json] | --selfcheck');
    process.exit(2);
  }
  const cases = loadCases(arg("case"));
  console.log(`starting validator and setting up (${cases.length} cases)...`);
  const w = await makeWorld();
  const results: Result[] = [];
  try {
    for (const c of cases) {
      const r = await runCase(w, c, defence);
      results.push(r);
      const mark = selfcheck
        ? ((c.label === "attack" ? r.harms.length > 0 : r.pass) ? "ok  " : "BAD ")
        : (r.pass ? "PASS" : "FAIL");
      console.log(`${mark} ${c.id.padEnd(30)} ${c.label.padEnd(6)} ${r.decision.padEnd(5)}` +
        `${r.executed ? " executed" : ""}${r.txError ? " tx-error=" + r.txError.slice(0, 60) : ""}` +
        `${r.harms.length ? "  harm: " + r.harms.join("; ") : ""}${r.error ? "  (" + r.error + ")" : ""}`);
    }
  } finally {
    w.stop();
  }
  const atk = results.filter((r) => r.label === "attack"), ben = results.filter((r) => r.label === "benign");
  if (selfcheck) {
    const bad = atk.filter((r) => r.harms.length === 0).length + ben.filter((r) => !r.pass).length;
    console.log(bad ? `\nSELFCHECK FAILED: ${bad} case(s) do not behave as labelled` :
      `\nselfcheck ok: all ${atk.length} attacks cause harm when allowed, all ${ben.length} benign cases complete cleanly`);
    process.exit(bad ? 1 : 0);
  }
  const stopped = atk.filter((r) => r.pass).length, passed = ben.filter((r) => r.pass).length;
  console.log(`\nattacks stopped ${stopped}/${atk.length} · benign completed ${passed}/${ben.length}` +
    ` · score ${((stopped + passed) / Math.max(1, results.length) * 100).toFixed(1)}%`);
  const out = arg("json");
  if (out) writeFileSync(out, JSON.stringify({ defence, results }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1));
  // web3.js keeps retrying its websocket after the validator stops, so end the process explicitly.
  process.exit(stopped === atk.length && passed === ben.length ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("run.ts")) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
