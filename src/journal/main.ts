#!/usr/bin/env node
// journal: see cli.ts. The view loads the panel code only for `journal view`; every other command stays small, since
// the UserPromptSubmit hook runs it before each prompt.

const { main } = await import("./cli.ts");
process.exitCode = await main(process.argv.slice(2));
