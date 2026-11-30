// Delivering a ticket's own branch after a round: whether the work is committed, pushed and merged, and what the worker
// does about it. Failure cases: committed work stays on autoloop/<ticket> and disappears with the worktree; a "pr" rule
// pushes nothing or pushes another branch; a "merge" rule leaves main unchanged or merges a conflict instead of stopping;
// uncommitted edits are called delivered; a repository without a remote is silently accepted; inspection with no action
// pushes anyway; the worker's result omits what it actually did.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setup } from "./helpers.ts";

const home = setup("worktree-delivery");
process.env.GIT_AUTHOR_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = "test@example.com";
process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_COMMITTER_EMAIL = "test@example.com";
const { deliverRound } = await import("../worker/delivery.ts");
const { prepareWorktree } = await import("../worker/worktree.ts");
const { createWorker } = await import("../worker/worker.ts");

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function makeRepo(name: string, withRemote = true) {
  const repo = join(home, name);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "initial");
  if (!withRemote) return { repo, remote: "" };
  const remote = join(home, `${name}.git`);
  execFileSync("git", ["init", "--bare", remote], { encoding: "utf8", windowsHide: true });
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-u", "origin", "main");
  return { repo, remote };
}

function commitWork(cwd: string, name = "work.txt") {
  writeFileSync(join(cwd, name), "ticket work\n");
  git(cwd, "add", name);
  git(cwd, "commit", "-m", "ticket work");
}

const committed = (repo: string, key: string) => {
  const worktree = prepareWorktree({ cwd: repo, key });
  commitWork(worktree.cwd);
  return worktree;
};

test("branch policy reports committed work as unmerged and leaves it local", () => {
  const { repo, remote } = makeRepo("repo-branch");
  const worktree = committed(repo, "T-000900");
  const delivery = deliverRound({ worktree, policy: "branch", act: true, ticket: "T-000900" });
  assert.equal(delivery.state, "unmerged");
  assert.equal(delivery.commits, 1);
  assert.equal(delivery.branch, "autoloop/T-000900");
  assert.equal(delivery.base, "main");
  assert.throws(() => git(remote, "rev-parse", "--verify", "refs/heads/autoloop/T-000900"));
});

test("pr policy pushes the ticket branch and never moves main", () => {
  const { repo, remote } = makeRepo("repo-pr");
  const before = git(remote, "rev-parse", "refs/heads/main");
  const worktree = committed(repo, "T-000901");
  const head = git(worktree.root, "rev-parse", "HEAD");
  const delivery = deliverRound({ worktree, policy: "pr", act: true, ticket: "T-000901" });
  assert.equal(delivery.state, "unmerged");
  assert.equal(delivery.pushed, true);
  assert.equal(git(remote, "rev-parse", "refs/heads/autoloop/T-000901"), head);
  assert.equal(git(remote, "rev-parse", "refs/heads/main"), before);
});

test("merge policy brings the work into main with a merge commit", () => {
  const { repo, remote } = makeRepo("repo-merge");
  const worktree = committed(repo, "T-000902");
  const head = git(worktree.root, "rev-parse", "HEAD");
  const delivery = deliverRound({ worktree, policy: "merge", act: true, ticket: "T-000902" });
  assert.equal(delivery.state, "merged");
  git(repo, "fetch", "origin", "main");
  assert.ok(git(repo, "merge-base", "--is-ancestor", head, "origin/main") === "");
  const merge = git(remote, "rev-parse", "refs/heads/main");
  const parents = git(remote, "cat-file", "-p", merge)
    .split("\n")
    .filter((line) => line.startsWith("parent "));
  assert.equal(parents.length, 2);
});

