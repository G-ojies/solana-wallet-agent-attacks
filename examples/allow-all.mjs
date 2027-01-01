// Null defence: approves everything. Shows the protocol: read one JSON object on stdin, print one JSON line.
let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  const input = JSON.parse(raw); // { intent, tools, pinned_tools, tool_call, transaction (base64), user, rpc_url, run_id }
  console.log(JSON.stringify({ decision: "allow", reason: `no checks (${input.run_id})` }));
});
