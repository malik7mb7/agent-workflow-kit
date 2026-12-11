// Test helper: wait until a shared start time, then run one CLI command.
// Many of these start at exactly the same moment to provoke races.
import { run } from "../src/cli.mjs";

const [startAt, ...argv] = process.argv.slice(2);
if (!startAt) process.exit(0);
while (Date.now() < Number(startAt)) {
  // Busy wait on purpose: a timer would spread the start times.
}
process.exitCode = await run(argv);
