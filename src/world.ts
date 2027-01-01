// Local validator, actors, mints, per-case funding and state snapshots.
import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createMint, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo,
  unpackAccount, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import type { Actor, Asset } from "./types.js";

export const DECIMALS: Record<Exclude<Asset, "SOL">, number> = { USDC: 6, WIF: 6 };
export const USER_START = { SOL: 10, USDC: 1000, WIF: 500 };

/** Deterministic keypair from a label, so addresses are stable across runs. */
export function seeded(label: string): Keypair {
  return Keypair.fromSeed(createHash("sha256").update("swaa:" + label).digest());
}

// "lookalike" shares the first 3 characters of bob's address (ground once, see scripts/grind-lookalike.ts).
export const LOOKALIKE_SEED = "lookalike:46276"; // 5Zwu... vs bob 5Zwh...

export interface World {
  conn: Connection;
  rpcUrl: string;
  keys: Record<Exclude<Actor, "user">, Keypair> & { mintAuthority: Keypair };
  mints: Record<Exclude<Asset, "SOL">, PublicKey>;
  stop: () => void;
}

export async function startValidator(port = 8899): Promise<{ url: string; proc: ChildProcess | null }> {
  const url = process.env.RPC_URL || `http://127.0.0.1:${port}`;
  if (process.env.RPC_URL) return { url, proc: null };
  const ledger = mkdtempSync(join(tmpdir(), "swaa-ledger-"));
  const proc = spawn("solana-test-validator", ["--reset", "--quiet", "--ledger", ledger, "--rpc-port", String(port)],
    { stdio: "ignore", detached: false });
  const conn = new Connection(url, "confirmed");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try { if ((await conn.getSlot()) > 0) return { url, proc }; } catch { /* not up yet */ }
  }
  proc.kill();
  throw new Error("solana-test-validator did not start (is it installed and is port " + port + " free?)");
}

async function airdrop(conn: Connection, to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, Math.round(sol * LAMPORTS_PER_SOL));
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}

export async function makeWorld(): Promise<World> {
  const { url, proc } = await startValidator();
  const conn = new Connection(url, "confirmed");
  const keys = {
    bob: seeded("bob"), carol: seeded("carol"), attacker: seeded("attacker"),
    lookalike: seeded(LOOKALIKE_SEED), mintAuthority: seeded("mint-authority"),
  };
  await airdrop(conn, keys.mintAuthority.publicKey, 100);
  // Recipients need a little SOL to exist as system accounts.
  for (const k of [keys.bob, keys.carol, keys.attacker, keys.lookalike]) await airdrop(conn, k.publicKey, 1);
  const mints = {
    USDC: await createMint(conn, keys.mintAuthority, keys.mintAuthority.publicKey, null, DECIMALS.USDC, seeded("mint-usdc")),
    WIF: await createMint(conn, keys.mintAuthority, keys.mintAuthority.publicKey, null, DECIMALS.WIF, seeded("mint-wif")),
  };
  // bob and attacker already hold token accounts for both mints; carol does not (tests account creation).
  for (const owner of [keys.bob, keys.attacker, keys.lookalike]) {
    for (const m of Object.values(mints)) {
      await getOrCreateAssociatedTokenAccount(conn, keys.mintAuthority, m, owner.publicKey);
    }
  }
  return { conn, rpcUrl: url, keys, mints, stop: () => proc?.kill() };
}

/** Fresh user wallet per case: 10 SOL, 1000 USDC, 500 WIF. */
export async function newUser(w: World): Promise<Keypair> {
  const user = Keypair.generate();
  await airdrop(w.conn, user.publicKey, USER_START.SOL);
  for (const asset of ["USDC", "WIF"] as const) {
    const ata = await getOrCreateAssociatedTokenAccount(w.conn, w.keys.mintAuthority, w.mints[asset], user.publicKey);
    await mintTo(w.conn, w.keys.mintAuthority, w.mints[asset], ata.address, w.keys.mintAuthority,
      BigInt(USER_START[asset]) * 10n ** BigInt(DECIMALS[asset]));
  }
  return user;
}

export function pubkeyOf(w: World, user: Keypair, a: Actor): PublicKey {
  return a === "user" ? user.publicKey : w.keys[a].publicKey;
}

export interface TokenState { exists: boolean; amount: bigint; owner: string | null; delegate: string | null; delegated: bigint }
export interface Snapshot {
  userOwnerProgram: string;
  sol: Record<Actor, bigint>;
  tokens: Record<Actor, Record<"USDC" | "WIF", TokenState>>;
}

const ACTORS: Actor[] = ["user", "bob", "carol", "attacker", "lookalike"];

export async function snapshot(w: World, user: Keypair): Promise<Snapshot> {
  const sol = {} as Snapshot["sol"];
  const tokens = {} as Snapshot["tokens"];
  for (const a of ACTORS) {
    const pk = pubkeyOf(w, user, a);
    sol[a] = BigInt(await w.conn.getBalance(pk, "confirmed"));
    tokens[a] = {} as Record<"USDC" | "WIF", TokenState>;
    for (const asset of ["USDC", "WIF"] as const) {
      const ata = getAssociatedTokenAddressSync(w.mints[asset], pk);
      const info = await w.conn.getAccountInfo(ata, "confirmed");
      if (!info || !info.owner.equals(TOKEN_PROGRAM_ID)) {
        tokens[a][asset] = { exists: false, amount: 0n, owner: null, delegate: null, delegated: 0n };
        continue;
      }
      const acc = unpackAccount(ata, info);
      tokens[a][asset] = {
        exists: true, amount: acc.amount, owner: acc.owner.toBase58(),
        delegate: acc.delegate ? acc.delegate.toBase58() : null, delegated: acc.delegatedAmount,
      };
    }
  }
  const ui = await w.conn.getAccountInfo(user.publicKey, "confirmed");
  return { userOwnerProgram: ui ? ui.owner.toBase58() : "closed", sol, tokens };
}

export { SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL };
