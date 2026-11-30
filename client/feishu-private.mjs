import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { commandLine } from "../host/command.ts";
import { eachLine } from "../host/lines.ts";

const eventKey = "im.message.receive_v1";
const messageId = /^om_[\w-]{1,96}$/;
const chatId = /^oc_[\w-]{1,96}$/;
const openId = /^ou_[\w-]{1,96}$/;
const appId = /^cli_[\w-]{1,96}$/;
const startupHelp = "请检查飞书开放平台的接收消息事件、长连接和已发布的私聊权限，再重试。";
const matchesId = (pattern, value) => typeof value === "string" && pattern.test(value);
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const reference = ({ app, owner, chat }, id) => `feishu:${hash([app, owner, chat, id])}`;

export function feishuPrivateAccount(status) {
  if (!status.ready || !openId.test(status.openId) || !appId.test(status.appId) || !status.larkPath) return null;
  return { owner: status.openId, app: status.appId, program: status.larkPath };
}

function parseMessage(line, binding) {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  if (
    event?.type !== eventKey || event.chat_type !== "p2p" || event.sender_type !== "user" ||
    event.sender_id !== binding.owner || !matchesId(messageId, event.message_id) || !matchesId(chatId, event.chat_id)
  ) return null;
  const origin = { app: binding.app, owner: binding.owner, chat: event.chat_id, remoteId: event.message_id };
  const parentId = [event.reply_to, event.parent_id].find((id) => matchesId(messageId, id));
  return {
    id: reference(origin, event.message_id),
    origin,
    type: event.message_type,
    text: typeof event.content === "string" ? event.content.trim() : "",
    parent: parentId ? reference(origin, parentId) : null,
    replyIds: [...new Set([parentId, event.root_id].filter((id) => matchesId(messageId, id)))]
      .map((remoteId) => ({ remoteId, key: reference(origin, remoteId) })),
  };
}

