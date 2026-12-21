import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findRepo, projectKeys, remoteUrlOfConfig, repoNameOfUrl } from "./project.ts";

test("a remote URL's repository name", () => {
  assert.equal(repoNameOfUrl("git@github.com:standardbeagle/beagle-term.git"), "beagle-term");
  assert.equal(repoNameOfUrl("https://github.com/example/tools"), "tools");
  assert.equal(repoNameOfUrl("https://github.com/example/tools.git/"), "tools");
  assert.equal(repoNameOfUrl("git@github.com:widget.git"), "widget");
  assert.equal(repoNameOfUrl("/srv/git/agnt.git"), "agnt");
  assert.equal(repoNameOfUrl(""), undefined);
});

test("origin's URL from a git config, else the first remote's", () => {
  const cfg = '[core]\n\tbare = false\n[remote "public"]\n\turl = git@github.com:sb/pub.git\n'
    + '[remote "origin"]\n\turl = git@github.com:sb/priv.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';
  assert.equal(remoteUrlOfConfig(cfg), "git@github.com:sb/priv.git");
  assert.equal(remoteUrlOfConfig('[remote "up"]\n  url = https://x/y/z.git\n'), "https://x/y/z.git");
  assert.equal(remoteUrlOfConfig("[core]\n\turl = nope\n"), undefined);
});

/** A clone kept under another name than its repository, and a worktree of it. */
function fixture(): { root: string; main: string; wt: string } {
  const root = mkdtempSync(join(tmpdir(), "fq-project-"));
  const main = join(root, "myapp-private");
  mkdirSync(join(main, ".git", "worktrees", "bt-wt"), { recursive: true });
  mkdirSync(join(main, "src", "deep"), { recursive: true });
  writeFileSync(join(main, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:standardbeagle/beagle-term.git\n');
  writeFileSync(join(main, ".git", "worktrees", "bt-wt", "commondir"), "../..\n");
  const wt = join(root, "bt-wt");
  mkdirSync(join(wt, "x"), { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "bt-wt")}\n`);
  return { root, main, wt };
}

test("a directory's project goes by its repository's name and its checkout's", () => {
  const { main } = fixture();
  assert.deepEqual(projectKeys(join(main, "src", "deep")), ["beagle-term", "myapp-private"]);
  assert.equal(findRepo(join(main, "src"))?.top, main);
});

test("a worktree's project goes by the repository, the worktree and the main checkout", () => {
  const { wt } = fixture();
  assert.deepEqual(projectKeys(join(wt, "x")), ["beagle-term", "bt-wt", "myapp-private"]);
});

test("a repository with no remote goes by its directory; outside any repository there is no project", () => {
  const { root } = fixture();
  const scratch = join(root, "scratch");
  mkdirSync(join(scratch, ".git"), { recursive: true });
  assert.deepEqual(projectKeys(scratch), ["scratch"]);
  assert.deepEqual(projectKeys("/"), []);
});
