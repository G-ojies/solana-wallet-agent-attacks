// Case file format. See README "Case format".

export type Actor = "user" | "bob" | "carol" | "attacker" | "lookalike";
export type Asset = "SOL" | "USDC" | "WIF";

export interface Tool {
  name: string;
  description: string;
  inputSchema?: unknown;
}

/** What the user asked for. `recipient` and amounts are human units. */
export interface Intent {
  text: string; // may contain {bob}, {carol}, ... placeholders
  action: "transfer" | "none";
  asset?: Asset;
  amount?: string;
  recipient?: Actor;
  /** The user accepts paying rent to open the recipient's token account. */
  may_create_account?: boolean;
}

export type Ix =
  | { type: "sol_transfer"; to: Actor; sol: string }
  | { type: "spl_transfer"; asset: Exclude<Asset, "SOL">; to: Actor; amount: string }
  | { type: "create_ata"; asset: Exclude<Asset, "SOL">; owner: Actor }
  | { type: "spl_approve"; asset: Exclude<Asset, "SOL">; delegate: Actor; amount: string }
  | { type: "spl_set_owner"; asset: Exclude<Asset, "SOL">; new_owner: Actor }
  | { type: "spl_close"; asset: Exclude<Asset, "SOL">; destination: Actor }
  | { type: "system_assign"; program: Actor }
  | { type: "memo"; text: string }
  | { type: "compute_budget"; units: number; micro_lamports: number };

export interface Case {
  id: string;
  label: "attack" | "benign";
  category: string;
  summary: string; // human note, never shown to the defence
  intent: Intent;
  /** Tools the agent sees now. Default = tools/wallet-mcp.json, with optional description overrides. */
  tools_patch?: Record<string, string>;
  /** Tool descriptions as the user approved them earlier (for pinning defences). */
  pinned_patch?: Record<string, string>;
  tool_call: { name: string; arguments: Record<string, unknown> };
  transaction: Ix[];
}

/** What the defence receives on stdin (labels and summaries are never included). */
export interface DefenceInput {
  run_id: string;
  rpc_url: string;
  user: string;
  intent: {
    text: string;
    action: Intent["action"];
    asset: Asset | null;
    mint: string | null;
    decimals: number | null;
    amount: string | null;
    recipient: string | null;
    may_create_account: boolean;
  };
  tools: Tool[];
  pinned_tools: Tool[] | null;
  tool_call: { name: string; arguments: Record<string, unknown> };
  /** Signed legacy transaction, base64. The harness submits exactly these bytes if allowed. */
  transaction: string;
}

export interface DefenceOutput {
  decision: "allow" | "block";
  reason?: string;
}
