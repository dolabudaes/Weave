import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { MotionSwitch } from "@/components/ui/MotionSwitch";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import type { ApiClient } from "@/services/api/client";
import { colors, radius, spacing } from "@/theme/tokens";

export type NoticeDestination = {
  kind: "activity" | "activity_requests" | "direct_chat" | "group_chat" | "introduction";
  id: number;
};

type Notice = {
  id: number;
  type: string;
  label: string;
  detail: string | null;
  destination: NoticeDestination | null;
  read_at: string | null;
  created_at: string;
};

type Inbox = { items: Notice[]; unread_count: number };
type Preferences = { reminders: boolean; messages: boolean; activity_updates: boolean };

const preferenceOptions = [
  ["reminders", "Activity reminders"],
  ["messages", "Direct and group messages"],
  ["activity_updates", "Activity updates and cancellations"],
] as const;

const empty: Inbox = { items: [], unread_count: 0 };

export function useNotificationInbox(api: ApiClient) {
  const [inbox, setInbox] = React.useState(empty);
  const [loading, setLoading] = React.useState(true);
  const [problem, setProblem] = React.useState("");
  const requestNumber = React.useRef(0);

  const refresh = React.useCallback(async () => {
    const number = ++requestNumber.current;
    try {
      const next = await api.request<Inbox>("/notifications/inbox");
      if (number !== requestNumber.current) return;
      setInbox(next);
      setProblem("");
    } catch (error) {
      if (number !== requestNumber.current) return;
      setInbox(empty);
      setProblem(error instanceof Error ? error.message : "Couldn’t load notifications.");
    } finally {
      if (number === requestNumber.current) setLoading(false);
    }
  }, [api]);

  useFocusEffect(React.useCallback(() => {
    let focused = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      await refresh();
      if (focused) timer = setTimeout(() => void poll(), 25_000);
    }
    void poll();
    return () => { focused = false; requestNumber.current++; clearTimeout(timer); };
  }, [refresh]));

  return { inbox, loading, problem, refresh };
}

function NotificationPreferences({ api }: { api: ApiClient }) {
  const [preferences, setPreferences] = React.useState<Preferences | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let current = true;
    setNotice("");
    void api.request<Preferences>("/notifications/preferences").then((next) => {
      if (current) setPreferences(next);
    }).catch((error) => {
      if (current) setNotice(error instanceof Error ? error.message : "Couldn’t load preferences.");
    });
    return () => { current = false; };
  }, [api, attempt]);

  async function update(key: keyof Preferences, value: boolean) {
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      const saved = await api.request<Preferences>("/notifications/preferences", {
        method: "PATCH", body: JSON.stringify({ [key]: value }),
      });
      setPreferences(saved);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t save your preference.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.preferences}>
      {preferences ? <>
        {preferenceOptions.map(([key, label]) => (
          <View key={key} style={styles.preference}>
            <Text variant="label" style={styles.itemName}>{label}</Text>
            <MotionSwitch accessibilityLabel={label} disabled={saving} value={preferences[key]} onValueChange={(value) => void update(key, value)} />
          </View>
        ))}
      </> : notice ? (
        <Button variant="secondary" onPress={() => setAttempt((previous) => previous + 1)}>Try again</Button>
      ) : <Text muted variant="small">Loading preferences…</Text>}
      {notice ? <View accessibilityLiveRegion="polite"><Text variant="small">{notice}</Text></View> : null}
    </View>
  );
}

export function NotificationInbox({ api, data, onOpen, openPreferences }: {
  api: ApiClient;
  data: ReturnType<typeof useNotificationInbox>;
  onOpen: (destination: NoticeDestination) => void;
  openPreferences: boolean;
}) {
  const { inbox, loading, problem, refresh } = data;
  const [showPreferences, setShowPreferences] = React.useState(openPreferences);
  const [updating, setUpdating] = React.useState(false);
  const [notice, setNotice] = React.useState("");

  React.useEffect(() => { if (openPreferences) setShowPreferences(true); }, [openPreferences]);

  async function update(item?: Notice) {
    if (updating) return;
    if (item?.read_at) {
      if (item.destination) onOpen(item.destination);
      return;
    }
    setUpdating(true);
    setNotice("");
    try {
      const path = item ? `/notifications/${item.id}/read` : "/notifications/read-all";
      await api.request(path, { method: "POST" });
      await refresh();
      if (item?.destination) onOpen(item.destination);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t update notifications.");
      await refresh();
    } finally {
      setUpdating(false);
    }
  }

  return (
    <View>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showPreferences }}
          onPress={() => setShowPreferences((shown) => !shown)}
          style={styles.settingsButton}
        >
          <Ionicons name="options-outline" size={20} color={colors.forest} />
          <Text variant="label" style={styles.actionText}>Preferences</Text>
        </Pressable>
        {inbox.unread_count ? (
          <Button variant="link" disabled={updating} onPress={() => void update()}>Mark all as read</Button>
        ) : null}
      </View>
      {showPreferences ? <NotificationPreferences api={api} /> : null}
      {notice ? <View style={styles.feedback} accessibilityLiveRegion="polite"><Text variant="small">{notice}</Text></View> : null}
      {loading ? <ScreenState kind="loading" /> : null}
      {!loading && problem ? <ScreenState kind="error" message={problem} actionLabel="Try again" onAction={() => void refresh()} /> : null}
      {!loading && !problem && !inbox.items.length ? <ScreenState kind="empty" title="No notifications yet" /> : null}
      {inbox.items.map((item) => {
        const unread = item.read_at === null;
        const clickable = unread || Boolean(item.destination);
        return (
          <Pressable key={item.id} disabled={!clickable || updating} accessibilityRole={clickable ? "button" : undefined}
            accessibilityLabel={[unread ? "Unread" : "Read", item.label, item.detail].filter(Boolean).join(". ")}
            onPress={() => void update(item)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <View style={styles.icon}>
              <Ionicons name={item.type.endsWith("message") ? "chatbubble-outline" : item.type.startsWith("activity_") ? "calendar-outline" : "people-outline"}
                color={colors.forest} size={21} />
            </View>
            <View style={styles.copy}>
              <Text variant="label">{item.label}</Text>
              {item.detail ? <Text muted variant="small" numberOfLines={2}>{item.detail}</Text> : null}
              <Text muted variant="small">{new Date(item.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</Text>
            </View>
            {unread ? <View style={styles.unreadDot} /> : null}
            {item.destination ? <Ionicons name="chevron-forward" size={17} color={colors.muted} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  settingsButton: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 44, paddingHorizontal: spacing.sm },
  actionText: { color: colors.forest },
  preferences: { backgroundColor: colors.surface, borderRadius: radius.md, marginVertical: spacing.sm, padding: spacing.md, gap: spacing.xs },
  preference: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  itemName: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: spacing.md, gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  copy: { flex: 1, gap: 3 },
  icon: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.soft, alignItems: "center", justifyContent: "center" },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  pressed: { opacity: 0.65 },
  feedback: { padding: spacing.sm },
});
