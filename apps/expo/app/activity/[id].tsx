import { useCallback, useEffect, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { tactileFeedback } from "@/components/motion/haptics";
import { Reveal } from "@/components/motion/Reveal";
import { SharedPhotoTarget, useSharedPhotoBack, useSharedPhotoPreview } from "@/components/motion/SharedPhoto";
import { useAppActive, useLayoutMotion, useReducedMotion } from "@/components/motion/useMotion";
import { PostComposerSheet } from "@/components/social/PostComposerSheet";
import { SafetySheet } from "@/components/social/SafetySheet";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { ActivityDiscussion } from "@/features/activities/ActivityDiscussion";
import { ActivityStayInTouch } from "@/features/activities/ActivityFollowUp";
import { ActivityInvite } from "@/features/activities/ActivityInvite";
import { ActivityAvatar, ActivityCover, ActivityMeta, ActivityShare, useActivityExpiry, useActivityPhoto } from "@/features/activities/ActivityUI";
import { activityStatus, canFollowUp, followUpPrompt } from "@/features/activities/activityLifecycle";
import { activeActivity, activityError, activityIdParam, activityJoinLabel, activityPersonName, activityStateLabel, activityTimeRange, type Activity, type ActivityPerson } from "@/features/activities/models";
import { useSession } from "@/features/auth/session";
import { IconButton, typeStyles } from "@/features/noa/Editorial";
import { ApiError } from "@/services/api/client";
import { editorialPhotos, interestRouteId } from "@/theme/editorialPhotography";
import { colors, mediaRatios, radius, spacing } from "@/theme/tokens";

type Review = "leave" | "cancel";
type DetailParams = { id: string; photoKey?: string; discussion?: string; requests?: string };
type Overlay = Review | "discussion" | "invite" | "report" | "stay" | "moment" | { remove: ActivityPerson };

export default function ActivityDetailScreen() {
  const { id, photoKey, discussion, requests } = useLocalSearchParams<DetailParams>();
  const { user } = useSession();
  if (typeof id === "string" && Object.values(editorialPhotos).some((photo) => photo.id === id)) {
    return <Redirect href={{ pathname: "/interest/[id]", params: { id, ...(photoKey ? { photoKey } : {}) } }} />;
  }
  if (typeof id === "string" && photoKey === `activity-${id}`) {
    return <Redirect href={{ pathname: "/plans", params: { id, photoKey } }} />;
  }
  return <ActivityDetail key={`${id}-${user?.id ?? "guest"}`} id={activityIdParam(id) ?? ""} photoKey={photoKey} discussion={discussion} requests={requests} />;
}

function ActivityDetail({ id, photoKey, discussion, requests }: DetailParams) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const appActive = useAppActive();
  const photoBack = useSharedPhotoBack(reduced ? undefined : photoKey);
  const preview = useSharedPhotoPreview(reduced ? undefined : photoKey);
  const [transitionPhoto, setTransitionPhoto] = useState(preview);
  const animateLayout = useLayoutMotion();
  const { api, loading, session, startupError, user } = useSession();
  const [activity, setActivity] = useState<Activity>();
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const revision = useRef(0);
  const loadInFlight = useRef<number | null>(null);
  const inFlight = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const sectionOffset = useRef<number | null>(null);
  const coverHeight = useRef<number | null>(null);
  const openedDiscussion = useRef(false);
  const openedRequests = useRef(false);
  const enabledPhoto = Boolean(activity || (!loadError && transitionPhoto));
  const photo = useActivityPhoto(activity, transitionPhoto);
  const viewerId = user?.id;
  const ready = Boolean(session && user?.profile?.onboarding_completed && viewerId);
  useActivityExpiry(activity?.ends_at);
  const dismissNotice = useCallback(() => setNotice(""), []);

  const clearAccess = useCallback(() => {
    setActivity(undefined);
    setTransitionPhoto(undefined);
    setOverlay(null);
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!id || !ready || inFlight.current || quiet && loadInFlight.current !== null) return;
    const request = ++revision.current;
    loadInFlight.current = request;
    if (!quiet) setRefreshing(true);
    try {
      const next = await api.request<Activity>(`/activities/${id}`);
      if (revision.current !== request) return;
      setActivity(next);
      setLoadError("");
    } catch (failure) {
      if (revision.current !== request) return;
      if (failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status)) clearAccess();
      setTransitionPhoto(undefined);
      setLoadError(activityError(failure, "Couldn’t load this activity."));
    } finally {
      if (loadInFlight.current === request) loadInFlight.current = null;
      if (revision.current === request) setRefreshing(false);
    }
  }, [api, clearAccess, id, ready, viewerId]);

  useFocusEffect(useCallback(() => {
    if (!appActive) return;
    void load(true);
    const timer = setInterval(() => void load(true), 15000);
    return () => {
      revision.current += 1;
      loadInFlight.current = null;
      clearInterval(timer);
    };
  }, [appActive, load]));

  useEffect(() => {
    if (!transitionPhoto) return;
    const timer = setTimeout(() => setTransitionPhoto(undefined), 900);
    return () => clearTimeout(timer);
  }, [transitionPhoto]);

  const status = activity ? activityStateLabel(activity) : undefined;
  const ended = activity ? activityStatus(activity) === "ended" : false;
  const active = Boolean(activity && activeActivity(activity));
  const host = activity?.viewer_status === "host";
  const member = host || activity?.viewer_status === "joined";
  const requested = activity?.viewer_status === "pending";
  const followUp = Boolean(activity && canFollowUp(activity));
  const joinLabel = activity && !loadError ? activityJoinLabel(activity) : undefined;
  const participants = activity?.participants.filter((person) => person.id !== activity.host.id) ?? [];
  const removal = overlay && typeof overlay === "object" ? overlay.remove : undefined;
  const confirm = overlay === "leave" || overlay === "cancel" || Boolean(removal);
  const canConfirm = removal ? host && participants.some(({ id }) => id === removal.id)
    : overlay === "cancel" ? active && host : overlay === "leave" && active && (member || requested);
  const detailTitle = removal ? `Remove ${activityPersonName(removal)}` : overlay === "cancel" ? "Cancel activity" : requested ? "Withdraw request" : "Leave activity";

  useEffect(() => {
    if (discussion !== "1") { openedDiscussion.current = false; return; }
    if (!activity || !member || loadError || openedDiscussion.current) return;
    openedDiscussion.current = true;
    setOverlay("discussion");
  }, [activity, discussion, loadError, member]);

  useEffect(() => {
    if (!activity || loadError) return;
    if (overlay === "discussion" && !member || overlay === "invite" && (!host || !active)
      || (overlay === "stay" || overlay === "moment") && !followUp
      || confirm && !canConfirm && !pending) setOverlay(null);
  }, [activity, active, canConfirm, confirm, followUp, host, loadError, member, overlay, pending]);

  const scrollToRequests = useCallback(() => {
    if (requests !== "1" || openedRequests.current || sectionOffset.current === null || coverHeight.current === null) return;
    openedRequests.current = true;
    scroll.current?.scrollTo({ y: coverHeight.current + sectionOffset.current, animated: !reduced });
  }, [reduced, requests]);

  useEffect(() => {
    if (requests !== "1") openedRequests.current = false;
    else if (host && active && activity?.requests?.length) scrollToRequests();
  }, [activity, active, host, requests, scrollToRequests]);

  function back() {
    photoBack.close(() => router.canGoBack() ? router.back() : router.replace("/discover"));
  }

  const recheckAccess = useCallback(() => {
    setNotice("Your activity access changed.");
    clearAccess();
    void load();
  }, [clearAccess, load]);

  async function act(action: string, method: "POST" | "DELETE" = "POST") {
    if (!activity || inFlight.current || loadError) return;
    inFlight.current = true;
    revision.current += 1;
    loadInFlight.current = null;
    setRefreshing(false);
    setPending(action);
    setActionError("");
    let refresh = false;
    try {
      const next = await api.request<Activity>(`/activities/${activity.id}/${action}`, { method });
      const dismissesConfirmation = action === "leave" || action === "cancel" || method === "DELETE";
      // Keep the native confirmation modal teardown out of the layout animation.
      if (!dismissesConfirmation) animateLayout();
      refresh = action === "leave" && next.visibility === "connections";
      if (refresh) clearAccess();
      else setActivity(next);
      if (dismissesConfirmation) setOverlay(null);
      if (method === "DELETE") setNotice("Attendee removed.");
      tactileFeedback("success");
    } catch (failure) {
      const status = failure instanceof ApiError ? failure.status : undefined;
      refresh = status !== undefined && [401, 403, 404, 409, 410].includes(status);
      if (status === 401 || status === 403 || status === 410 || status === 404 && !action.startsWith("requests/")) clearAccess();
      setActionError(activityError(failure, "Couldn’t update this activity."));
    } finally {
      inFlight.current = false;
      setPending("");
      if (refresh) void load(true);
    }
  }

  if (loading) return <SafeAreaView style={styles.page}><ScreenState kind="loading" title="Loading activity…" /></SafeAreaView>;
  if (startupError) return <Redirect href="/" />;
  if (!session) return <Redirect href={id ? { pathname: "/login", params: { activityId: id } } : "/login"} />;
  if (!user?.profile?.onboarding_completed) return <Redirect href={id ? { pathname: "/onboarding", params: { activityId: id } } : "/onboarding"} />;

  function personDetail(person: ActivityPerson) {
    if (person.id === user?.id) router.push("/profile");
    else router.push({ pathname: "/member/[id]", params: { id: String(person.id) } });
  }

  function closeOverlay() {
    setOverlay(null);
  }

  return <SafeAreaView style={styles.page} edges={["top", "bottom", "left", "right"]}>
    <View style={styles.header}>
      <IconButton icon="arrow-back" label="Go back" onPress={back} />
      {activity ? <View style={styles.toolbar}>
        <IconButton icon={activity.saved ? "bookmark" : "bookmark-outline"} label={activity.saved ? "Remove from saved" : "Save activity"}
          disabled={Boolean(pending || loadError)} onPress={() => void act(activity.saved ? "unsave" : "save")} />
        <ActivityShare activity={activity} />
        {!host && !loadError ? <IconButton icon="flag-outline" label="Report activity" onPress={() => setOverlay("report")} /> : null}
      </View> : null}
    </View>
    <ScrollView ref={scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={activity ? <RefreshControl refreshing={refreshing} onRefresh={() => void load()} tintColor={colors.forest} /> : undefined}
    >
      {id && enabledPhoto ? (
        <View ref={photoBack.ref} collapsable={false} onLayout={(event) => {
          coverHeight.current = event.nativeEvent.layout.height;
          scrollToRequests();
        }}>
          <SharedPhotoTarget id={photoKey || `weave-activity-${id}`}>
            <ActivityCover {...photo} style={styles.cover} />
          </SharedPhotoTarget>
        </View>
      ) : null}
      {!id ? <ScreenState kind="empty" title="Activity unavailable" /> : null}
      {loadError && !activity ? <ScreenState kind="error" title="Activity unavailable" message={loadError} actionLabel="Try again" onAction={() => void load()} /> : null}
      {!!id && !loadError && !activity ? <ScreenState kind="loading" title="Loading activity…" /> : null}
      {activity ? <>
        <Reveal index={1} style={styles.details}>
          <View style={styles.titleRow}>
            <Pressable accessibilityRole="link" accessibilityLabel={`Explore ${activity.interest}`} style={styles.category} onPress={() => (
              router.push({ pathname: "/interest/[id]", params: { id: interestRouteId(activity.interest) } })
            )}>
              <Text variant="label" style={styles.green}>{activity.interest}</Text>
              <Ionicons name="chevron-forward" size={14} color={colors.forest} />
            </Pressable>
            {status ? <Text variant="label" style={styles.badge}>{status}</Text> : null}
          </View>
          <Text accessibilityRole="header" variant="display">{activity.title}</Text>
          {activity.is_demo ? <Text variant="small" style={styles.green}>Demo</Text> : null}
          {loadError ? <ScreenState kind="error" title="Couldn’t refresh this activity" message={loadError} actionLabel="Try again" onAction={() => void load()} /> : null}
          <View style={styles.info}>
            <ActivityMeta icon="time-outline">{activityTimeRange(activity.starts_at, activity.ends_at, activity.time_zone)}</ActivityMeta>
            <ActivityMeta icon="location-outline">{activity.location}</ActivityMeta>
            <ActivityMeta icon={activity.visibility === "public" ? "globe-outline" : "lock-closed-outline"}>{activity.visibility === "public" ? "Public activity" : "Connections only"}</ActivityMeta>
          </View>
          {host && activity.cover_review === "pending" ? <Text variant="small" muted>Cover photo is in review.</Text> : null}
          {host && activity.cover_review === "rejected" ? <Text variant="small" style={typeStyles.error}>Cover photo was declined. You can upload a different one in Edit activity.</Text> : null}
          {activity.description ? <View style={styles.section}>
            <Text accessibilityRole="header" variant="heading">About this activity</Text>
            <Text style={styles.description}>{activity.description}</Text>
          </View> : null}
          {followUp && !loadError ? <View style={styles.followUp}>
            <Text accessibilityRole="header" variant="heading">After the activity</Text>
            <View style={styles.manage}>
              <Button disabled={Boolean(pending)} variant="primary" onPress={() => setOverlay("stay")}>Stay in touch</Button>
              <Button disabled={Boolean(pending)} onPress={() => setOverlay("moment")}>Share a moment</Button>
              <Button disabled={Boolean(pending)} onPress={() => router.push({ pathname: "/activity/create", params: { mode: "duplicate", id } })}>Meet again</Button>
              <Button disabled={Boolean(pending)} onPress={() => router.push({
                pathname: "/ai", params: { activityPrompt: followUpPrompt(activity), activityPromptId: `${id}-${Date.now()}` },
              })}>Ask Noa</Button>
            </View>
          </View> : null}

          <View style={styles.section}>
            <Text accessibilityRole="header" variant="heading">Host</Text>
            <PersonRow person={activity.host} onPress={() => personDetail(activity.host)} />
          </View>
          <View style={styles.section}>
            <View style={styles.peopleTitle}>
              <Text accessibilityRole="header" variant="heading">{ended ? "Who attended" : active ? "Who’s going" : "Attendees"}</Text>
              <Text variant="label" muted>{activity.joined_count}/{activity.capacity}</Text>
            </View>
            {participants.length ? <View style={styles.people}>
              {participants.map((person) => <View key={person.id} style={styles.participantRow}>
                <Pressable accessibilityRole="button" accessibilityLabel={`View ${activityPersonName(person)}`}
                  onPress={() => personDetail(person)} style={styles.participant}>
                  <ActivityAvatar person={person} size={34} />
                  <Text variant="small" numberOfLines={2} style={styles.participantName}>{activityPersonName(person)}{person.is_demo ? " · Demo" : ""}</Text>
                </Pressable>
                {host && !loadError ? <IconButton icon="person-remove-outline" label={`Remove ${activityPersonName(person)} from activity`}
                  disabled={Boolean(pending)} onPress={() => { setActionError(""); setOverlay({ remove: person }); }} /> : null}
              </View>)}
            </View> : activity.joined_count === 1 ? <Text muted>No other attendees yet.</Text> : null}
            {active ? <Text muted variant="small">{activity.remaining === 1 ? "1 spot left" : activity.remaining > 0 ? `${activity.remaining} spots left` : "No spots left"}</Text> : null}
          </View>
          {host && active && !loadError && activity.requests?.length ? <View style={styles.section} onLayout={(event) => {
            sectionOffset.current = event.nativeEvent.layout.y;
            scrollToRequests();
          }}>
            <Text accessibilityRole="header" variant="heading">Join requests ({activity.requests.length})</Text>
            {activity.requests.map((person) => {
              const approve = `requests/${person.id}/approve`;
              const decline = `requests/${person.id}/decline`;
              return <View key={person.id} style={styles.request}>
                <PersonRow person={person} onPress={() => personDetail(person)} />
                <View style={styles.requestButtons}>
                  <Button disabled={Boolean(pending) || activity.status === "full"} loading={pending === approve} onPress={() => void act(approve)} accessibilityLabel={`Approve ${activityPersonName(person)}`} variant="primary">Approve</Button>
                  <Button disabled={Boolean(pending)} loading={pending === decline} onPress={() => void act(decline)} accessibilityLabel={`Decline ${activityPersonName(person)}`} variant="secondary">Decline</Button>
                </View>
              </View>;
            })}
            {activity.status === "full" ? <Text muted variant="small">A spot needs to open before you can approve another request.</Text> : null}
          </View> : null}
          {active && !member ? <View accessibilityLiveRegion="polite">
            {requested ? <Text muted>Your request is waiting for the host. You can withdraw it here.</Text> : null}
            {activity.viewer_status === "declined" ? <Text muted>The host declined your request.</Text> : null}
            {activity.status === "full" && !requested && activity.viewer_status !== "declined" ? <Text muted>All places are filled.</Text> : null}
          </View> : null}
          {actionError && !confirm ? <Text accessibilityRole="alert" style={typeStyles.error}>{actionError}</Text> : null}
          {active && !loadError && (host || member || requested) ? <View style={styles.manage}>
            {host ? <>
              <Button variant="secondary" disabled={Boolean(pending)} onPress={() => router.push({ pathname: "/activity/create", params: { mode: "edit", id } })}>Edit activity</Button>
              {activity.remaining > 0 ? <Button variant="secondary" disabled={Boolean(pending)} onPress={() => setOverlay("invite")}>Invite connections</Button> : null}
            </> : null}
            <Button variant="ghost" disabled={Boolean(pending)} onPress={() => {
              setActionError("");
              setOverlay(host ? "cancel" : "leave");
            }}>{host ? "Cancel activity" : requested ? "Withdraw request" : "Leave activity"}</Button>
          </View> : null}
        </Reveal>
      </> : null}
    </ScrollView>
    <Toast message={notice} duration={4000} onDismiss={dismissNotice} style={styles.notice} />
    {joinLabel || member && !loadError ? <View style={styles.footer}>
      {joinLabel ? <Button disabled={Boolean(pending)} loading={pending === "join"} onPress={() => void act("join")} variant="primary">{joinLabel}</Button> : null}
      {member ? <Button disabled={Boolean(pending)} onPress={() => setOverlay("discussion")} variant="primary">Group discussion</Button> : null}
    </View> : null}
    {activity && member && overlay === "discussion" ? <ActivityDiscussion activity={activity} onClose={closeOverlay} onAccessLost={recheckAccess} onClosed={() => void load()} /> : null}
    {activity && host && active && overlay === "invite" ? <ActivityInvite activity={activity} onClose={closeOverlay} onAccessLost={recheckAccess} onClosed={() => void load()} /> : null}
    {activity && overlay === "report" ? <SafetySheet name={activity.title} userId={activity.host.id}
      reportPath={`/activities/${id}/report`} reportTitle="Report activity" visible onClose={closeOverlay} onBlocked={closeOverlay} /> : null}
    {activity && followUp && overlay === "stay" ? <ActivityStayInTouch activity={activity} onClose={closeOverlay} /> : null}
    {activity && followUp ? <PostComposerSheet activity={activity} visible={overlay === "moment"} onClose={closeOverlay}
      onPublished={setNotice} onPrivacy={() => {
        closeOverlay();
        router.push({ pathname: "/profile", params: { settings: "posts" } });
      }} /> : null}
    {activity && confirm && canConfirm ? <BottomSheet accessibilityLabel={detailTitle} visible dismissible={!pending} onClose={closeOverlay}>
      <Text accessibilityRole="header" variant="heading">{detailTitle}?</Text>
      <Text muted>{removal ? "They will lose access to the activity and its discussion." : overlay === "cancel" ? "Attendees will see that this activity was cancelled." : requested ? "This removes your pending join request." : "Your place will open for someone else."}</Text>
      {actionError ? <Text accessibilityRole="alert" style={typeStyles.error}>{actionError}</Text> : null}
      <Button disabled={Boolean(loadError)} loading={Boolean(pending)} onPress={() => {
        if (removal) void act(`participants/${removal.id}`, "DELETE");
        else if (overlay === "cancel" || overlay === "leave") void act(overlay);
      }} variant="primary">{detailTitle}</Button>
      <Button disabled={Boolean(pending)} onPress={closeOverlay} variant="ghost">Go back</Button>
    </BottomSheet> : null}
  </SafeAreaView>;
}

