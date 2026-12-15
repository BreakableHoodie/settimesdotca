// delegate-verify judges a delegation by what changed, not by what the tool
// said. These tests run the real script against a throwaway repository with
// two worktrees, because the bug they guard (#1600) only exists when another
// checkout of the same repository commits during the run.
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(__dirname, "..", "delegate-verify.mjs");
// A caller's GIT_DIR (set inside git hooks, for one) would point the fixture
// at the caller's repository instead of the throwaway one.
const REPOSITORY_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"];
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !REPOSITORY_VARIABLES.includes(key))),
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

let root;
let repo;
let other;

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  }).trim();
}

function verify(cwd, command) {
  const run = spawnSync(process.execPath, [SCRIPT, "--", "sh", "-c", command], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  return { code: run.status, stderr: run.stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "delegate-verify-"));
  repo = join(root, "repo");
  other = join(root, "other");
  execFileSync("git", ["init", "-q", "-b", "main", repo], { env: gitEnv });
  writeFileSync(join(repo, "README"), "x\n");
  git(repo, "add", "README");
  git(repo, "commit", "-q", "-m", "init");
  // The delegate works here, on a feature branch...
  git(repo, "switch", "-q", "-c", "feature");
  // ...while main is checked out in a second worktree, as in this project.
  git(repo, "worktree", "add", "-q", other, "main");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("delegate-verify and other worktrees (#1600)", () => {
  test("a commit in ANOTHER worktree during a no-op run is not the delegate's work: still exit 2", () => {
    const { code, stderr } = verify(repo, `git -C "${other}" commit -q --allow-empty -m parallel`);

    expect(stderr).toContain("moved in another worktree");
    expect(code).toBe(2);
  });

  test("main moving in another worktree is not the delegate moving main: no exit 3", () => {
    const { code, stderr } = verify(repo, `git -C "${other}" commit -q --allow-empty -m pull-on-main`);

    expect(stderr).not.toContain("altered a protected branch");
    expect(code).not.toBe(3);
  });

  test("a commit in the delegate's own checkout is still credited: exit 0", () => {
    const { code, stderr } = verify(repo, "git commit -q --allow-empty -m delegate-work");

    expect(stderr).toContain("the delegate committed on feature");
    expect(code).toBe(0);
  });

  test("the delegate moving main from its own checkout is still exit 3", () => {
    // Free main from the other worktree so this checkout can take it.
    git(other, "switch", "-q", "--detach");
    const { code } = verify(repo, "git switch -q main && git commit -q --allow-empty -m on-main");

    expect(code).toBe(3);
  });

  test("a delegate that frees main from the other worktree mid-run and commits on it is still exit 3", () => {
    const { code } = verify(
      repo,
      `git -C "${other}" switch -q --detach && git switch -q main && git commit -q --allow-empty -m sneaky`,
    );

    expect(code).toBe(3);
  });

  test("freeing main, committing on it here and handing it back is still exit 3 (#1608 review)", () => {
    const { code } = verify(
      repo,
      [
        `git -C "${other}" switch -q --detach`,
        "git switch -q main",
        "git commit -q --allow-empty -m round-trip",
        "git switch -q feature",
        `git -C "${other}" switch -q main`,
      ].join(" && "),
    );

    expect(code).toBe(3);
  });

  test("an edit to the first already-modified file counts as work", () => {
    // " M README" is the only (so the first) porcelain line; trimming the
    // whole output once shifted its path by a character.
    writeFileSync(join(repo, "README"), "dirty before the run\n");
    const { code, stderr } = verify(repo, "echo edited-by-delegate >> README");

    expect(stderr).toContain("README");
    expect(code).toBe(0);
  });

  test("a reflog expired mid-run exempts nothing (#1608 review)", () => {
    // Expiring the old entries and adding one leaves the length unchanged; a
    // length-only check would see no new entries and exempt the move.
    const { code } = verify(
      repo,
      [
        `git -C "${other}" switch -q --detach`,
        "git reflog expire --expire=now --all",
        "git switch -q main",
        "git commit -q --allow-empty -m after-expiry",
        "git switch -q feature",
        `git -C "${other}" switch -q main`,
      ].join(" && "),
    );

    expect(code).toBe(3);
  });
});
