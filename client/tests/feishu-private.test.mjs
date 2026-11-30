// Prevent unbound dispatch, quoted result cards opening a new ticket, and missing or misdirected replies in Feishu.
// A configuration change requires the owner's quoted decision on the exact delivered diff.
// Handling an outstanding notice must not lose a later acceptance reminder for the same private message.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { startStudio } from "../server.mjs";
import { createDemoWorkspace } from "./studio-fixtures.mjs";

async function fixture(t, { dispatchOnly = true, resultCards = false, gatewayModel } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), "studio-feishu-private-"));
  const oldPath = process.env.PATH;
  let studio;
  t.after(async () => {
    await studio?.close();
    process.env.PATH = oldPath;
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const bin = path.join(home, "bin");
  const inbox = path.join(home, "inbox.ndjson");
  const replies = path.join(home, "replies.ndjson");
  const started = path.join(home, "started");
  const ready = path.join(home, "ready");
  const fake = `#!/usr/bin/env node
const fs = require("node:fs");
const [area, action, ...args] = process.argv.slice(2);
if (area === "auth" && action === "status") {
  console.log(JSON.stringify({appId:"cli_test", identities:{bot:{available:true},user:{available:true,openId:"ou_owner"}}}));
} else if (area === "event" && action === "consume" && args.join(" ") === "im.message.receive_v1 --as bot") {
  fs.writeFileSync(${JSON.stringify(started)}, String(process.pid));
  let offset = 0, listening = false;
  const timer = setInterval(() => {
    if (!fs.existsSync(${JSON.stringify(ready)})) return;
    if (!listening) {
      listening = true;
      console.error("[event] ready event_key=im.message.receive_v1");
    }
    const text = fs.readFileSync(${JSON.stringify(inbox)}, "utf8");
    const end = text.lastIndexOf("\\n") + 1;
    if (end > offset) process.stdout.write(text.slice(offset, end));
    offset = end;
  }, 25);
  process.stdin.resume();
  process.stdin.on("end", () => clearInterval(timer));
} else if (area === "im" && ["+messages-reply", "+messages-send"].includes(action) && args.includes("bot") && args.includes("-")) {
  let reply = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => reply += chunk);
  process.stdin.on("end", () => {
    const id = args[args.indexOf(action === "+messages-send" ? "--user-id" : "--message-id") + 1];
    const key = args[args.indexOf("--idempotency-key") + 1];
    fs.appendFileSync(${JSON.stringify(replies)}, JSON.stringify({ id, key, reply }) + "\\n");
    // A question is visible to its recipient before the sending CLI has returned its message ID.
    setTimeout(() => console.log(JSON.stringify({ok:true,data:{message_id:"om_bot_"+key,chat_id:"oc_owner"}})),
      reply.includes("请引用这条提问") ? 400 : 0);
  });
} else process.exitCode = 1;`;
  await mkdir(bin);
  await writeFile(inbox, "");
  await writeFile(replies, "");
  if (process.platform === "win32") {
    await writeFile(path.join(bin, "fake.cjs"), fake);
    await writeFile(path.join(bin, "lark-cli.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs" %*\r\n`);
  } else await writeFile(path.join(bin, "lark-cli"), fake, { mode: 0o700 });
  process.env.PATH = [bin, oldPath].join(path.delimiter);
  let cookie;
  async function request(route, body, authenticated = true) {
    const response = await fetch(studio.url + "/api" + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(authenticated ? { cookie } : {}), "x-studio-action": "1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  async function until(read, matches) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const value = await read();
      if (matches(value)) return value;
      await delay(100);
    }
    assert.fail("没有观察到预期的私聊状态");
  }
  const messages = async () => (await request("/messages")).data;
  const status = async () => (await request("/state")).data.feishu;
  async function start() {
    studio = await startStudio({
      home, port: 0, autostart: true,
      initializeWorkspace(dir) {
        const config = createDemoWorkspace(dir, { includeAutoloop: true, dispatchOnly });
        config.rules.rules.find((rule) => rule.name === config.projects[0].rule).tell = resultCards ? "always" : "never";
        return config;
      },
      gatewayModel: gatewayModel || (async () => ({ project: "orders", flow: "default", certain: true, reason: "fixture" })),
    });
    const landing = await fetch(studio.url);
    await landing.text();
    cookie = landing.headers.get("set-cookie").split(";")[0];
    await until(() => request("/state"), ({ data }) => data.connected);
  }
  await start();
  return { home, request, until, messages, status, started, ready, inbox, replies, restart: async () => {
    await studio.close();
    await start();
  } };
}

test("a local owner explicitly enables the receiver and sees ready only after the Feishu CLI is ready", { timeout: 40000 }, async (t) => {
  const { home, request, status, until, started, ready } = await fixture(t);
  assert.equal((await status()).privateReceiverConfigured, false);
  assert.equal((await request("/feishu/private", { enabled: true }, false)).status, 401);
  await assert.rejects(readFile(started), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(home, "feishu-private.json")), { code: "ENOENT" });
  const enabled = await request("/feishu/private", { enabled: true });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  await until(() => readFile(started, "utf8").catch(() => ""), Boolean);
  assert.equal((await status()).privateReceiverState, "starting");
  await writeFile(ready, "ready");
  await until(status, (state) => state.privateReceiverState === "listening");
  const pid = Number(await readFile(started, "utf8"));
  assert.equal((await request("/feishu/private", { enabled: false })).status, 200);
  await until(status, (state) => !state.privateReceiverConfigured);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

const message = (id, extra = {}) => ({
  type: "im.message.receive_v1", chat_type: "p2p", chat_id: "oc_owner", message_type: "text",
  sender_type: "user", sender_id: "ou_owner", message_id: id, content: "请核对订单并直接完成", ...extra,
});

async function conversation(t, options) {
  const f = await fixture(t, options);
  await writeFile(f.ready, "ready");
  assert.equal((await f.request("/feishu/private", { enabled: true })).status, 200);
  await f.until(f.status, (s) => s.privateReceiverState === "listening");
  return {
    ...f,
    emit: (id, extra) => appendFile(f.inbox, JSON.stringify(message(id, extra)) + "\n"),
    waitReply: async (id, fragment) => {
      const readReplies = async () => (await readFile(f.replies, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
      const rows = await f.until(readReplies, (sent) => sent.some((r) => r.id === id && r.reply.includes(fragment))).catch(async (error) => {
        const { data } = await f.request("/state");
        assert.fail(`${error.message}：${fragment}；回复 ${JSON.stringify(await readReplies())}；轮次 ${JSON.stringify(data.state.runs.map((r) => [r.id, r.state, r.summary]))}`);
      });
      return rows.find((r) => r.id === id && r.reply.includes(fragment));
    },
  };
}

async function proposeCapacity(f) {
  const { url, readToken } = JSON.parse(await readFile(path.join(f.home, "studio-mcp.json"), "utf8"));
  const { value, revision } = (await f.request("/config")).data;
  value.runtime.capacity = 3;
  const response = await fetch(url + "/api/mcp/proposal", {
    method: "POST", headers: { authorization: "Bearer " + readToken, "x-studio-action": "1" },
    body: JSON.stringify({ value, revision, summary: "增加并发" }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).id;
}

test("an MCP proposal is reviewed and applied entirely in the owner's bound IM", { timeout: 60000 }, async (t) => {
  const f = await conversation(t);
  const firstId = await proposeCapacity(f);
  const first = await f.waitReply("ou_owner", "增加并发");
  assert.match(first.reply, /最大并发.*2 → 3/);
  assert.match(first.reply, /重启引擎/);
  const quote = (id, row, content, extra) => f.emit(id, { reply_to: "om_bot_" + row.key, content, ...extra });
  await quote("om_reject", first, "放弃");
  await f.waitReply("om_reject", "已放弃");
  assert.equal((await f.request("/config")).data.value.runtime.capacity, 2);
  assert.notEqual(await proposeCapacity(f), firstId);
  const rows = await f.until(async () => (await readFile(f.replies, "utf8")).trim().split("\n").map(JSON.parse),
    (sent) => sent.filter((row) => row.id === "ou_owner").length === 2);
  const second = rows.filter((row) => row.id === "ou_owner").at(-1);
  await quote("om_old", first, "应用");
  await f.waitReply("om_old", "已处理");
  await quote("om_foreign", second, "应用", { sender_id: "ou_stranger" });
  await quote("om_check", second, "看看");
  await f.waitReply("om_check", "回复");
  assert.equal((await f.request("/config")).data.value.runtime.capacity, 2);
  await quote("om_apply", second, "应用");
  await f.waitReply("om_apply", "引擎已重启");
  assert.equal((await f.request("/state")).data.restartRequired, false);
  assert.equal((await f.request("/config")).data.value.runtime.capacity, 3);
  assert.equal((await f.request("/config/draft")).data, null);
});

test("quoting a configuration diff after another edit preserves the newer workspace", { timeout: 40000 }, async (t) => {
  const f = await conversation(t);
  await proposeCapacity(f);
  const preview = await f.waitReply("ou_owner", "增加并发");
  const { url } = JSON.parse(await readFile(path.join(f.home, "studio-mcp.json"), "utf8"));
  const cookie = (await fetch(url)).headers.get("set-cookie").split(";")[0];
  const { value, revision } = (await f.request("/config")).data;
  value.runtime.autoAcceptMinutes = 12;
  const saved = await fetch(url + "/api/config", { method: "PUT", headers: { cookie, "x-studio-action": "1" },
    body: JSON.stringify({ value, revision }) });
  assert.equal(saved.status, 200);
  await f.emit("om_stale", { reply_to: "om_bot_" + preview.key, content: "应用" });
  await f.waitReply("om_stale", "配置未应用");
  assert.deepEqual((await f.request("/config")).data.value.runtime, value.runtime);
  assert.equal((await f.request("/config/draft")).data.stale, true);
});

test("a result ready for acceptance asks the owner to review it in the initiating private message", { timeout: 40000 }, async (t) => {
  const f = await conversation(t, { dispatchOnly: false });
  await f.emit("om_success");
  const result = await f.waitReply("om_success", "演示步骤已完成");
  assert.match(result.reply, /T-\d+ · 待你验收/);
  assert.match(result.reply, /待我处理/);
  const { data } = await f.request("/state");
  assert.equal(data.state.tickets[0].status, "ready_for_acceptance");
});

test("handling a pending notice sends the acceptance reminder to the original private message", { timeout: 40000 }, async (t) => {
  const f = await conversation(t, { resultCards: true });
  const { url } = JSON.parse(await readFile(path.join(f.home, "config.json"), "utf8"));
  const cli = path.resolve(import.meta.dirname, "../../bin/agent-autoloop.ts");
  const key = execFileSync(process.execPath, [cli, "key", "new", "worker", "studio-dispatch-only"], {
    env: { ...process.env, AGENT_AUTOLOOP_HOME: f.home },
    encoding: "utf8",
  }).trim();
  await f.emit("om_notice");
  await f.waitReply("om_notice", "任务已进入");
  const claim = await fetch(url + "/v1/work?claim=acceptance-notice&wait=0", { headers: { authorization: "Bearer " + key } });
  assert.ok(claim.ok);
  const { job } = await claim.json();
  assert.ok(job);
  const finished = await fetch(url + `/v1/runs/${job.run}/result`, {
    method: "POST",
    headers: { authorization: "Bearer " + job.token, "content-type": "application/json" },
    body: JSON.stringify({
      outcome: "done", summary: "已核对订单", task: {
        state: "completed", goal: "核对订单",
        checks: [{ criterion: "已核对", verdict: "passed", evidence: "订单已核对" }], remaining: [],
      },
      notice: [{ title: "需要处理的通知", text: "请看通知后再验收" }],
    }),
  });
  assert.ok(finished.ok, await finished.text());
  await f.waitReply("om_notice", "本轮结果");
  const { data } = await f.until(() => f.request("/state"), ({ data }) =>
    data.state.tickets.some((ticket) => ticket.id === job.ticket.id && ticket.status === "needs_followup"));
  const notice = data.state.cards.find((card) => card.title === "需要处理的通知");
  assert.ok(notice);
  assert.equal((await f.request(`/cards/${notice.id}/answer`, { choice: 0 })).status, 200);
  await f.waitReply("om_notice", "待你验收");
});

test("a failed attempt returns its error to the initiating message before a retry", { timeout: 40000 }, async (t) => {
  const f = await conversation(t, { dispatchOnly: false });
  await f.emit("om_failed", { content: "核对订单，模拟失败" });
  await f.waitReply("om_failed", "演示临时失败");
});

for (const closed of [false, true]) {
  test(`a direct reply to a delivered green card continues the same ${closed ? "closed" : "open"} ticket`, { timeout: 50000 }, async (t) => {
    const f = await conversation(t, { dispatchOnly: false, resultCards: true });
    assert.equal((await f.request("/feishu/auth/apply", {})).status, 200);
    const runtime = JSON.parse(await readFile(path.join(f.home, "config.json"), "utf8"));
    async function channel(route, body) {
      const res = await fetch(runtime.url + route, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + runtime.channels.feishu.key, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200, await res.clone().text());
      return res.json();
    }
    await f.emit("om_original");
    await f.waitReply("om_original", "待你验收");
    const { card } = await channel("/v1/cards/next?wait=0");
    assert.ok(card?.ticketState?.closeable);
    const ref = "om_green_result";
    await channel(`/v1/cards/${card.id}/delivered`, { ref, version: card.version });
    if (closed) {
      await channel(`/v1/cards/${card.id}/close-ticket`, { ref, by: "ou_owner" });
      delete runtime.channels.feishu.user;
      await writeFile(path.join(f.home, "config.json"), JSON.stringify(runtime));
    }
    await f.emit("om_followup", { reply_to: ref, content: "你帮我关联上呀" });
    await f.waitReply("om_followup", "已收到");
    const messages = await f.messages();
    const original = messages.find((m) => m.text === "请核对订单并直接完成");
    assert.equal(messages.find((m) => m.text === "你帮我关联上呀")?.topic, original.topic);
    const { data } = await f.until(() => f.request("/state"), ({ data }) => data.state.runs.length >= 2);
    assert.deepEqual(data.state.runs.map((run) => run.ticketNumber), [card.ticket, card.ticket]);
  });
}

test("a stopped round reports its final outcome without a running worker", { timeout: 40000 }, async (t) => {
  const f = await conversation(t);
  await f.emit("om_stopped");
  const snapshot = await f.until(() => f.request("/state"), ({ data }) => data.state.runs.some((r) => r.state === "queued"));
  const run = snapshot.data.state.runs.find((r) => r.state === "queued");
  assert.equal((await f.request(`/runs/${run.id}/cancel`, {})).status, 200);
  await f.waitReply("om_stopped", "任务已停止");
});

test("quoting the bot's question answers that card and the resumed round returns to the original chat", { timeout: 50000 }, async (t) => {
  const f = await conversation(t, { dispatchOnly: false });
  await f.emit("om_question", { content: "核对订单" });
  const question = await f.waitReply("om_question", "继续执行演示验证吗");
  const parent = "om_bot_" + question.key;
  await f.restart();
  await f.until(f.status, (s) => s.privateReceiverState === "listening");
  await f.emit("om_wrong", { reply_to: parent, sender_id: "ou_stranger", content: "1" });
  await f.emit("om_decision", { reply_to: parent, content: "2" });
  const result = await f.waitReply("om_question", "已按决定结束演示");
  assert.match(result.reply, /T-\d+ · 待你验收/);
  assert.equal((await f.messages()).length, 1);
  const sent = (await readFile(f.replies, "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(sent.filter((row) => row.reply.includes("继续执行演示验证吗")).length, 1);
});

test("a quoted intake clarification preserves the original request through dispatch", { timeout: 40000 }, async (t) => {
  const f = await conversation(t);
  await f.emit("om_intake", { content: "先让我确认，核对订单金额" });
  const prompt = await f.waitReply("om_intake", "补充");
  await f.emit("om_more", { reply_to: "om_bot_" + prompt.key, content: "确认，核对昨天的金额" });
  const [row] = await f.until(f.messages, (rows) => rows.length === 1);
  assert.match(row.text, /核对订单金额/);
  assert.match(row.text, /核对昨天的金额/);
});

test("an owner's quoted project choice teaches from the original message and the next recommendation cites it", { timeout: 40000 }, async (t) => {
  const f = await conversation(t, { gatewayModel: async (_kind, data) => {
    const example = data.experiences?.[0];
    return example
      ? { project: example.project, flow: "default", certain: true, reason: "业务相符", experienceId: example.id }
      : { certain: false, reason: "归属待定", candidates: ["content", "orders"], clues: ["口播", "废片"] };
  } });
  await f.emit("om_material", { content: "把基地口播的废片挑出来" });
  const prompt = await f.waitReply("om_material", "所选项目");
  await f.emit("om_pick", { reply_to: "om_bot_" + prompt.key, content: "content" });
  await f.waitReply("om_pick", "已进入");
  const { data } = await f.request("/route-experiences");
  assert.equal(data.experiences.length, 1);
  assert.equal(data.experiences[0].sources[0].text, "把基地口播的废片挑出来");
  await f.emit("om_again", { content: "重看今天的废片和口播" });
  assert.match((await f.waitReply("om_again", "参考你确认的项目经验")).reply, /内容工坊/);
});

test("only the bound owner's private text is dispatched once and replies stay in the verified chat's topic", { timeout: 40000 }, async (t) => {
  const { request, status, until, messages, ready, inbox, replies } = await fixture(t);
  await writeFile(ready, "ready");
  const enabled = await request("/feishu/private", { enabled: true });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
  await until(status, (state) => state.privateReceiverState === "listening");
  const emit = (...events) => appendFile(inbox, events.map((event) => JSON.stringify(event) + "\n").join(""));
  const original = message("om_first");
  await emit(message("om_group", { chat_type: "group" }), message("om_other", { sender_id: "ou_other" }), original, original);
  const [first] = await until(messages, (rows) => rows.length === 1 && rows[0].result);
  await emit(message("om_reply", { reply_to: "om_first", content: "继续核对金额" }),
    message("om_newchat", { chat_id: "oc_other", reply_to: "om_first" }));
  const records = await until(messages, (rows) => rows.length >= 3 && rows.every((row) => row.result));
  assert.equal(records.length, 3);
  assert.equal(records.find((row) => row.text === "继续核对金额").topic, first.topic);
  assert.equal(new Set(records.map((row) => row.topic)).size, 2);
  const sent = await until(async () => (await readFile(replies, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse),
    (rows) => rows.length >= 3);
  assert.deepEqual(sent.map(({ id }) => id).sort(), ["om_first", "om_newchat", "om_reply"]);
  assert.ok(sent.every(({ key, reply }) => /^[a-f0-9]{40}$/.test(key) && reply.includes("AJinOS")));
});

test("restarting Studio resumes an explicit binding and Feishu redelivery reuses the recorded dispatch and reply key", { timeout: 40000 }, async (t) => {
  const { request, status, until, messages, ready, inbox, replies, restart } = await fixture(t);
  await writeFile(ready, "ready");
  assert.equal((await request("/feishu/private", { enabled: true })).status, 200);
  await until(status, (state) => state.privateReceiverState === "listening");
  await appendFile(inbox, JSON.stringify(message("om_replayed")) + "\n");
  const receiptLines = async () => (await readFile(replies, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const [before] = await until(receiptLines, (rows) => rows.length === 1);
  const [original] = await messages();
  assert.ok(original.result);
  await restart();
  await until(status, (state) => state.privateReceiverState === "listening");
  const [, replayed] = await until(receiptLines, (rows) => rows.length === 2);
  assert.deepEqual(replayed, before);
  assert.deepEqual(await messages(), [original]);
});
