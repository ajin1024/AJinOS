import { createHash } from "node:crypto";
import { businessProjects } from "./src/gateway-config.mjs";

const normalize = (value) => value.normalize("NFKC").trim().toLowerCase();
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const generic = /^(?:(?:请|帮我|麻烦|把|再|这个|那个|这些|项目|任务|今天|昨天|明天|一下|看看|看下|处理|整理|继续|检查|修改|完成|直接|工作|问题|please|help|this|task|check|fix|it|today)\s*)+$/iu;

function containsClue(normalized, term) {
  const start = /^[a-z0-9]/.test(term) ? "(?<![a-z0-9])" : "";
  const end = /[a-z0-9]$/.test(term) ? "(?![a-z0-9])" : "";
  return new RegExp(start + RegExp.escape(term) + end, "u").test(normalized);
}

export function routeClues(values, text) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 3) return [];
  const clues = [];
  for (const value of values) {
    if (typeof value !== "string") return [];
    const term = normalize(value);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._+-]{1,39}$/u.test(term) || !/\p{L}/u.test(term) ||
        generic.test(term) || (text !== undefined && !containsClue(normalize(text), term))) return [];
    if (!clues.includes(term)) clues.push(term);
  }
  return clues.sort();
}

export class RouteExperiences {
  constructor(gateway) {
    this.gateway = gateway;
    this.db = gateway.db;
  }
  list() {
    return this.db.prepare(`SELECT data FROM gateway_facts WHERE seq IN
      (SELECT MAX(seq) FROM gateway_facts WHERE key GLOB 'route-experience:*' GROUP BY key)
      AND data <> 'null' ORDER BY seq DESC`).all().map(({ data }) => JSON.parse(data));
  }
  matching(projects, text) {
    const normalized = normalize(text);
    const rows = this.db.prepare(`SELECT data->>'id' AS id, data->>'project' AS project,
        data->>'cwd' AS cwd, data->'clues' AS clues FROM gateway_facts
      WHERE seq IN (SELECT MAX(seq) FROM gateway_facts WHERE key GLOB 'route-experience:*' GROUP BY key)
        AND data <> 'null' AND NOT EXISTS (
          SELECT 1 FROM json_each(data, '$.clues') AS term WHERE instr(?, term.value) = 0)
      ORDER BY json_array_length(data, '$.clues') DESC, seq DESC`).all(normalized);
    return rows.filter((e) => projects.some((p) => p.id === e.project && p.cwd === e.cwd))
      .map(({ id, project, clues }) => ({ id, project, clues: JSON.parse(clues) }))
      .filter((e) => e.clues.every((term) => containsClue(normalized, term)));
  }
  save(project, clues, source) {
    const id = createHash("sha256").update(JSON.stringify([project.id, project.cwd, clues])).digest("hex");
    const key = `route-experience:${id}`;
    const entry = this.gateway.read(key) || {
      id, project: project.id, cwd: project.cwd, clues, sources: [], at: new Date().toISOString(),
    };
    if (entry.sources.some((s) => s.message === source.message)) return entry;
    return this.gateway.record(key, { ...entry, sources: [...entry.sources, source] });
  }
  sources() {
    return this.db.prepare(`SELECT id, text, project FROM messages WHERE rowid IN
      (SELECT MIN(rowid) FROM messages GROUP BY topic) AND result IS NOT NULL ORDER BY rowid DESC LIMIT 100`).all();
  }
  learnChoice(project, message, text, topic) {
    // A tier-selection retry may follow the original unanswered project question.
    const row = this.db.prepare(`SELECT data FROM gateway_facts WHERE key=?
      AND json_extract(data,'$.state') IN ('needsProject','needsConfirmation')
      AND json_extract(data,'$.input.project') IS NULL ORDER BY seq DESC LIMIT 1`).get(`request:${message}`);
    const offer = row && JSON.parse(row.data);
    if (offer?.clues?.length && offer.text === text && offer.input?.topic === topic)
      this.save(project, offer.clues, { kind: "selection", message, text: text.slice(0, 160) });
  }
  manual(config, body) {
    const project = businessProjects(config).find((p) => p.id === body?.project);
    if (!project) throw bad("请选择已登记的业务项目");
    let source = { kind: "manual" };
    let text;
    if (body.sourceMessage) {
      if (typeof body.sourceMessage !== "string") throw bad("来源消息无效");
      const original = this.db.prepare(`SELECT id, text, project FROM messages WHERE id=? AND result IS NOT NULL
        AND rowid=(SELECT MIN(m.rowid) FROM messages m WHERE m.topic=messages.topic)`).get(body.sourceMessage);
      if (!original) throw bad("请选择已有话题的首条消息");
      text = original.text;
      source = { kind: "correction", message: original.id, text: text.slice(0, 160), previousProject: original.project };
    }
    const clues = routeClues(body.clues, text);
    if (!clues.length) throw bad("请填写一到三个具体业务词，每个词 2 至 40 字；纠正时请取自原消息");
    if (!source.message) return this.save(project, clues, source);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of this.list()) {
        if (entry.project === project.id || JSON.stringify(entry.clues) !== JSON.stringify(clues)) continue;
        const sources = entry.sources.filter((s) => s.message !== source.message);
        if (sources.length < entry.sources.length)
          this.gateway.record(`route-experience:${entry.id}`, sources.length ? { ...entry, sources } : null);
      }
      const saved = this.save(project, clues, source);
      this.db.exec("COMMIT");
      return saved;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  used(id, message, text) {
    const key = `route-experience:${id}`;
    const entry = this.gateway.read(key);
    if (entry) this.gateway.record(key, { ...entry, lastUse: { message, text: text.slice(0, 160), at: new Date().toISOString() } });
  }
  remove(id) {
    this.gateway.record(`route-experience:${id}`, null);
    return { removed: true };
  }
}
