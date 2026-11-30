import React, { useState } from "react";
import { Banner, Button, Input, Modal, Select } from "@douyinfe/semi-ui";

export function RouteExperiencePanel({ api, projects, entries, refresh, toast }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState([]);
  const [message, setMessage] = useState("");
  const [project, setProject] = useState("");
  const [terms, setTerms] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);
  const source = sources.find((s) => s.id === message);
  const name = (id) => projects.find((p) => p.id === id)?.name || id;

  async function toggle() {
    setError("");
    if (open) return setOpen(false);
    setBusy(true);
    try {
      setSources((await api("/route-experience-sources")).sources);
      setOpen(true);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/route-experiences", "POST", {
        project, clues: terms.split(/[,，、]/u).map((s) => s.trim()), ...(message && { sourceMessage: message }),
      });
      setOpen(false);
      setTerms("");
      setMessage("");
      setProject("");
      toast("已记住项目识别经验");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!removing || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`/route-experiences/${removing.id}`, "DELETE");
      setRemoving(null);
      toast("已删除项目识别经验");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  return <section className="sc-card">
    <div className="sc-card-head">
      <h2>项目识别经验（{entries.length}）</h2>
      <Button size="small" onClick={toggle} disabled={busy}>{open ? "收起" : "指定或纠正归属"}</Button>
    </div>
    {error && <Banner type="danger" description={error} closeIcon={null} />}
    {open && <form onSubmit={save} style={{ display: "grid", gap: 10 }}>
      <span id="route-experience-source">经验来源</span>
      <Select aria-labelledby="route-experience-source" filter value={message} onChange={(v) => { setMessage(v); setTerms(""); }}
        optionList={[{ value: "", label: "直接指定今后的归属" }, ...sources.map((s) => ({
          value: s.id, label: `${name(s.project)} · ${s.text.slice(0, 64)}`,
        }))]} />
      {source && <p className="sc-muted">原任务归属 {name(source.project)} · {source.text}</p>}
      <span id="route-experience-project">今后推荐的项目</span>
      <Select aria-labelledby="route-experience-project" placeholder="选择项目" value={project || undefined}
        onChange={setProject} optionList={projects.map((p) => ({ value: p.id, label: p.name }))} />
      <Input aria-label="识别线索" value={terms} onChange={setTerms}
        placeholder="同时出现的业务词，用逗号隔开，例如：口播，废片" />
      <div><Button theme="solid" htmlType="submit" loading={busy} disabled={!terms.trim() || !project}>保存经验</Button></div>
    </form>}
    {!entries.length && <p className="sc-muted">网关拿不准归属时，你选定项目后，原消息中可复用的业务线索会显示在这里。</p>}
    {entries.map((entry) => <article key={entry.id} style={{ borderTop: "1px solid var(--semi-color-border)", padding: "10px 0" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <strong>{entry.clues.join(" + ")} → {name(entry.project)}</strong>
        <Button size="small" type="danger" disabled={busy} onClick={() => setRemoving(entry)}>删除</Button>
      </div>
      {!projects.some((p) => p.id === entry.project && p.cwd === entry.cwd) && <p className="sc-muted">项目或目录已变更，这条经验已停用。</p>}
      <details>
        <summary>查看来源（{entry.sources.length}）</summary>
        {entry.sources.map((s) => <p key={s.message || "manual"}>
          {s.kind === "manual" ? "本人直接指定" :
            `${s.kind === "selection" ? "本人选定项目" : "本人纠正归属"} · ${s.text}`}
          {s.previousProject && <small> · 原任务归属 {name(s.previousProject)}</small>}
        </p>)}
      </details>
      <p className="sc-muted">{entry.lastUse ? `最近用于「${entry.lastUse.text}」 · ${new Date(entry.lastUse.at).toLocaleString()}` : "尚未用于新话题"}</p>
    </article>)}
    <Modal title="删除项目识别经验" visible={!!removing} onCancel={() => !busy && setRemoving(null)}
      onOk={remove} confirmLoading={busy} okType="danger" okText="确认删除" cancelText="取消">
      下次识别项目时，将跳过「{removing?.clues.join(" + ")}」的这条经验。
    </Modal>
  </section>;
}
