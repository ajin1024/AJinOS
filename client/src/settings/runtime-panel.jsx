import React, { useEffect, useState } from "react";
import { Banner, Button, Input, InputNumber, Modal, Switch, TextArea } from "@douyinfe/semi-ui";
import { parseList } from "../studio-helpers.mjs";

export function RuntimePanel({ config, snapshot, api, toast, onSaveConfig, onEditingChange, developerMode, onDeveloperModeChange }) {
  const initialTz = config.rules?.timezone || "Asia/Shanghai";
  const initialCapacity = config.runtime?.capacity ?? 2;
  const initialAutoAccept = config.runtime?.autoAcceptMinutes ?? 0;
  const initialAskFirst = (config.rules?.askFirst || []).join("\n");

  const [timezone, setTimezone] = useState(initialTz);
  const [capacity, setCapacity] = useState(initialCapacity);
  const [autoAcceptMinutes, setAutoAcceptMinutes] = useState(initialAutoAccept);
  const [askFirst, setAskFirst] = useState(initialAskFirst);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [resetModal, setResetModal] = useState(false);
  const [keepProjects, setKeepProjects] = useState(true);
  const [resetBusy, setResetBusy] = useState(false);

  const dirty =
    timezone !== initialTz ||
    Number(capacity) !== Number(initialCapacity) ||
    Number(autoAcceptMinutes || 0) !== Number(initialAutoAccept) ||
    askFirst !== initialAskFirst;

  useEffect(() => {
    onEditingChange?.(dirty);
    return () => onEditingChange?.(false);
  }, [dirty, onEditingChange]);

  async function saveGlobal() {
    setSaving(true);
    setError("");
    try {
      const next = structuredClone(config);
      next.runtime.capacity = Number(capacity);
      next.runtime.autoAcceptMinutes = Number(autoAcceptMinutes || 0);
      next.rules.timezone = timezone.trim();
      next.rules.askFirst = parseList(askFirst);
      await onSaveConfig(next);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function runManualReset() {
    if (!api) return;
    setResetBusy(true);
    try {
      const res = await api("/reset", "POST", { confirm: true, keepProjects });
      setResetModal(false);
      toast?.(res?.message || "已完成重新初始化，旧数据已备份");
    } catch (e) {
      toast?.(e.message || "重新初始化失败", true);
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div className="sc-container sc-runtime">
      <header className="sc-header">
        <h1>系统配置</h1>
      </header>

      {snapshot.restartRequired && (
        <Banner type="warning" description="部分配置将在重启引擎后生效。点击左侧引擎图标可重启自管引擎。" closeIcon={null} />
      )}

      <section className="sc-card">
        <div className="sc-card-head">
          <div>
            <h2>全局运行参数</h2>
            <p className="sc-muted">规则时区和先询问事项保存后生效。修改并发容量后，请重启自管引擎。</p>
          </div>
          <div className="sc-header-actions">
            {dirty && (
              <Button
                disabled={saving}
                onClick={() => {
                  setTimezone(initialTz);
                  setCapacity(initialCapacity);
                  setAutoAcceptMinutes(initialAutoAccept);
                  setAskFirst(initialAskFirst);
                  setError("");
                }}
              >
                还原
              </Button>
            )}
            <Button theme="solid" loading={saving} disabled={!dirty} onClick={saveGlobal}>
              保存全局配置
            </Button>
          </div>
        </div>

        {error && <Banner type="danger" description={error} closeIcon={null} />}

        <div className="sc-grid-2">
          <div>
            <label htmlFor="runtime-timezone" style={{ display: "block", fontSize: 13, fontWeight: 560, marginBottom: 6 }}>
              规则时区
            </label>
            <Input id="runtime-timezone" name="timezone" value={timezone} onChange={setTimezone} />
          </div>
          <div>
            <label htmlFor="runtime-capacity" style={{ display: "block", fontSize: 13, fontWeight: 560, marginBottom: 6 }}>
              本机 Worker 并发容量
            </label>
            <InputNumber
              id="runtime-capacity"
              name="capacity"
              min={1}
              max={64}
              value={capacity}
              onChange={(val) => setCapacity(val)}
              style={{ width: "100%" }}
            />
          </div>
        </div>

        <div>
          <label htmlFor="runtime-auto-accept" style={{ display: "block", fontSize: 13, fontWeight: 560, marginBottom: 6 }}>
            待验收超时自动关闭（分钟）
          </label>
          <InputNumber
            id="runtime-auto-accept"
            name="autoAcceptMinutes"
            min={0}
            max={10080}
            value={autoAcceptMinutes}
            onChange={(val) => setAutoAcceptMinutes(val ?? 0)}
            style={{ width: "100%", maxWidth: 260 }}
          />
          <p className="sc-muted" style={{ marginTop: 6, fontSize: 12 }}>
            设为 0 表示关闭；仅对「待验收」任务生效，超过设定分钟未答复将自动验收关闭并留痕，不误关提问或受阻任务。
          </p>
        </div>

        <div>
          <label htmlFor="runtime-ask-first" style={{ display: "block", fontSize: 13, fontWeight: 560, marginBottom: 6 }}>
            需要先询问的事项（每行一项）
          </label>
          <TextArea
            id="runtime-ask-first"
            name="askFirst"
            rows={4}
            value={askFirst}
            onChange={setAskFirst}
            placeholder="例如：删数据、停服、花钱、对外发消息"
          />
        </div>
      </section>

      <section className="sc-card">
        <div className="sc-card-head">
          <div>
            <h2 id="developer-mode-label">开发者模式</h2>
            <p className="sc-muted">显示「引擎日志」和「高级 JSON」，并可在待处理的配置建议中查看原始差异。</p>
          </div>
          <Switch checked={developerMode} onChange={onDeveloperModeChange} aria-labelledby="developer-mode-label" />
        </div>
      </section>

      <section className="sc-card">
        <h2>本机信息</h2>
        <dl className="sc-kv-grid">
          <div>
            <dt>引擎进程</dt>
            <dd>{snapshot.enginePid ?? "外部或未启动"}</dd>
          </div>
          <div>
            <dt>中台地址</dt>
            <dd>
              <code>{snapshot.hub || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>数据目录</dt>
            <dd>
              <code>{snapshot.home || "—"}</code>
            </dd>
          </div>
        </dl>
      </section>

      <section className="sc-card">
        <div className="sc-card-head">
          <div>
            <h2>数据维护</h2>
            <p className="sc-muted">
              重新初始化会清理历史数据。确认后，系统会先备份当前配置和数据库。
            </p>
          </div>
          <Button type="danger" onClick={() => setResetModal(true)}>
            重新初始化
          </Button>
        </div>
      </section>

      <Modal
        title="确认重新初始化"
        visible={resetModal}
        onOk={runManualReset}
        onCancel={() => !resetBusy && setResetModal(false)}
        okText="备份并初始化"
        cancelText="取消"
        okType="danger"
        confirmLoading={resetBusy}
      >
        <p className="sc-muted" style={{ marginBottom: 12 }}>
          会清空历史任务、旧话题、缓存卡片和工作目录；现有配置和数据库会先完整备份到数据目录的{" "}
          <code>backup-reset-*</code> 文件夹。
        </p>
        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13 }}>
          <input
            type="checkbox"
            checked={keepProjects}
            onChange={(e) => setKeepProjects(e.target.checked)}
          />
          <span>保留已登记的项目与执行器（仅清理历史脏数据）</span>
        </label>
      </Modal>
    </div>
  );
}