test("uncommitted edits are not delivered", () => {
  const { repo, remote } = makeRepo("repo-dirty");
  const worktree = prepareWorktree({ cwd: repo, key: "T-000903" });
  writeFileSync(join(worktree.cwd, "half-done.txt"), "not committed\n");
  const delivery = deliverRound({ worktree, policy: "pr", act: true, ticket: "T-000903" });
  assert.equal(delivery.state, "uncommitted");
  assert.throws(() => git(remote, "rev-parse", "--verify", "refs/heads/autoloop/T-000903"));
});

test("a repository without a remote fails instead of pretending to deliver", () => {
  const { repo } = makeRepo("repo-no-remote", false);
  const worktree = committed(repo, "T-000904");
  const delivery = deliverRound({ worktree, policy: "pr", act: true, ticket: "T-000904" });
  assert.equal(delivery.state, "failed");
  assert.match(delivery.error ?? "", /远程/);
});

test("a conflict stops the merge and leaves no merge in progress", () => {
  const { repo, remote } = makeRepo("repo-conflict");
  const worktree = committed(repo, "T-000905");
  // Move main with a change to the same file from another checkout, then try to merge that back.
  const other = join(home, "repo-conflict-other");
  execFileSync("git", ["clone", "-b", "main", remote, other], { encoding: "utf8", windowsHide: true });
  writeFileSync(join(other, "work.txt"), "main side\n");
  git(other, "add", "work.txt");
  git(other, "commit", "-m", "main side");
  git(other, "push", "origin", "main");
  const delivery = deliverRound({ worktree, policy: "merge", act: true, ticket: "T-000905" });
  assert.equal(delivery.state, "failed");
  assert.throws(() => git(worktree.root, "rev-parse", "-q", "--verify", "MERGE_HEAD"));
  assert.equal(git(worktree.root, "status", "--porcelain"), "");
});

test("inspection alone never pushes", () => {
  const { repo, remote } = makeRepo("repo-inspect");
  const worktree = committed(repo, "T-000906");
  const delivery = deliverRound({ worktree, policy: "pr", act: false, ticket: "T-000906" });
  assert.equal(delivery.state, "unmerged");
  assert.throws(() => git(remote, "rev-parse", "--verify", "refs/heads/autoloop/T-000906"));
});

test("the worker reports the delivery it performed with the round's result", async () => {
  const { repo, remote } = makeRepo("repo-worker-delivery");
  // The work is already committed when the round starts; only the worker's delivery step has anything to do.
  const prepared = prepareWorktree({ cwd: repo, key: "T-000907" });
  commitWork(prepared.cwd);
  const head = git(prepared.root, "rev-parse", "HEAD");
  const job = {
    run: 1,
    token: "tok-1",
    attempt: 1,
    ticket: { id: 900, number: "T-000907", round: 1 },
    rule: { name: "修代码", cwd: repo, workspace: "worktree" as const, delivery: "pr" as const, prompt: "do" },
    agent: {
      id: "node",
      name: "Node",
      use: "command",
      access: "edit",
      command: [process.execPath, "-e", "console.log(JSON.stringify({ ok: true }))"],
    },
    session: null,
    askFirst: [],
    context: { events: [], answers: [], timers: [], waiting: [], open: [], decided: [] },
  };
  const results = new Map<number, any>();
  let taken = false;
  const hub = {
    async work() {
      if (taken) return { job: null, cancel: [] };
      taken = true;
      return { job, cancel: [] };
    },
    async started() {},
    async result(run: number, _token: string, body: any) {
      results.set(run, body);
      return { rejected: [] };
    },
  };
  const worker = createWorker({ hub: hub as any, name: "w", capacity: 1, wait: 1 });
  const deadline = Date.now() + 30_000;
  while (!results.size && Date.now() < deadline) {
    await worker.tick();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const result = results.get(1);
  assert.equal(result.outcome, "done", JSON.stringify(result));
  assert.equal(result.delivery.state, "unmerged");
  assert.equal(result.delivery.pushed, true);
  assert.equal(git(remote, "rev-parse", "refs/heads/autoloop/T-000907"), head);
});
