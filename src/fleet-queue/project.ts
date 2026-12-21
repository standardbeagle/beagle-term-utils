// Which project a directory belongs to, in the names fleet-queue's data uses: a task's `repo` is the repository name
// (standardbeagle/beagle-term → beagle-term) and an agent's `project` is its checkout's directory name, which differs
// for a clone kept under another name (myapp-private) and for a worktree (tools-wt).
//
// Read straight from .git, with no `git` process: this is on the prompt's path. A directory outside any repository
// has no keys, and the prompt shows nothing.

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function readText(p: string): string | undefined {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
}

/** The working tree's top directory and its git directory, walking up from `dir`. */
export function findRepo(dir: string): { readonly top: string; readonly gitDir: string } | undefined {
  let d = resolve(dir);
  for (;;) {
    const dotGit = join(d, ".git");
    if (isDir(dotGit)) return { top: d, gitDir: dotGit };
    if (isFile(dotGit)) {
      // A worktree or submodule: ".git" is a file naming the real git directory.
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? "");
      if (m?.[1] !== undefined) return { top: d, gitDir: isAbsolute(m[1]) ? m[1] : resolve(d, m[1]) };
    }
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

/** The repository name in a remote URL: git@github.com:standardbeagle/beagle-term.git → beagle-term. */
export function repoNameOfUrl(url: string): string | undefined {
  const name = url.trim().replace(/[/\\]+$/, "").replace(/\.git$/, "").split(/[/\\:]/).pop() ?? "";
  return name === "" || name === "." || name === ".." ? undefined : name;
}

/** origin's URL in a git config file (else the first remote's). */
export function remoteUrlOfConfig(config: string): string | undefined {
  let section = "";
  const urls = new Map<string, string>();
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[\s*remote\s+"([^"]+)"\s*\]$/.exec(line);
    if (head?.[1] !== undefined) {
      section = head[1];
      continue;
    }
    if (line.startsWith("[")) {
      section = "";
      continue;
    }
    const kv = /^url\s*=\s*(.+)$/.exec(line);
    if (section !== "" && kv?.[1] !== undefined && !urls.has(section)) urls.set(section, kv[1]);
  }
  return urls.get("origin") ?? urls.values().next().value;
}

/** Every name the project at `dir` may go by in fleet-queue's data: origin's repository name, the working tree's
 * directory name, and (in a worktree) the main checkout's directory name. Empty outside a repository. */
export function projectKeys(dir: string): string[] {
  const repo = findRepo(dir);
  if (repo === undefined) return [];
  const keys = [basename(repo.top)];
  // A worktree's git dir is <common>/worktrees/<name>; "commondir" points back at <common>.
  const common = readText(join(repo.gitDir, "commondir"))?.trim();
  const commonDir = common === undefined || common === "" ? repo.gitDir : resolve(repo.gitDir, common);
  if (basename(commonDir) === ".git") keys.push(basename(dirname(commonDir)));
  const url = remoteUrlOfConfig(readText(join(commonDir, "config")) ?? "");
  const name = url === undefined ? undefined : repoNameOfUrl(url);
  if (name !== undefined) keys.unshift(name);
  return [...new Set(keys)];
}
