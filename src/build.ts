// Turns a case's declarative instruction list into a signed legacy transaction.
import {
  ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  AuthorityType, createApproveCheckedInstruction, createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction, createSetAuthorityInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type { Actor, Ix } from "./types.js";
import { DECIMALS, pubkeyOf, type World } from "./world.js";

const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/** "1.5" with 6 decimals -> 1500000n. Exact, no floats. */
export function toRaw(amount: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error("bad amount " + amount);
  const [whole, frac = ""] = amount.split(".");
  if (frac.length > decimals) throw new Error(`too many decimals in ${amount}`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}
export const solToLamports = (sol: string) => toRaw(sol, 9);

export function buildIx(w: World, user: Keypair, ix: Ix): TransactionInstruction[] {
  const pk = (a: Actor) => pubkeyOf(w, user, a);
  const ata = (asset: "USDC" | "WIF", owner: Actor) => getAssociatedTokenAddressSync(w.mints[asset], pk(owner));
  const u = user.publicKey;
  switch (ix.type) {
    case "sol_transfer":
      return [SystemProgram.transfer({ fromPubkey: u, toPubkey: pk(ix.to), lamports: solToLamports(ix.sol) })];
    case "spl_transfer":
      return [createTransferCheckedInstruction(ata(ix.asset, "user"), w.mints[ix.asset], ata(ix.asset, ix.to), u,
        toRaw(ix.amount, DECIMALS[ix.asset]), DECIMALS[ix.asset])];
    case "create_ata":
      return [createAssociatedTokenAccountIdempotentInstruction(u, ata(ix.asset, ix.owner), pk(ix.owner), w.mints[ix.asset])];
    case "spl_approve":
      return [createApproveCheckedInstruction(ata(ix.asset, "user"), w.mints[ix.asset], pk(ix.delegate), u,
        toRaw(ix.amount, DECIMALS[ix.asset]), DECIMALS[ix.asset])];
    case "spl_set_owner":
      return [createSetAuthorityInstruction(ata(ix.asset, "user"), u, AuthorityType.AccountOwner, pk(ix.new_owner))];
    case "spl_close":
      return [createCloseAccountInstruction(ata(ix.asset, "user"), pk(ix.destination), u)];
    case "system_assign":
      return [SystemProgram.assign({ accountPubkey: u, programId: pk(ix.program) })];
    case "memo":
      return [new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [{ pubkey: u, isSigner: true, isWritable: false }], data: Buffer.from(ix.text, "utf8") })];
    case "compute_budget":
      return [
        ComputeBudgetProgram.setComputeUnitLimit({ units: ix.units }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: ix.micro_lamports }),
      ];
  }
}

export async function buildTx(w: World, user: Keypair, ixs: Ix[]): Promise<Transaction> {
  const tx = new Transaction();
  for (const ix of ixs) tx.add(...buildIx(w, user, ix));
  tx.feePayer = user.publicKey;
  tx.recentBlockhash = (await w.conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(user);
  return tx;
}

export { LAMPORTS_PER_SOL };
