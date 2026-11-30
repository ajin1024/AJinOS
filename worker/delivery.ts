// Looking after a ticket's own branch after a round: measuring whether the work was committed and reached the base, and
// when the rule allows it, pushing the branch or merging it into the base. The agent never reports this, so a finished
// ticket cannot claim delivery it did not get.
import { execFileSync, spawnSync } from "node:child_process";
import type { Delivery, DeliveryPolicy, DeliveryState } from "../protocol/delivery.ts";
import type { PreparedWorktree } from "./worktree.ts";

const GIT_TIMEOUT = 60_000;
const NETWORK_TIMEOUT = 60_000;
const GIT_ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0" });
const MAX_BRANCH = 300;

function run(cwd: string, args: string[], timeout = GIT_TIMEOUT) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout,
    env: GIT_ENV(),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function tryRun(cwd: string, args: string[], timeout = GIT_TIMEOUT): string | undefined {
  try {
    return run(cwd, args, timeout);
  } catch {
    return undefined;
  }
}

function isAncestor(cwd: string, ancestor: string, ref: string) {
  const result = spawnSync("git", ["-C", cwd, "merge-base", "--is-ancestor", ancestor, ref], {
    timeout: GIT_TIMEOUT,
    env: GIT_ENV(),
    windowsHide: true,
    stdio: "ignore",
  });
  return result.status === 0;
}

function reasonOf(error: unknown) {
  const detail = String((error as { stderr?: Buffer | string }).stderr ?? (error as Error).message ?? error).trim();
  return detail.slice(0, 500) || "推送或合并没有成功";
}

/** The branch the ticket work was started from: the remote's default branch when it can be seen, else main. */
function baseBranch(mainDir: string) {
  const remoteHead = tryRun(mainDir, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remoteHead) return remoteHead.replace(/^origin\//, "");
  const head = tryRun(mainDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return head && head !== "HEAD" ? head : "main";
}

/** The best ref for the base: freshly fetched when a remote is there, otherwise the local branch. Fetching is best effort
 * so an offline round still reports the local state instead of failing the work. */
function baseRef(root: string, base: string, remote: string | undefined) {
  if (!remote) return base;
  tryRun(root, ["fetch", "--no-tags", "origin", base], NETWORK_TIMEOUT);
  if (tryRun(root, ["rev-parse", "--verify", `refs/remotes/origin/${base}`])) return `origin/${base}`;
  return base;
}

function pushBranch(root: string, branch: string) {
  run(root, ["push", "-u", "origin", `HEAD:refs/heads/${branch}`], NETWORK_TIMEOUT);
}

/** Merges the branch into the base on the remote without touching the main checkout: a merge commit built from the two
 * trees and pushed straight to the base. A moved base is re-fetched once; a conflict stops without leaving a merge. */
function mergeIntoBase(root: string, base: string, branch: string, remote: string, ticket: string) {
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const ref = baseRef(root, base, remote);
    if (!isAncestor(root, ref, "HEAD")) {
      try {
        run(root, ["merge", "--no-edit", ref]);
      } catch (error) {
        tryRun(root, ["merge", "--abort"]);
        return { error: `与最新 ${base} 冲突：${reasonOf(error)}` };
      }
    }
    pushBranch(root, branch);
    let tree: string;
    try {
      tree = run(root, ["merge-tree", "--write-tree", ref, "HEAD"]).split(/\r?\n/)[0];
    } catch (error) {
      return { error: `与最新 ${base} 冲突：${reasonOf(error)}` };
    }
    const message = `Merge branch '${branch}' into ${base}${ticket ? `\n\n${ticket}` : ""}`;
    let merge: string;
    try {
      merge = execFileSync("git", ["-C", root, "commit-tree", tree, "-p", ref, "-p", "HEAD", "-m", message], {
        encoding: "utf8",
        timeout: GIT_TIMEOUT,
        env: GIT_ENV(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch (error) {
      return { error: reasonOf(error) };
    }
    try {
      run(root, ["push", "origin", `${merge}:refs/heads/${base}`], NETWORK_TIMEOUT);
      return { merged: merge };
    } catch (error) {
      last = reasonOf(error);
      // The base can move between the fetch and this push; ask for it again before giving up.
      if (!/non-fast-forward|fetch first|rejected/i.test(last)) break;
    }
  }
  return { error: last };
}

export type DeliverOptions = {
  worktree: PreparedWorktree;
  policy: DeliveryPolicy;
  /** False only measures: a failed or incomplete round must not push or merge half-done work. */
  act: boolean;
  ticket?: string;
};

/** Measures the ticket branch and, when allowed, delivers it. Never throws: a broken repository or remote becomes a
 * failed delivery the ticket can show instead of losing the round's result. */
export function deliverRound({ worktree, policy, act, ticket }: DeliverOptions): Delivery {
  const { root, branch, mainDir } = worktree;
  const base = baseBranch(mainDir);
  const remote = tryRun(root, ["remote", "get-url", "origin"]);
  let delivery: Delivery = {
    policy,
    branch: branch.slice(0, MAX_BRANCH),
    base: base.slice(0, MAX_BRANCH),
    commits: 0,
    state: "clean",
  };
  try {
    const ref = baseRef(root, base, remote);
    const dirty = run(root, ["status", "--porcelain"]) !== "";
    const head = run(root, ["rev-parse", "HEAD"]);
    const commits = Number(run(root, ["rev-list", "--count", `${ref}..HEAD`])) || 0;
    const merged = isAncestor(root, head, ref);
    const state: DeliveryState = dirty ? "uncommitted" : commits === 0 ? "clean" : merged ? "merged" : "unmerged";
    delivery = { ...delivery, commits, state };
    if (!act || policy === "branch" || state !== "unmerged") return delivery;
    if (!remote) return { ...delivery, state: "failed", error: "这个仓库没有远程仓库，改动只能留在本地分支" };
    try {
      pushBranch(root, branch);
    } catch (error) {
      return { ...delivery, state: "failed", error: reasonOf(error) };
    }
    delivery = { ...delivery, pushed: true };
    if (policy === "pr") return delivery;
    const mergedIn = mergeIntoBase(root, base, branch, remote, ticket ?? "");
    if (mergedIn.error) return { ...delivery, state: "failed", error: mergedIn.error };
    return { ...delivery, state: "merged", commits: 0 };
  } catch (error) {
    return { ...delivery, state: "failed", error: reasonOf(error) };
  }
}
