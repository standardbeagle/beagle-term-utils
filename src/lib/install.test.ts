// install.sh --machines --force is what a site's deploy runs every time: it may not undo the user's own settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeBeaglectl } from "./fake-beaglectl.ts";

const INSTALL = fileURLToPath(new URL("../../install.sh", import.meta.url));

test("install.sh --force sets its own settings, keeps the others, and leaves a file it cannot read alone", () => {
  const home = mkdtempSync(join(tmpdir(), "install-"));
  // Never the real one: install.sh restarts the watcher it finds.
  const fake = fakeBeaglectl({ statusHelp: "new", top: {} });
  try {
    const file = join(home, "config", "beagle-term-utils", "config.json");
    const install = (...args: string[]): number | null => spawnSync("bash", [INSTALL, "--machines", "/m/new.txt", ...args], {
      env: { ...process.env, HOME: home, BIN: join(home, "bin"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), BEAGLE_PLUGINS_DIR: join(home, "plugins"), FLEET_VIEWS_BEAGLECTL: fake.bin },
    }).status;
    mkdirSync(join(home, "config", "beagle-term-utils"), { recursive: true });
    writeFileSync(file, JSON.stringify({ machines: "/m/old.txt", partTime: ["box1"], claudeOrder: ["bob", "alice"] }));
    assert.equal(install("--part-time", "box4", "--force"), 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { machines: "/m/new.txt", partTime: ["box4"], claudeOrder: ["bob", "alice"] });
    assert.equal(install("--claude-accounts", "alice@ bob@", "--force"), 0);
    assert.equal(install("--force"), 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { machines: "/m/new.txt", claudeOrder: ["bob", "alice"], claudeAccounts: ["alice@", "bob@"] }, "kept when not given");
    assert.equal(install("--claude-caps", "alice@=85", "--force"), 0);
    assert.deepEqual((JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)["claudeCaps"], { "alice@": 85 });
    assert.equal(install("--claude-caps", "alice@=850", "--force"), 2, "not a percentage");
    writeFileSync(file, "{ not json");
    assert.equal(install("--force"), 1);
    assert.equal(readFileSync(file, "utf8"), "{ not json");
    rmSync(file);
    const plain = spawnSync("bash", [INSTALL, "--claude-accounts", "alice@"], {
      env: { ...process.env, HOME: home, BIN: join(home, "bin"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), BEAGLE_PLUGINS_DIR: join(home, "plugins"), FLEET_VIEWS_BEAGLECTL: fake.bin },
    });
    assert.equal(plain.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { claudeAccounts: ["alice@"] }, "without a machines list: this host's own sign-ins");
    // This beaglectl names no session server, so the restart install.sh asked for fails: said, and still installed.
    assert.ok(fake.calls().includes("op list"), "asks for the watcher's restart");
    assert.match(plain.stderr.toString(), /may still be on the earlier code/);
  } finally {
    rmSync(home, { recursive: true });
    rmSync(fake.dir, { recursive: true });
  }
});