function PersonRow({ person, onPress }: { person: ActivityPerson; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.person, pressed && styles.pressed]}>
    <ActivityAvatar person={person} />
    <Text variant="label" style={styles.personName}>{activityPersonName(person)}{person.is_demo ? " · Demo" : ""}</Text>
    <Ionicons color={colors.forest} name="chevron-forward" size={16} />
  </Pressable>;
}

const styles = StyleSheet.create({
  page: { backgroundColor: colors.parchment, flex: 1 },
  header: { width: "100%", maxWidth: 760, alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: spacing.page, paddingVertical: spacing.sm },
  toolbar: { flexDirection: "row", gap: spacing.sm },
  content: { width: "100%", maxWidth: 760, alignSelf: "center" },
  cover: { aspectRatio: mediaRatios.activity },
  details: { padding: spacing.page, paddingBottom: spacing.xxl, gap: spacing.lg },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  category: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: spacing.xs, flexShrink: 1 },
  green: { color: colors.forest },
  badge: { backgroundColor: colors.mist, color: colors.forest, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  info: { gap: spacing.sm },
  followUp: { gap: spacing.md, backgroundColor: colors.paper, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, padding: spacing.lg },
  section: { gap: spacing.sm, paddingTop: spacing.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  description: { lineHeight: 24 },
  peopleTitle: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  people: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  participantRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  participant: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 44, paddingRight: spacing.sm },
  participantName: { maxWidth: 124 },
  person: { flexDirection: "row", gap: spacing.sm, alignItems: "center", minHeight: 44 },
  personName: { flex: 1, minWidth: 0 },
  request: { backgroundColor: colors.paper, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  requestButtons: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  manage: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  footer: { width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: spacing.page, paddingTop: spacing.sm, paddingBottom: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  notice: { width: "90%", maxWidth: 720, alignSelf: "center", marginVertical: spacing.sm },
  pressed: { opacity: 0.7 },
});
