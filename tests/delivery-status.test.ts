// What a worktree ticket shows and whether it can close while its branch is not delivered. Failure cases: committed work
// sitting only on autoloop/<ticket> is shown ready for acceptance and closes as completed; uncommitted edits or a failed
// push count as done; a merged or clean branch is blocked; runs recorded before delivery existed change status.
import assert from "node:assert/strict";
import { test } from "node:test";
import { at, setup } from "./helpers.ts";
import { taskStatusOf, type TaskReport } from "../protocol/task-status.ts";

setup("delivery-status");
const hub = await import("./hub.ts");

const complete: TaskReport = {
  state: "completed",
  goal: "原始业务目标",
  checks: [{ criterion: "原始要求已验证", verdict: "passed", evidence: "实际核对结果" }],
  remaining: [],
};
const delivery = (state: string, over: object = {}) => ({
  policy: "pr",
  branch: "autoloop/T-000900",
  base: "main",
  commits: 1,
  state,
  ...over,
});
const take = (id: string) => {
  hub.ingest("app", { id, type: "feedback.new", subject: id }, at(0));
  return hub.claimNext("w1", id, at(1))!;
};

test("an unmerged branch is pending merge, not ready for acceptance", () => {
  const status = taskStatusOf({
    runs: [{ id: 1, state: "done", task: complete, delivery: delivery("unmerged") as any }],
  });
  assert.equal(status.status, "pending_merge");
  assert.equal(status.resolution, null);
  assert.match(status.reason, /autoloop\/T-000900/);
  assert.match(status.reason, /main/);
});

test("merged or clean branches keep the old completion path", () => {
  for (const state of ["merged", "clean"]) {
    const status = taskStatusOf({
      runs: [{ id: 1, state: "done", task: complete, delivery: delivery(state) as any }],
    });
    assert.equal(status.status, "ready_for_acceptance", state);
    assert.equal(status.resolution, "completed", state);
  }
});

test("uncommitted work or a failed delivery needs follow-up instead of acceptance", () => {
  const dirty = taskStatusOf({
    runs: [{ id: 1, state: "done", task: complete, delivery: delivery("uncommitted") as any }],
  });
  assert.equal(dirty.status, "needs_followup");
  assert.match(dirty.reason, /提交/);

  const failed = taskStatusOf({
    runs: [
      {
        id: 1,
        state: "done",
        task: complete,
        delivery: delivery("failed", { error: "推送被拒绝" }) as any,
      },
    ],
  });
  assert.equal(failed.status, "needs_followup");
  assert.match(failed.reason, /推送被拒绝/);
});

test("runs recorded before delivery existed keep their old status", () => {
  const status = taskStatusOf({ runs: [{ id: 1, state: "done", task: complete }] });
  assert.equal(status.status, "ready_for_acceptance");
  assert.equal(status.resolution, "completed");
});

test("a pending-merge ticket cannot be closed as completed without saying why", () => {
  const job = take("pending-merge-close");
  hub.finish(job.run, job.token, { outcome: "done", task: complete, delivery: delivery("unmerged") }, at(2));
  const ticket = hub.stateOf(at(3)).tickets.find((item) => item.id === job.ticket!.id)!;
  assert.equal(ticket.status, "pending_merge");
  assert.throws(() => hub.closeTicket(ticket.id, "本人", { outcome: "completed" }, at(4)), /待合并|合入|main/);
  const closed = hub.closeTicket(ticket.id, "本人", { outcome: "completed", reason: "先保留分支，稍后合并" }, at(5));
  assert.equal(closed.changed, true);
});

test("a merged branch closes normally", () => {
  const job = take("merged-close");
  hub.finish(job.run, job.token, { outcome: "done", task: complete, delivery: delivery("merged") }, at(2));
  const ticket = hub.stateOf(at(3)).tickets.find((item) => item.id === job.ticket!.id)!;
  assert.equal(ticket.status, "ready_for_acceptance");
  const closed = hub.closeTicket(ticket.id, "本人", { outcome: "completed" }, at(4));
  assert.equal(closed.changed, true);
});
