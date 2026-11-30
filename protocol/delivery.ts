// What the worker found when it looked at a ticket's own branch after a round: whether the work was committed, pushed
// and merged. The agent writes no part of this; the worker measures it and the hub only records the measurement.

/** How a rule wants its worktree work delivered: leave the branch, push and open a pull request, or merge into the base. */
export type DeliveryPolicy = "branch" | "pr" | "merge";
export const DELIVERY_POLICIES: DeliveryPolicy[] = ["branch", "pr", "merge"];

/** Where the work stands after one round: nothing to deliver, edits not committed, a branch not in the base, merged, or
 * an attempted push/merge that failed. */
export type DeliveryState = "clean" | "uncommitted" | "unmerged" | "merged" | "failed";
export const DELIVERY_STATES: DeliveryState[] = ["clean", "uncommitted", "unmerged", "merged", "failed"];

/** One round's delivery facts, measured from the ticket worktree rather than claimed by the agent. */
export type Delivery = {
  /** The rule's delivery choice when the round ran. */
  policy: DeliveryPolicy;
  /** The ticket branch, such as autoloop/T-000123. */
  branch: string;
  /** The branch the work has to reach, such as main. */
  base: string;
  /** Commits on the ticket branch that the base does not have. */
  commits: number;
  /** What the worker found and, when allowed, did. */
  state: DeliveryState;
  /** Whether the worker pushed the ticket branch to origin this round. */
  pushed?: boolean;
  /** A pull request or comparison page for the branch, when the remote has one. */
  link?: string;
  /** Why pushing or merging failed, for a state of failed. */
  error?: string;
};

const text = (value: unknown, limit: number) =>
  typeof value === "string" && value.trim() !== "" && [...value].length <= limit;
const optionalText = (value: unknown, limit: number) =>
  value === undefined || (typeof value === "string" && [...value].length <= limit);

/** A delivery fact as the protocol allows it: the hub applies this to what a worker hands in. */
export function deliveryProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "delivery 要是一个对象";
  const given = value as Record<string, unknown>;
  const allowed = ["policy", "branch", "base", "commits", "state", "pushed", "link", "error"];
  const unknown = Object.keys(given).find((name) => !allowed.includes(name));
  if (unknown) return `delivery 里有不认识的字段 ${unknown}`;
  if (!DELIVERY_POLICIES.includes(given.policy as DeliveryPolicy)) {
    return `delivery.policy 只能是 ${DELIVERY_POLICIES.join("、")}`;
  }
  if (!DELIVERY_STATES.includes(given.state as DeliveryState)) {
    return `delivery.state 只能是 ${DELIVERY_STATES.join("、")}`;
  }
  if (!text(given.branch, 300) || !text(given.base, 300)) return "delivery 要写明分支和要合入的分支";
  if (!Number.isSafeInteger(given.commits) || (given.commits as number) < 0) {
    return "delivery.commits 要是非负整数";
  }
  if (given.pushed !== undefined && typeof given.pushed !== "boolean") return "delivery.pushed 要是 true 或 false";
  if (!optionalText(given.link, 500)) return "delivery.link 最多 500 字";
  if (!optionalText(given.error, 500)) return "delivery.error 最多 500 字";
  return undefined;
}
