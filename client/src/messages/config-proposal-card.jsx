import React, { useState } from "react";
import { Banner, Button, Popconfirm } from "@douyinfe/semi-ui";
import { describeChange } from "../../config-proposal.mjs";

export function ConfigProposalCard({ proposal, developerMode, onReview }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function review(action) {
    setBusy(true);
    setError("");
    try {
      await onReview(proposal.id, action);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="queue-card attention">
      <summary>{proposal.summary}</summary>
      <dl className="sc-kv-grid">
        {proposal.changes.map((change, index) => {
          const { label, difference } = describeChange(change);
          return <div key={index}><dt>{label}</dt><dd>{difference}</dd></div>;
        })}
      </dl>
      {developerMode && (
        <details>
          <summary>查看原始差异</summary>
          <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(proposal.changes, null, 2)}</pre>
        </details>
      )}
      {proposal.stale && <p>配置已有更新，请放弃这条建议，再让助手按最新配置提交。</p>}
      {error && <Banner type="danger" description={error} closeIcon={null} />}
      <div className="wrap queue-actions">
        <Button disabled={busy} onClick={() => review("discard")}>放弃</Button>
        <Popconfirm title="应用这条配置建议？" onConfirm={() => review("apply")}>
          <Button theme="solid" disabled={busy || proposal.stale}>应用配置</Button>
        </Popconfirm>
      </div>
    </details>
  );
}
