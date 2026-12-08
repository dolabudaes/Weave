import type { ApiClient } from "@/services/api/client";
import { activityStatus } from "./activityLifecycle";

export type ActivityPerson = {
  id: number;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  is_demo?: boolean;
};

export type ActivityFormData = {
  title: string;
  interest: string;
  starts_at: string;
  location: string;
  description: string;
  capacity: number;
  visibility: "public" | "connections";
  approval: "instant" | "request";
  origin: "manual" | "noa";
  duration_minutes: number;
  time_zone?: string | null;
};

export type Activity = ActivityFormData & {
  id: number;
  ends_at: string;
  status: "open" | "full" | "ended" | "cancelled";
  cover_url: string | null;
  cover_review?: "pending" | "approved" | "rejected" | null;
  host: ActivityPerson;
  participants: ActivityPerson[];
  joined_count: number;
  remaining: number;
  viewer_status: "host" | "joined" | "pending" | "none" | "declined";
  saved: boolean;
  requests?: ActivityPerson[];
  is_demo?: boolean;
  recommendation_reason?: string;
};

export type ActivityMessage = {
  id: number;
  sender: ActivityPerson;
  text: string;
  created_at: string;
};

export type ActivityScope = "discover" | "upcoming" | "hosting" | "past" | "saved";
type ActivityFilters = { scope?: ActivityScope; interest?: string; q?: string; limit?: number };

export function listActivities(api: ApiClient, { scope, interest, q, limit }: ActivityFilters = {}) {
  const query = new URLSearchParams();
  if (scope) query.set("scope", scope);
  if (interest?.trim()) query.set("interest", interest.trim());
  if (q?.trim()) query.set("q", q.trim());
  if (limit) query.set("limit", String(limit));
  const search = query.toString();
  return api.request<Activity[]>(search ? `/activities?${search}` : "/activities");
}

export function activityIdParam(value: unknown) {
  return typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? value : undefined;
}

export function activityHref(id: string | number) {
  return { pathname: "/activity/[id]" as const, params: { id: String(id) } };
}

export function activeActivity(activity: Pick<Activity, "status" | "ends_at">) {
  const status = activityStatus(activity);
  return status === "open" || status === "full";
}

export function activityJoinLabel(activity: Pick<Activity, "status" | "ends_at" | "approval" | "viewer_status">) {
  if (activityStatus(activity) !== "open" || activity.viewer_status !== "none") return undefined;
  return activity.approval === "instant" ? "Join activity" : "Request to join";
}

export function activityStateLabel(activity: Pick<Activity, "status" | "viewer_status" | "approval"> & Partial<Pick<Activity, "ends_at">>) {
  const status = activityStatus(activity);
  if (status === "cancelled") return "Cancelled";
  if (status === "ended") return "Ended";
  if (activity.viewer_status === "host") return "Hosting";
  if (activity.viewer_status === "joined") return "Joined";
  if (activity.viewer_status === "pending") return "Request pending";
  if (activity.viewer_status === "declined") return "Request declined";
  if (status === "full") return "Full";
  if (activity.approval === "request") return "Host approval";
  return undefined;
}

export function activityPersonName(person: ActivityPerson) {
  return person.display_name || person.username;
}

const dateOptions = { weekday: "short", month: "short", day: "numeric" } as const;
const timeOptions = { hour: "numeric", minute: "2-digit" } as const;

function activityFormatters(timeZone?: string | null) {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = timeZone && timeZone !== local ? timeZone : undefined;
  try {
    return {
      date: new Intl.DateTimeFormat(undefined, { ...dateOptions, timeZone: zone }),
      time: new Intl.DateTimeFormat(undefined, { ...timeOptions, timeZone: zone, timeZoneName: zone ? "short" : undefined }),
    };
  } catch {
    return {
      date: new Intl.DateTimeFormat(undefined, dateOptions),
      time: new Intl.DateTimeFormat(undefined, timeOptions),
    };
  }
}

export function activityWhen(value: string, timeZone?: string | null) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date to be confirmed";
  const format = activityFormatters(timeZone);
  return `${format.date.format(date)} · ${format.time.format(date)}`;
}

export function activityTimeRange(start: string, end: string, timeZone?: string | null) {
  const detail = activityWhen(start, timeZone);
  const from = new Date(start);
  const to = new Date(end);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return detail;
  const format = activityFormatters(timeZone);
  const last = format.date.format(from) === format.date.format(to) ? format.time.format(to) : activityWhen(end, timeZone);
  return `${detail} – ${last}`;
}

export function activityDateInput(value: Date) {
  if (!Number.isFinite(value.getTime())) return { date: "", time: "" };
  const pad = (number: number) => String(number).padStart(2, "0");
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`,
  };
}

export function parseActivityDate(date: string, time: string) {
  date = date.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  time = time.trim().replace(/^(\d{2})(\d{2})$/, "$1:$2");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return undefined;
  const value = new Date(`${date}T${time}:00`);
  const roundTrip = activityDateInput(value);
  return roundTrip.date === date && roundTrip.time === time ? value : undefined;
}

export function activityError(failure: unknown, fallback: string) {
  return failure instanceof Error ? failure.message : fallback;
}
