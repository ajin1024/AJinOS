// Prevent unrelated messages, model guesses and old topic bindings from becoming evidence for a new project recommendation.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startDemoStudio } from "./studio-fixtures.mjs";

async function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), "studio-route-experience-"));
  const seen = [];
  const studio = await startDemoStudio({ home, port: 0, autostart: true, dispatchOnly: true,
    gatewayModel: async (kind, data) => {
      if (kind === "confirm") return { confirmed: true, reason: "目标清晰" };
      seen.push(data);
      const example = data.experiences?.[0];
      if (example) return { certain: true, project: example.project, flow: "default", reason: "工作内容相符", experienceId: example.id };
      return { certain: false, candidates: ["content", "orders"], clues: ["口播", "废片"], reason: "需本人选择" };
    },
  });
  t.after(async () => {
    await studio.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const cookie = (await fetch(studio.url)).headers.get("set-cookie").split(";")[0];
  async function api(route, method = "GET", body) {
    const res = await fetch(studio.url + "/api/" + route, { method,
      headers: { cookie, "x-studio-action": "1", "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    return data;
  }
  const submit = (id, text, extra) => api("messages", "POST", { id, text, requirementsConfirmed: true, ...extra });
  const list = async () => (await api("route-experiences")).experiences;
  return { api, submit, list, seen };
}

test("an ordinary pick or an answer without grounded business clues never teaches a project association", async (t) => {
  const { submit, list } = await fixture(t);
  await submit("ordinary", "手动选择", { project: "content" });
  await submit("generic", "帮我看看");
  await submit("generic", "帮我看看", { project: "content" });
  assert.deepEqual(await list(), []);
});

test("a confirmed ambiguous intake teaches only its grounded clues and later shows where they helped", async (t) => {
  const { submit, list, seen } = await fixture(t);
  const text = "把基地口播的废片挑出来";
  assert.equal((await submit("original", text)).needsProject, true);
  await submit("original", text, { project: "content" });
  await submit("original", text, { project: "content" });
  const [entry] = await list();
  assert.deepEqual(entry.clues, ["口播", "废片"]);
  assert.equal(entry.sources[0].message, "original");
  assert.equal((await submit("other", "基地场地排期")).needsProject, true);
  const next = await submit("similar", "清理今天采访的废片和口播");
  assert.equal(next.project, "content");
  assert.match(next.reason, /口播/);
  assert.equal((await list())[0].lastUse.message, "similar");
  assert.ok(!JSON.stringify(seen.at(-1)).includes(text));
  await submit("reply", "口播废片", { conversation: next.topic });
  assert.equal((await list())[0].lastUse.message, "similar");
});

test("conflicting examples ask the owner until the incorrect association is removed", async (t) => {
  const { api, submit } = await fixture(t);
  const { experience: entry } = await api("route-experiences", "POST", { project: "content", clues: ["口播", "废片"] });
  await submit("similar", "检查口播和废片");
  await api("route-experiences", "POST", { project: "orders", clues: ["口播", "废片"], sourceMessage: "similar" });
  const conflict = await submit("conflict", "重看口播和废片");
  assert.equal(conflict.needsProject, true);
  assert.deepEqual(new Set(conflict.candidates), new Set(["orders", "content"]));
  await api("route-experiences/" + entry.id, "DELETE");
  assert.equal((await submit("after-delete", "口播和废片需要清理")).project, "orders");
});

test("short English business terms match across Chinese text but not inside unrelated English words", async (t) => {
  const { api, submit } = await fixture(t);
  await api("route-experiences", "POST", { project: "orders", clues: ["POS"] });
  assert.equal((await submit("postage", "核对 postage 报价")).needsProject, true);
  assert.equal((await submit("pos", "核对POS终端清单")).project, "orders");
});

test("correcting one message keeps other confirmed sources of the same clue combination", async (t) => {
  const { api, submit, list } = await fixture(t);
  await submit("original", "核对口播和废片", { project: "content" });
  await submit("similar", "整理口播和废片", { project: "content" });
  await api("route-experiences", "POST", { project: "content", clues: ["废片", "口播"], sourceMessage: "similar" });
  await api("route-experiences", "POST", { project: "content", clues: ["口播", "废片"], sourceMessage: "original" });
  await api("route-experiences", "POST", { project: "orders", clues: ["口播", "废片"], sourceMessage: "similar" });
  const remaining = (await list()).find((e) => e.project === "content");
  assert.deepEqual(remaining.sources.map((s) => s.message), ["original"]);
  assert.equal((await submit("still-ambiguous", "挑出废片和口播")).needsProject, true);
});
