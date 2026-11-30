import React from "react";
import { Banner, TabPane, Tabs } from "@douyinfe/semi-ui";
import {
  IconChevronDown,
  IconClock,
  IconCode,
  IconComment,
  IconFolder,
  IconServer,
  IconList,
  IconSetting,
  IconTerminal,
} from "@douyinfe/semi-icons";
import { GatewayPanel } from "./gateway-panel.jsx";
import { MemoryPanel } from "./memory-panel.jsx";
import { RulesPanel } from "./rules-panel.jsx";
import { ConnectionsPanel } from "./connections-panel.jsx";
import { FeishuPanel } from "./feishu-panel.jsx";
import { RuntimePanel } from "./runtime-panel.jsx";
import { AgentsPanel } from "./agents-panel.jsx";
import { LogsPanel } from "./logs-panel.jsx";
import { AdvancedPanel } from "./advanced-panel.jsx";

const PANELS = [
  { id: "agents", label: "执行器", icon: IconServer },
  { id: "projects", label: "项目管理", icon: IconFolder },
  { id: "memory", label: "长期记忆", icon: IconList },
  { id: "rules", label: "事件规则", icon: IconList },
  { id: "schedules", label: "定时任务", icon: IconClock },
  { id: "feishu", label: "消息渠道", icon: IconComment },
  { id: "runtime", label: "系统配置", icon: IconSetting },
  { id: "logs", label: "引擎日志", icon: IconTerminal },
  { id: "json", label: "高级 JSON", icon: IconCode },
];

export function SettingsCenter({
  section,
  developerMode,
  onDeveloperModeChange,
  onSelectSection,
  config,
  snapshot,
  state,
  api,
  toast,
  onSaveConfig,
  onSavedConfig,
  onImportExecutor,
  onSaveProject,
  onRequestEngineRestart,
  onRestartRequired,
  onEditingChange,
  projectSpace,
  onOpenTicket,
}) {
  const [showNav, setShowNav] = React.useState(false);
  const hiddenTool = ["logs", "json"].includes(section) && !developerMode;
  React.useEffect(() => {
    if (hiddenTool) window.location.replace("#settings/runtime");
  }, [hiddenTool]);
  const active = hiddenTool ? "runtime" : section || "projects";
  const navActive = active.split("/")[0];

  return (
    <div className={`sc-shell admin-settings ${active === "feishu" ? "sc-channel-shell" : ""}`} data-nav-open={showNav}>
      <button className="sc-menu-toggle" aria-expanded={showNav} onClick={() => setShowNav(!showNav)}>
        管理中心导航 <IconChevronDown size="small" aria-hidden="true" />
      </button>
      <nav className="sc-nav" aria-label="管理中心导航">
        {PANELS.filter(({ id }) => developerMode || !["logs", "json"].includes(id)).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={`sc-nav-item ${navActive === id ? "active" : ""}`}
                data-settings-section={id}
                aria-current={navActive === id ? "page" : undefined}
                onClick={() => { setShowNav(false); onSelectSection(id); }}
              >
                <Icon size="small" aria-hidden="true" />
                <span>{label}</span>
              </button>
        ))}
      </nav>

      <section className={`sc-main ${active === "logs" ? "sc-main-full" : ""} ${active === "projects" ? "sc-project-main" : ""}`} aria-label="管理中心内容">
        {!snapshot.connected && (
          <Banner
            type="warning"
            description={`中台暂未连接，以下保留最后一次同步状态。${snapshot.error || ""}`}
            closeIcon={null}
          />
        )}
        {active === "projects" && projectSpace}
        {active === "memory" && (
          <MemoryPanel config={config} api={api} toast={toast} onOpenTicket={onOpenTicket} />
        )}
        {(active === "rules" || active === "schedules") && (
          <RulesPanel
            key={active}
            scheduled={active === "schedules"}
            config={config}
            state={state}
            api={api}
            toast={toast}
            onSaveConfig={onSaveConfig}
            onEditingChange={onEditingChange}
          />
        )}
        {active === "feishu/advanced" && (
          <ConnectionsPanel
            onBack={() => onSelectSection("feishu")}
            config={config}
            state={state}
            api={api}
            toast={toast}
            onSaveConfig={onSaveConfig}
            onSaveProject={onSaveProject}
            onRestartRequired={onRestartRequired}
            onEditingChange={onEditingChange}
          />
        )}
        {active === "feishu" && (
          <FeishuPanel api={api} toast={toast} snapshot={snapshot} config={config} onOpenAdvanced={() => onSelectSection("feishu/advanced")} onSavedConfig={onSavedConfig} onRestartRequired={onRestartRequired}
            onRequestEngineRestart={onRequestEngineRestart} onEditingChange={onEditingChange} />
        )}
        {active === "runtime" && (
          <RuntimePanel
            developerMode={developerMode}
            onDeveloperModeChange={onDeveloperModeChange}
            config={config}
            snapshot={snapshot}
            api={api}
            toast={toast}
            onSaveConfig={onSaveConfig}
            onEditingChange={onEditingChange}
          />
        )}
        {navActive === "agents" && (
          <div className="sc-container">
            <header className="sc-header">
              <h1>执行器</h1>
            </header>
            <Tabs type="line" activeKey={active} onChange={onSelectSection} keepDOM={false}>
              <TabPane tab="执行配置" itemKey="agents">
                <AgentsPanel
                  config={config}
                  api={api}
                  onSavedConfig={onSavedConfig}
                  onSaveConfig={onSaveConfig}
                  onImportExecutor={onImportExecutor}
                  onEditingChange={onEditingChange}
                />
              </TabPane>
              <TabPane tab="项目识别" itemKey="agents/gateway">
                <GatewayPanel config={config} onSaveConfig={onSaveConfig} onEditingChange={onEditingChange} />
              </TabPane>
            </Tabs>
          </div>
        )}
        {active === "logs" && <LogsPanel api={api} />}
        {active === "json" && (
          <AdvancedPanel
            config={config}
            onSaveConfig={onSaveConfig}
            onEditingChange={onEditingChange}
          />
        )}
      </section>
    </div>
  );
}
