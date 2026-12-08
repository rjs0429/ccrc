// What the broker starts the terminal host with: only the host's own modules, all loaded now, as `ccrc update` may
// remove other versions' folders while it runs (it keeps this one's while the host lives).
import { HOST_ARG } from "./state.ts";
import { runTermHost } from "./host.ts";

if (process.argv[2] !== HOST_ARG) {
  console.error(`usage: node ${process.argv[1]} ${HOST_ARG}`);
  process.exit(2);
}
await runTermHost();
