import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { useSharedPhotoSource } from "@/components/motion/SharedPhoto";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { EditorialMedia } from "@/features/editorial/EditorialMedia";
import { IconButton, typeStyles } from "@/features/noa/Editorial";
import { ApiError } from "@/services/api/client";
import { colors, mediaRatios, radius, spacing } from "@/theme/tokens";
import { ActivityAvatar, ActivityCover, ActivityMeta, ActivityShare, useActivityExpiry, useActivityPhoto } from "./ActivityUI";
import { activeActivity, activityError, activityJoinLabel, activityPersonName, activityStateLabel, activityWhen, type Activity } from "./models";

export function ActivityCard({ activity, onChange, variant = "default" }: {
  activity: Activity;
  onChange?: (activity: Activity) => void;
  variant?: "default" | "compact";
}) {
  const { api } = useSession();
  const router = useRouter();
  const animateLayout = useLayoutMotion();
  const instance = useId();
  const [latest, setLatest] = useState(activity);
  const [busy, setBusy] = useState<"join" | "save">();
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const visible = unavailable ? undefined : latest;
  useActivityExpiry(visible?.ends_at);
  const photo = useActivityPhoto(visible);
  const photoKey = `weave-activity-${latest.id}-${instance}`;
  const shared = useSharedPhotoSource({
    id: photoKey,
    imageSource: visible?.visibility === "public" && !visible.cover_url ? photo.source : undefined,
  });
  const label = activityStateLabel(latest);
  const joinLabel = activityJoinLabel(latest);
  const spots = latest.remaining === 1 ? "1 spot left" : latest.remaining > 0 ? `${latest.remaining} spots left` : "No spots left";
  useEffect(() => {
    setLatest(activity);
    setUnavailable(false);
  }, [activity]);

  function open() {
    const id = String(latest.id);
    shared.open(() => router.push({ pathname: "/activity/[id]", params: { id, photoKey } }));
  }

  async function act(action: "join" | "save") {
    if (inFlight.current || unavailable) return;
    inFlight.current = true;
    setBusy(action);
    setError("");
    try {
      const operation = action === "save" && latest.saved ? "unsave" : action;
      const next = await api.request<Activity>(`/activities/${latest.id}/${operation}`, { method: "POST" });
      animateLayout();
      const updated = { ...next, recommendation_reason: next.recommendation_reason ?? latest.recommendation_reason };
      setLatest(updated);
      onChange?.(updated);
      tactileFeedback("success");
    } catch (failure) {
      setError(activityError(failure, "Couldn’t update this activity. Try again."));
      if (failure instanceof ApiError && [403, 404, 410].includes(failure.status)) {
        setUnavailable(true);
      } else if (failure instanceof ApiError && failure.status === 409) {
        try {
          const next = await api.request<Activity>(`/activities/${latest.id}`);
          const updated = { ...next, recommendation_reason: next.recommendation_reason ?? latest.recommendation_reason };
          setLatest(updated);
          onChange?.(updated);
        } catch (reloadError) {
          if (reloadError instanceof ApiError && [403, 404, 410].includes(reloadError.status)) setUnavailable(true);
        }
      }
    } finally {
      inFlight.current = false;
      setBusy(undefined);
    }
  }

  if (unavailable) return <View style={styles.unavailable}>
    <Text accessibilityRole="alert" muted>This activity is no longer available.</Text>
  </View>;

  const directlyJoin = Boolean(joinLabel);
  const compact = variant === "compact";
  const attendees = compact ? [] : latest.participants.filter((person) => person.id !== latest.host.id).slice(0, 3);

  return <View style={styles.card}>
    <Pressable accessibilityLabel={`Open activity ${latest.title}`} accessibilityRole="button" onPress={open} style={({ pressed }) => pressed && styles.pressed}>
      <View ref={shared.ref} collapsable={false}>
        {photo.source ? <EditorialMedia source={photo.source} onError={photo.onError} ratio={mediaRatios.activity} />
          : <ActivityCover style={styles.photo} />}
      </View>
      <View style={styles.body}>
        {!compact || label ? <View style={styles.top}>
          <Text variant="label" numberOfLines={1} style={styles.interest}>{latest.interest}</Text>
          {label ? <Text variant="small" style={styles.state}>{label}</Text> : null}
        </View> : null}
        <Text variant={compact ? "heading" : "title"} numberOfLines={2}>{latest.title}</Text>
        {latest.is_demo ? <Text variant="small" style={styles.interest}>Demo</Text> : null}
        {variant === "default" && latest.recommendation_reason ? <Text variant="small" muted numberOfLines={1}>{latest.recommendation_reason}</Text> : null}
        <ActivityMeta icon="time-outline">{activityWhen(latest.starts_at, latest.time_zone)}</ActivityMeta>
        <ActivityMeta icon="location-outline">{latest.location}</ActivityMeta>
        {!compact && latest.description ? <Text variant="small" muted numberOfLines={2}>{latest.description}</Text> : null}
      </View>
    </Pressable>
    <View style={styles.summary}>
      <ActivityAvatar person={latest.host} size={26} />
      <Text style={styles.host} variant="small" muted numberOfLines={1}>{activityPersonName(latest.host)}</Text>
      {attendees.length ? <View style={styles.faces}>
        {attendees.map((person, index) => <View key={person.id} style={[styles.face, index > 0 && styles.overlap]}>
          <ActivityAvatar person={person} size={23} />
        </View>)}
      </View> : null}
      <View style={styles.capacity}>
        <Text variant="small" muted>{latest.joined_count}/{latest.capacity} {label === "Ended" ? "attended" : label === "Cancelled" ? "joined" : "going"}</Text>
        {!compact && activeActivity(latest) ? <Text variant="small" muted>{spots}</Text> : null}
      </View>
    </View>
    {!compact || directlyJoin ? <View style={styles.actions}>
      <Button disabled={Boolean(busy)} loading={busy === "join"} onPress={directlyJoin ? () => void act("join") : open}
        style={!compact && styles.mainAction} variant={directlyJoin ? "primary" : "secondary"}>{directlyJoin ? joinLabel : "View activity"}</Button>
      {!compact ? <>
        <IconButton icon={latest.saved ? "bookmark" : "bookmark-outline"} label={latest.saved ? "Remove from saved" : "Save activity"} disabled={Boolean(busy)} onPress={() => void act("save")} />
        <ActivityShare activity={latest} />
      </> : null}
    </View> : null}
    {error ? <Text accessibilityRole="alert" style={[typeStyles.error, styles.error]}>{error}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.paper, borderRadius: radius.xl, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, overflow: "hidden" },
  photo: { aspectRatio: mediaRatios.activity },
  body: { gap: spacing.xs, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm },
  top: { gap: spacing.sm, flexDirection: "row", alignItems: "center" },
  interest: { color: colors.forest, flex: 1, minWidth: 0 },
  state: { color: colors.forest, backgroundColor: colors.mist, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.pill },
  summary: { paddingHorizontal: spacing.lg, flexDirection: "row", gap: spacing.sm, alignItems: "center", paddingBottom: spacing.sm },
  host: { flex: 1, minWidth: 0 },
  faces: { flexDirection: "row", alignItems: "center" },
  face: { borderRadius: radius.pill, borderWidth: 2, borderColor: colors.paper },
  overlap: { marginLeft: -9 },
  capacity: { alignItems: "flex-end" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  mainAction: { flexGrow: 1 },
  error: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  pressed: { opacity: 0.82 },
  unavailable: { padding: spacing.lg },
});
