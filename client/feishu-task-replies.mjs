// Only a verified private message can create a return address. Hub events and model output never supply one.
export function feishuTaskReplies({ gateway, call }) {
  const db = gateway.db;
  db.exec(`CREATE TABLE IF NOT EXISTS feishu_task_replies (
    event INTEGER PRIMARY KEY, app TEXT NOT NULL, owner TEXT NOT NULL, origin TEXT NOT NULL,
    topic TEXT NOT NULL, rule TEXT NOT NULL, first_run INTEGER, ticket INTEGER
  )`);
  const remove = db.prepare("DELETE FROM feishu_task_replies WHERE event=?");

  function track(event, topic, rule, origin) {
    db.prepare("INSERT OR IGNORE INTO feishu_task_replies(event,app,owner,origin,topic,rule) VALUES (?,?,?,?,?,?)").run(
      event,
      origin.app,
      origin.owner,
      JSON.stringify(origin),
      topic,
      rule,
    );
  }

  async function locate(watch, state) {
    if (watch.ticket) return;
    const event = await call("GET", `/v1/events/${watch.event}`, undefined, true);
    const first = event.runs.find((run) => run.rule === watch.rule)?.run;
    if (!first) return;
    const run =
      state.runs.find((item) => item.id === first) ||
      (await call("GET", `/v1/state?before=${first + 1}`)).runs.find((item) => item.id === first);
    if (!run?.ticket) return;
    watch.first_run = first;
    watch.ticket = run.ticket;
    db.prepare("UPDATE feishu_task_replies SET first_run=?,ticket=? WHERE event=?").run(first, run.ticket, watch.event);
  }

  async function sync(state, { app, owner }, send) {
    const watches = db
      .prepare("SELECT * FROM feishu_task_replies WHERE app=? AND owner=? ORDER BY event")
      .all(app, owner);
    const tickets = new Map();
    let failure;
    for (const watch of watches) {
      try {
        await locate(watch, state);
        if (!watch.ticket) continue;
        watch.origin = JSON.parse(watch.origin);
        if (!tickets.has(watch.ticket)) tickets.set(watch.ticket, []);
        tickets.get(watch.ticket).push(watch);
      } catch (error) {
        failure = error;
      }
    }
    for (const [id, origins] of tickets) {
      try {
        const ticket = await call("GET", `/v1/tickets/${id}`);
        origins.sort((a, b) => a.first_run - b.first_run || a.event - b.event);
        const latest = origins.at(-1);
        const deliveryKey = (watch, key) => `feishu-delivered:${watch.origin.app}:${watch.origin.owner}:${watch.origin.chat}:${key}`;
        async function deliver(watch, key, text, context = {}) {
          const delivery = deliveryKey(watch, key);
          if (gateway.read(delivery)) return;
          const ref = await send(watch.origin, delivery, text);
          // Persist the returned bot message before acknowledging delivery so a quoted reply survives restart.
          gateway.record(`feishu-private:${ref}`, { topic: watch.topic, ...context });
          gateway.record(delivery, { ref });
        }
        for (const run of ticket.runs) {
          const watch = origins.findLast((origin) => origin.first_run <= run.id);
          if (!watch) continue;
          const retry = run.state === "queued" && run.attempts > 0;
          if (!retry && !["done", "nothing", "cancelled"].includes(run.state)) continue;
          const acceptance = run.id === ticket.lastRun && ticket.status === "ready_for_acceptance";
          // A round can report a result before its ticket becomes ready for acceptance.
          const acceptanceKey = `run:${run.id}:acceptance`;
          if (!acceptance && !retry && gateway.read(deliveryKey(watch, acceptanceKey))) continue;
          const label = acceptance
            ? "待你验收"
            : retry
              ? "这次没跑成，将重试"
              : run.state === "cancelled"
                ? "任务已停止"
                : run.state === "nothing"
                  ? "无需处理"
                  : "本轮结果";
          const detail =
            retry || run.state === "cancelled"
              ? [...new Set([run.summary, run.error].filter(Boolean))].join("\n")
              : run.summary;
          await deliver(
            watch,
            acceptance ? acceptanceKey : `run:${run.id}:${retry ? "retry:" + run.attempts : "end"}`,
            [
              `${ticket.number} · ${label}`,
              detail,
              acceptance && "请在 AJinOS 的「待我处理」打开这张工单，选择通过验收或退回。",
            ].filter(Boolean).join("\n"),
          );
        }
        for (const card of state.cards) {
          if (card.kind !== "ask" || card.ticket !== ticket.number || !ticket.cards.some((c) => c.id === card.id))
            continue;
          const options = card.options.map((option, i) => `${i + 1}. ${option}`);
          await deliver(
            latest,
            `ask:${card.id}`,
            [ticket.number, card.title, card.text, ...options, "请引用这条提问，回复选项编号或直接写下补充说明。"]
              .filter(Boolean)
              .join("\n"),
            { card: card.id, options: card.options },
          );
        }
        const settled =
          ticket.runs.every((run) => ["done", "nothing", "cancelled"].includes(run.state)) &&
          !ticket.cards.some((c) => c.kind === "ask") &&
          !ticket.timers.length;
        if (settled) for (const watch of origins) remove.run(watch.event);
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
  }
  return { track, sync };
}