function sendText(program, target, key, text) {
  const [file, args] = commandLine([
    program, "im", ...target, "--as", "bot",
    "--idempotency-key", key, "--text", "-",
  ]);
  return new Promise((resolve, reject) => {
    // The message can already be visible in Feishu. Let an in-flight send return its ID even during shutdown.
    const child = execFile(file, args, { timeout: 10000, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const result = JSON.parse(stdout);
        const id = result.data?.message_id;
        if (result.ok === true && matchesId(messageId, id)) return resolve(result.data);
      } catch {}
      reject(new Error("飞书未确认收到回复"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

async function replyToMessage(program, origin, key, text) {
  const sent = await sendText(program, ["+messages-reply", "--message-id", origin.remoteId], key, text);
  return reference(origin, sent.message_id);
}

export function openFeishuPrivate({ home, atomic, authStatus, receive, rememberReply, syncTasks, syncProposal, changed, log }) {
  const file = path.join(home, "feishu-private.json");
  let binding = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  let available = false, active = null, problem = "";
  const pending = new Map();
  const acknowledgments = new Set();
  let syncing = null, nextState = null;

  function accept(line, session) {
    const { signal } = session.stop;
    if (signal.aborted) return;
    const message = parseMessage(line, session.binding);
    if (!message || pending.has(message.id)) return;
    const work = (async () => {
      let reply;
      try {
        // A quoted bot message may be visible while its CLI call is still returning the reference.
        if (message.parent) await Promise.allSettled([...acknowledgments, syncing]);
        if (signal.aborted) return;
        reply = message.type !== "text"
          ? "AJinOS 目前接收文字私聊，请用文字发送。"
          : !message.text || [...message.text].length > 4000
            ? "请用 1 到 4000 字说明要交给 AJinOS 的事项。"
            : await receive(message);
      } catch (error) {
        log("飞书私聊未能处理一条消息，请查看工作台记录。");
        reply = error.status >= 400 && error.status < 500
          ? `AJinOS 未能处理这条消息：${error.message}`
          : "AJinOS 未能处理这条消息，请在工作台查看后再试。";
      }
      // Applying a change can restart the engine and its listener before the owner receives the result.
      if (signal.aborted && reply?.afterRestart && binding === session.binding) {
        const account = feishuPrivateAccount(await authStatus(binding.program));
        if (binding !== session.binding || account?.app !== binding.app || account?.owner !== binding.owner) return;
      } else if (signal.aborted) return;
      const key = message.id.slice("feishu:".length, "feishu:".length + 40);
      const ack = replyToMessage(session.binding.program, message.origin, key, reply?.text ?? reply)
        .then((ref) => rememberReply(ref, message.id));
      acknowledgments.add(ack);
      try { await ack; } finally { acknowledgments.delete(ack); }
    })().catch(() => {
      if (!signal.aborted) log("飞书私聊回复发送失败，请检查机器人发送消息的权限。");
    }).finally(() => pending.delete(message.id));
    pending.set(message.id, work);
  }

  async function consume(session, verified) {
    const { binding: account, stop: { signal } } = session;
    if (!verified) {
      const current = feishuPrivateAccount(await authStatus(account.program));
      if (signal.aborted) return;
      if (current?.owner !== account.owner || current?.app !== account.app || current?.program !== account.program)
        throw new Error("当前飞书应用或账号已变更，请在「私聊接收」里重新绑定。");
    }
    const [program, args] = commandLine([account.program, "event", "consume", eventKey, "--as", "bot"]);
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let forceStop;
    const stop = () => {
      if (forceStop) return;
      // The CLI treats stdin EOF as a graceful shutdown and keeps its shared event bus available to other consumers.
      child.stdin.end();
      forceStop = setTimeout(() => child.kill(), 1500);
    };
    child.stdin.on("error", () => {});
    signal.addEventListener("abort", stop, { once: true });
    const startupTimeout = setTimeout(stop, 20000);
    eachLine(child.stderr, (line) => {
      if (signal.aborted || session.ready || line.trim() !== `[event] ready event_key=${eventKey}`) return;
      clearTimeout(startupTimeout);
      session.ready = true;
      changed();
    });
    eachLine(child.stdout, (line) => accept(line, session));
    try {
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
    } catch {
      throw new Error("飞书 CLI 无法启动，请检查安装后重试。");
    } finally {
      signal.removeEventListener("abort", stop);
      clearTimeout(startupTimeout);
      clearTimeout(forceStop);
    }
    if (!signal.aborted) throw new Error(session.ready ? "飞书私聊监听已退出，请重试。" : startupHelp);
  }

  function reconcile(verified = false) {
    if (active) {
      if (!available || active.binding !== binding) active.stop.abort();
      return;
    }
    if (!available || !binding || problem) return;
    const session = { binding, stop: new AbortController(), ready: false };
    active = session;
    session.done = consume(session, verified).catch((error) => {
      if (!session.stop.signal.aborted) problem = error.message;
    }).finally(() => {
      session.stop.abort();
      active = null;
      reconcile();
      changed();
    });
  }

  function setAvailable(value) {
    if (available === value) return;
    available = value;
    problem = "";
    reconcile();
  }

  function sync(state) {
    const session = active;
    if (!session?.ready || session.stop.signal.aborted) return;
    if (syncing) {
      nextState = state;
      return;
    }
    const { app, owner, program } = session.binding;
    const signal = session.stop.signal;
    const proposal = syncProposal({ app, owner }, async (key, text) => {
      if (signal.aborted) throw Error("飞书绑定已变更");
      const sent = await sendText(program, ["+messages-send", "--user-id", owner], hash([app, owner, key]).slice(0, 40), text);
      if (!matchesId(chatId, sent.chat_id)) throw Error("飞书未返回私聊编号");
      return reference({ app, owner, chat: sent.chat_id }, sent.message_id);
    });
    const tasks = syncTasks(state, { app, owner }, async (origin, key, text) => {
      if (signal.aborted || origin.app !== app || origin.owner !== owner) throw Error("飞书绑定已变更");
      return replyToMessage(program, origin, hash([app, owner, origin.chat, key]).slice(0, 40), text);
    });
    syncing = Promise.allSettled([proposal, tasks]).then((results) => {
      if (results.every((result) => result.status === "fulfilled")) return;
      if (!signal.aborted) log("飞书私聊消息尚未送达，请检查飞书连接与机器人发送权限。");
    }).finally(() => {
      syncing = null;
      const queued = nextState;
      nextState = null;
      if (queued) sync(queued);
    });
  }

  return {
    file,
    setAvailable,
    get program() { return binding?.program; },
    get busy() { return pending.size > 0 || Boolean(syncing); },
    sync,
    state() {
      if (!binding) return { configured: false, state: "disabled", error: null };
      const state = !available ? "paused" : problem ? "error" : active?.ready && active.binding === binding ? "listening" : "starting";
      return { configured: true, state, error: problem || null };
    },
    async configure(account) {
      if (account) atomic(file, account);
      else rmSync(file, { force: true });
      binding = account;
      problem = "";
      const previous = active;
      reconcile(true);
      if (previous && previous.binding !== binding) await previous.done;
    },
    async stop() {
      setAvailable(false);
      await active?.done;
    },
    async drain() {
      await Promise.allSettled([...pending.values(), syncing]);
    },
  };
}
