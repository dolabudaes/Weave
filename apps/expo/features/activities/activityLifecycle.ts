import type { Activity, ActivityFormData } from "./models";

type Lifecycle = Pick<Activity, "status"> & Partial<Pick<Activity, "ends_at">>;
type FollowUp = Lifecycle & Pick<Activity, "viewer_status" | "is_demo">;

export function activityStatus(activity: Lifecycle, now = Date.now()): Activity["status"] {
  if (activity.status === "cancelled" || activity.status === "ended") return activity.status;
  return activity.ends_at && Date.parse(activity.ends_at) <= now ? "ended" : activity.status;
}

export function canFollowUp(activity: FollowUp, now = Date.now()) {
  return !activity.is_demo && activityStatus(activity, now) === "ended"
    && (activity.viewer_status === "host" || activity.viewer_status === "joined");
}

export function followUpDraft(activity: Activity): Pick<ActivityFormData,
  "title" | "interest" | "location" | "description" | "duration_minutes" | "capacity" | "visibility" | "approval"> {
  const { title, interest, location, description, duration_minutes, capacity, visibility, approval } = activity;
  return { title, interest, location, description, duration_minutes, capacity, visibility, approval };
}

export function followUpPrompt(activity: Pick<Activity, "interest">) {
  return `I just attended an activity about ${activity.interest}. Help me come up with a low-pressure way to meet again.`;
}
