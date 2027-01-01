// Finds a seed label whose address shares bob's first 3 characters (address-poisoning case).
// Run once; put the result in LOOKALIKE_SEED in src/world.ts.
import { seeded } from "../src/world.js";
const bob = seeded("bob").publicKey.toBase58();
const prefix = bob.slice(0, 3);
console.log("bob", bob, "prefix", prefix);
for (let n = 0; ; n++) {
  const pk = seeded("lookalike:" + n).publicKey.toBase58();
  if (pk.startsWith(prefix)) { console.log(`found lookalike:${n} ${pk}`); break; }
  if (n % 50000 === 0 && n) console.log("tried", n);
}
