const fieldNames = new Map([
  ["runtime.capacity", "最大并发"],
  ["runtime.autoAcceptMinutes", "自动验收等待时间（分钟）"],
  ["rules.timezone", "规则时区"],
  ["rules.askFirst", "需要先询问的事项"],
]);

export function describeChange({ field, before, after }) {
  const label = fieldNames.get(field) || field;
  const value = (item) => item === undefined ? "未设置" : JSON.stringify(item);
  return { label, difference: `${value(before)} → ${value(after)}` };
}

export function proposalMessages(draft) {
  const lines = draft.changes.map((change) => {
    const { label, difference } = describeChange(change);
    return label + "：" + difference;
  });
  const text = [`AJinOS 配置建议：${draft.summary}`, ...lines].join("\n");
  // Keep every change visible, including one large string. Only the final message accepts a decision.
  const characters = Array.from(text);
  const parts = [];
  for (let start = 0; start < characters.length; start += 3000) {
    parts.push(characters.slice(start, start + 3000).join(""));
  }
  parts[parts.length - 1] += "\n请引用这条消息，回复「应用」或「放弃」。应用后如有待重启的设置，会同时重启引擎。";
  return parts;
}
