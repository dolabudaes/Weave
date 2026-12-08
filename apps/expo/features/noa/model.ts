import type { Activity } from "@/features/activities/models";

export type PlanFields = {
  title: string;
  topic: string;
  time_window: string;
  location: string;
  preferences: string;
  notes: string;
};

export type Plan = PlanFields & {
  id: number;
  search_days: number;
  status: "draft" | "active" | "paused" | "cancelled" | "completed";
  match_status: "draft" | "waiting" | "candidates" | "paused" | "cancelled" | "completed" | "expired";
  created_at: string;
  expires_at: string | null;
};

export type ActivityDraft = {
  title?: string;
  interest?: string;
  location?: string;
  description?: string;
  starts_at?: string;
  start_date?: string;
  mode?: "in_person" | "online";
};

export type ActivityRecommendation = Pick<Activity, "id" | "title" | "starts_at" | "time_zone" | "location" | "status" | "approval" | "viewer_status" | "is_demo">;

export type PlanAction = "confirm" | "pause" | "resume" | "complete" | "cancel";
type PlanControl = PlanAction | "edit";
type PlanState = Pick<Plan, "status" | "match_status" | "expires_at">;

const controls: Record<Plan["status"], PlanControl[]> = {
  draft: ["confirm", "edit", "cancel"],
  active: ["edit", "pause", "complete", "cancel"],
  paused: ["resume", "edit", "complete", "cancel"],
  cancelled: [],
  completed: [],
};

const statusNames: Record<Plan["match_status"], string> = {
  draft: "Draft",
  waiting: "Looking for people",
  candidates: "Introductions ready",
  paused: "Paused",
  cancelled: "Cancelled",
  completed: "Ended",
  expired: "Expired",
};

function hasExpired(plan: PlanState) {
  return plan.match_status === "expired" ||
    (plan.status === "active" && plan.expires_at !== null && Date.parse(plan.expires_at) <= Date.now());
}

export function planControls(plan: PlanState): PlanControl[] {
  return hasExpired(plan) ? [] : controls[plan.status];
}

export function planStatus(plan: PlanState) {
  return hasExpired(plan) ? statusNames.expired : statusNames[plan.match_status];
}

export function updateItems<T extends { id: number }>(items: T[], updated: T): T[] {
  if (items.some((item) => item.id === updated.id)) {
    return items.map((item) => item.id === updated.id ? updated : item);
  }
  return [updated, ...items];
}

export const MEMORY_KINDS = {
  identity: "Identity",
  interests: "Interests",
  preferences: "Preferences",
  availability: "Availability",
  current_plans: "Current plans",
  social_history: "Social history",
  feedback: "Feedback",
};

export type MemoryKind = keyof typeof MEMORY_KINDS;
export type Memory = {
  id: number;
  kind: MemoryKind;
  value: string;
  status: "suggested" | "confirmed";
  source: string;
  updated_at: string;
};

export type IntroductionPreferences = {
  enabled: boolean;
  topics: string[];
  activities: string[];
  availability: string;
  location: string;
  circle: string;
};

export function errorCopy(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function isOffline(message: string) {
  return message.includes("Check your connection");
}
