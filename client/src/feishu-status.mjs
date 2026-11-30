const privateLabels = {
  starting: "正在连接",
  listening: "监听中",
  paused: "等待引擎",
  error: "连接失败",
  external: "外部插件",
};

export function feishuCapabilities({ feishu, connected, restartRequired } = {}, state = {}) {
  const channelOnline = connected && state?.channels?.some(({ id, online }) => id === "feishu" && online);
  const notificationOnline = feishu?.notificationConfigured && !restartRequired && channelOnline;
  return {
    privateMessages: {
      title: "私聊接收",
      label: !feishu ? "检查中" : privateLabels[feishu.privateReceiverState] || (feishu.privateReceiverConfigured ? "待验证" : "未接入"),
      online: connected === true && feishu?.privateReceiverState === "listening",
    },
    notifications: {
      title: "卡片通知",
      label: !feishu
        ? "检查中"
        : !feishu.notificationConfigured
          ? "未配置"
          : !connected
            ? "引擎离线"
            : restartRequired
              ? "待重启"
              : notificationOnline
                ? "通道在线"
                : "等待通道连接",
      online: Boolean(notificationOnline),
    },
    groups: {
      title: "群聊采集",
      label: !feishu
        ? "检查中"
        : feishu.groupCount === null
          ? "读取失败"
          : !feishu.groupCount
            ? "未启用"
            : !connected
              ? "引擎离线"
              : `已配置 ${feishu.groupCount} 个群`,
    },
  };
}
