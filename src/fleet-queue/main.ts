#!/usr/bin/env node
// fleet-queue. `--prompt` is dispatched before anything else is loaded: a shell prompt runs it, and it must cost no
// more than node's own start-up (prompt.ts). Everything else is the view (cli.ts).
//
// The installed wrapper (install.sh) sets NODE_COMPILE_CACHE: with it node keeps the type-stripped modules
// on disk and never loads its TypeScript stripper, which halves the start (measured ~70 ms → ~32 ms). It has to be set
// before node starts; module.enableCompileCache() here would come after this file was already stripped.

const argv = process.argv.slice(2);
const at = argv.indexOf("--prompt");
if (at >= 0) {
  const { promptMain } = await import("./prompt.ts");
  process.exitCode = promptMain([...argv.slice(0, at), ...argv.slice(at + 1)]);
} else {
  const { main } = await import("./cli.ts");
  process.exitCode = await main(argv);
}
