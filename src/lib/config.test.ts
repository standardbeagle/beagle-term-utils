import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configFile, parseConfig, readConfig } from "./config.ts";
import { machinesFile } from "./machines.ts";

test("the config file: the variable, else under XDG_CONFIG_HOME, else ~/.config", () => {
  assert.equal(configFile({ BEAGLE_TERM_UTILS_CONFIG: "/etc/x.json" }), "/etc/x.json");
  assert.equal(configFile({ XDG_CONFIG_HOME: "/c" }), "/c/beagle-term-utils/config.json");
  assert.equal(configFile({}), join(homedir(), ".config", "beagle-term-utils", "config.json"));
});

test("machines: as set (~ and relative paths resolved), else machines.txt beside the config", () => {
  assert.equal(parseConfig(undefined, "/c/b/config.json").machines, "/c/b/machines.txt");
  assert.equal(parseConfig("not json", "/c/b/config.json").machines, "/c/b/machines.txt");
  assert.equal(parseConfig('{"machines":"/srv/fleet.txt"}', "/c/b/config.json").machines, "/srv/fleet.txt");
  assert.equal(parseConfig('{"machines":"~/fleet.txt"}', "/c/b/config.json").machines, join(homedir(), "fleet.txt"));
  assert.equal(parseConfig('{"machines":"site/m.txt"}', "/c/b/config.json").machines, "/c/b/site/m.txt");
  assert.deepEqual(parseConfig('{"partTime":["box4","",3]}', "/c/b/config.json").partTime, ["box4"], "part-time hosts: names only");
  assert.deepEqual(parseConfig(undefined, "/c/b/config.json").partTime, []);
  assert.deepEqual(parseConfig('{"claudeOrder":["alice","",3,"bob"]}', "/c/b/config.json").claudeOrder, ["alice", "bob"], "names only, in order");
  assert.deepEqual(parseConfig(undefined, "/c/b/config.json").claudeOrder, []);
  assert.deepEqual(parseConfig('{"claudeAccounts":["alice@",4,""]}', "/c/b/config.json").claudeAccounts, ["alice@"]);
  assert.deepEqual(parseConfig(undefined, "/c/b/config.json").claudeAccounts, []);
});

test("FLEET_VIEWS_MACHINES wins over the config", () => {
  const dir = mkdtempSync(join(tmpdir(), "btu-config-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ machines: join(dir, "list.txt") }));
  const env = { BEAGLE_TERM_UTILS_CONFIG: join(dir, "config.json") };
  assert.equal(readConfig(env).machines, join(dir, "list.txt"));
  assert.equal(machinesFile(env), join(dir, "list.txt"));
  assert.equal(machinesFile({ ...env, FLEET_VIEWS_MACHINES: "/x" }), "/x");
});
