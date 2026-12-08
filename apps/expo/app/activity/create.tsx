import { useEffect, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { ActivityCover, useActivityPhoto } from "@/features/activities/ActivityUI";
import { canFollowUp, followUpDraft } from "@/features/activities/activityLifecycle";
import { activeActivity, activityDateInput, activityError, activityHref, activityIdParam, parseActivityDate, type Activity, type ActivityFormData } from "@/features/activities/models";
import { useSession } from "@/features/auth/session";
import { EditorialPage, NoaField, typeStyles } from "@/features/noa/Editorial";
import { ApiError } from "@/services/api/client";
import { categories, photoCategory } from "@/theme/editorialPhotography";
import { colors, radius, spacing } from "@/theme/tokens";

type Params = {
  id?: string;
  mode?: string;
  interest?: string;
  title?: string;
  location?: string;
  description?: string;
  starts_at?: string;
  start_date?: string;
  origin?: string;
};

export default function CreateActivityScreen() {
  const rawParams = useLocalSearchParams<Params>();
  const params: Params = Object.fromEntries(Object.entries(rawParams).filter(([, value]) => typeof value === "string"));
  const { api, session, user } = useSession();
  const edit = params.mode === "edit";
  const duplicate = params.mode === "duplicate";
  const loadSource = edit || duplicate;
  const id = activityIdParam(params.id);
  const ready = Boolean(session && user?.profile?.onboarding_completed);
  const [activity, setActivity] = useState<Activity>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!loadSource || !id || !ready) return;
    let current = true;
    setActivity(undefined);
    setError("");
    void api.request<Activity>(`/activities/${id}`).then((next) => {
      if (!current) return;
      const allowed = edit ? next.viewer_status === "host" && activeActivity(next) : canFollowUp(next);
      if (allowed) setActivity(next);
      else setError(edit ? "This activity can no longer be edited." : "This activity is no longer available to copy.");
    }).catch((failure) => {
      if (current) setError(activityError(failure, "Couldn’t load this activity."));
    });
    return () => { current = false; };
  }, [api, edit, id, loadSource, retry, ready]);

  return <EditorialPage
    title={edit ? "Edit activity" : duplicate ? "Meet again" : "Create activity"}
    fallback="/activity/mine"
    description={duplicate ? "Choose a new date and review the details before publishing." : params.origin === "noa" && !edit ? "Review Noa’s draft and fill in the details before you publish." : undefined}
  >
    {!loadSource ? <ActivityForm params={params} /> : !id
      ? <ScreenState kind="error" title="Activity unavailable" />
      : error ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} />
      : !activity || String(activity.id) !== id ? <ScreenState kind="loading" title="Loading activity…" />
      : <ActivityForm key={`${params.mode}-${activity.id}`} params={params} activity={edit ? activity : undefined} source={duplicate ? activity : undefined} />}
  </EditorialPage>;
}

function ActivityForm({ params, activity, source }: { params: Params; activity?: Activity; source?: Activity }) {
  const router = useRouter();
  const { api } = useSession();
  const [initialFields] = useState(() => {
    const details = activity ?? (source && followUpDraft(source));
    const fromNoa = params.origin === "noa";
    const interest = params.interest ?? "";
    const startsAt = activity?.starts_at ?? params.starts_at;
    const dateTime = activityDateInput(new Date(startsAt ?? Number.NaN));
    return {
      title: details?.title ?? (params.title ?? "").slice(0, 120),
      interest: details?.interest ?? (photoCategory(interest) ?? interest).slice(0, 100),
      location: details?.location ?? (params.location || (params.mode === "online" ? "Online" : "")).slice(0, 160),
      description: details?.description ?? (params.description ?? "").slice(0, 2000),
      duration: String(details?.duration_minutes ?? 90),
      capacity: String(details?.capacity ?? 6),
      visibility: details?.visibility ?? "public",
      approval: details?.approval ?? "instant",
      origin: activity?.origin ?? (fromNoa ? "noa" as const : "manual" as const),
      date: source ? "" : dateTime.date || (params.start_date && parseActivityDate(params.start_date, "12:00") ? params.start_date : ""),
      time: source ? "" : dateTime.time,
    };
  });
  const [fields, setFields] = useState(initialFields);
  const [expanded, setExpanded] = useState(Boolean(activity || source || initialFields.description));
  const animateLayout = useLayoutMotion();
  const [photoUri, setPhotoUri] = useState("");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Activity>();
  const [uncertainCreate, setUncertainCreate] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const pickingRef = useRef(false);
  const mounted = useRef(false);
  const createAttempt = useRef<{ body: string; key: string }>(undefined);
  const photo = useActivityPhoto({ cover_url: (saved ?? activity)?.cover_url ?? null, interest: fields.interest });
  const editable = !saving && !saved && !uncertainCreate;
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function update<Key extends keyof typeof fields>(key: Key, value: typeof fields[Key]) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  async function pickPhoto() {
    if (pickingRef.current || inFlight.current) return;
    pickingRef.current = true;
    setPicking(true);
    setError("");
    try {
      const selection = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
      if (selection.canceled) return;
      const image = selection.assets[0];
      const edit = ImageManipulator.manipulate(image.uri);
      if (Math.max(image.width, image.height) > 1920) {
        edit.resize(image.width >= image.height ? { width: 1920 } : { height: 1920 });
      }
      const result = await edit.renderAsync();
      const file = await result.saveAsync({ compress: 0.82, format: SaveFormat.JPEG });
      setPhotoUri(file.uri);
    } catch {
      setError("Couldn’t open that photo. Choose a different one.");
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  }

  function finish(next: Activity) {
    if (!mounted.current) return;
    tactileFeedback("success");
    const href = activityHref(next.id);
    if (activity) router.dismissTo(href);
    else router.replace(href);
  }

  async function submit() {
    if (inFlight.current || pickingRef.current) return;
    let payload: ActivityFormData | undefined;
    if (!saved && !uncertainCreate) {
      const startsAt = parseActivityDate(fields.date, fields.time);
      const timeUnchanged = activity && fields.date === initialFields.date && fields.time === initialFields.time;
      const capacity = Number(fields.capacity);
      const duration = Number(fields.duration);
      if (!fields.title.trim() || !fields.interest.trim() || !fields.location.trim()) {
        setError("Enter a title, interest and location.");
        return;
      }
      if (!startsAt) {
        setError("Enter a valid date and time in the formats shown.");
        return;
      }
      if (!timeUnchanged && startsAt.getTime() <= Date.now()) {
        setError("Choose a start time in the future.");
        return;
      }
      if (!Number.isInteger(capacity) || capacity < 2 || capacity > 100) {
        setError("Group size must be between 2 and 100, including you.");
        return;
      }
      if (!Number.isInteger(duration) || duration < 15 || duration > 1440) {
        setError("Duration must be between 15 and 1,440 minutes.");
        return;
      }
      payload = {
        title: fields.title.trim(),
        interest: categories.find((category) => category.toLowerCase() === fields.interest.trim().toLowerCase()) ?? fields.interest.trim(),
        starts_at: timeUnchanged ? activity.starts_at : startsAt.toISOString(),
        location: fields.location.trim(),
        description: fields.description.trim(),
        capacity,
        visibility: fields.visibility,
        approval: fields.approval,
        origin: fields.origin,
        duration_minutes: duration,
        time_zone: timeUnchanged ? activity.time_zone : localZone,
      };
    }

    inFlight.current = true;
    setSaving(true);
    setError("");
    let next = saved;
    try {
      if (!next && (payload || uncertainCreate)) {
        if (activity) {
          if (!payload) return;
          const changes = Object.entries(payload).filter(([key, value]) => activity[key as keyof ActivityFormData] !== value);
          next = changes.length ? await api.request<Activity>(`/activities/${activity.id}`, {
            method: "PATCH",
            body: JSON.stringify(Object.fromEntries(changes)),
          }) : activity;
        } else {
          const body = payload ? JSON.stringify(payload) : createAttempt.current?.body;
          if (!body) return;
          if (createAttempt.current?.body !== body) {
            createAttempt.current = { body, key: `activity-${Date.now()}-${Math.random().toString(36).slice(2, 14)}` };
          }
          next = await api.request<Activity>("/activities", {
            method: "POST",
            body,
            headers: { "Idempotency-Key": createAttempt.current.key },
          });
          setUncertainCreate(false);
        }
        if (photoUri) setSaved(next);
      }
      if (!next) return;
      if (photoUri) {
        const form = new FormData();
        if (Platform.OS === "web") {
          const file = await fetch(photoUri);
          if (!file.ok) throw new Error("Choose the photo again to retry the upload.");
          form.append("file", await file.blob(), "cover.jpg");
        } else form.append("file", { uri: photoUri, name: "cover.jpg", type: "image/jpeg" } as unknown as Blob);
        next = await api.request<Activity>(`/activities/${next.id}/cover`, { method: "POST", body: form });
      }
      finish(next);
    } catch (failure) {
      const reason = activityError(failure, next ? "Photo upload failed." : "Couldn’t save this activity.");
      const ambiguous = !next && !activity && !(failure instanceof ApiError && failure.status < 500);
      if (!next && !activity) setUncertainCreate(ambiguous);
      setError(next ? `The activity was saved. ${reason}` : ambiguous ? "We couldn’t confirm whether the activity was published. Retry to finish the same submission." : reason);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <View style={styles.form}>
    <NoaField label="Activity name" editable={editable} maxLength={120} onChangeText={(value) => update("title", value)} placeholder="Saturday coffee and a walk" value={fields.title} />
    <View style={styles.field}>
      <NoaField label="Interest" editable={editable} maxLength={100} onChangeText={(value) => update("interest", value)} placeholder="Choose or enter an interest" value={fields.interest} />
      <View style={styles.choices}>
        {categories.map((category) => <Choice key={category} label={category} disabled={!editable} selected={fields.interest === category} onPress={() => update("interest", category)} />)}
      </View>
    </View>

    <View style={styles.pair}>
      <View style={styles.flexField}><NoaField label="Start date" editable={editable} maxLength={10} inputMode="numeric" onChangeText={(value) => update("date", value.replace(/\D/g, "").slice(0, 8).replace(/^(\d{4})(\d)/, "$1-$2").replace(/^(\d{4}-\d{2})(\d)/, "$1-$2"))} placeholder="YYYY-MM-DD" value={fields.date} /></View>
      <View style={styles.flexField}><NoaField label="Local time (24-hour)" editable={editable} maxLength={5} inputMode="numeric" onChangeText={(value) => update("time", value.replace(/\D/g, "").slice(0, 4).replace(/^(\d{2})(\d)/, "$1:$2"))} placeholder="HH:MM" value={fields.time} /></View>
    </View>
    {localZone ? <Text variant="small" muted>{localZone.replace(/_/g, " ")}</Text> : null}
    <NoaField label="Location" editable={editable} maxLength={160} onChangeText={(value) => update("location", value)} placeholder="A meeting place or online" value={fields.location} />
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => {
      animateLayout();
      setExpanded((value) => !value);
    }} style={({ pressed }) => [styles.disclosure, pressed && styles.pressed]}>
      <View style={styles.optionCopy}>
        <Text variant="label">Activity details</Text>
        <Text variant="small" muted>{fields.capacity} spots · {fields.duration} min · {fields.visibility === "public" ? "Public" : "Connections"} · {fields.approval === "instant" ? "Instant join" : "Host approval"}</Text>
      </View>
      <Ionicons color={colors.forest} name={expanded ? "chevron-up" : "chevron-down"} size={18} />
    </Pressable>
    {expanded ? <View style={styles.form}>
      <View style={styles.photoPanel}>
        <ActivityCover {...photo} source={photoUri ? { uri: photoUri } : photo.source} style={styles.cover} />
        <View style={styles.photoActions}>
          <Button disabled={saving} loading={picking} onPress={() => void pickPhoto()} variant="secondary">
            {photoUri || activity?.cover_url ? "Change cover photo" : "Add a cover photo"}
          </Button>
          {photoUri ? <Button disabled={saving || picking} onPress={() => setPhotoUri("")} variant="ghost">Remove selection</Button> : null}
        </View>
      </View>
      <NoaField label="Description (optional)" editable={editable} maxLength={2000} multiline onChangeText={(value) => update("description", value)} placeholder="What should people know before they join?" value={fields.description} />

      <View style={styles.field}>
        <Text variant="label">Who can see this activity?</Text>
        <View style={styles.choices}>
          <Choice disabled={!editable} label="Public" onPress={() => update("visibility", "public")} selected={fields.visibility === "public"} />
          <Choice disabled={!editable} label="Connections only" onPress={() => update("visibility", "connections")} selected={fields.visibility === "connections"} />
        </View>
      </View>
      <View style={styles.field}>
        <Text variant="label">How can people join?</Text>
        <View style={styles.choices}>
          <Choice disabled={!editable} label="Join instantly" onPress={() => update("approval", "instant")} selected={fields.approval === "instant"} />
          <Choice disabled={!editable} label="Host approval" onPress={() => update("approval", "request")} selected={fields.approval === "request"} />
        </View>
      </View>
      <View style={styles.pair}>
        <View style={styles.flexField}><NoaField label="Duration (minutes)" editable={editable} inputMode="numeric" maxLength={4} onChangeText={(value) => update("duration", value)} value={fields.duration} /></View>
        <View style={styles.flexField}><NoaField label="Group size (incl. host)" editable={editable} inputMode="numeric" maxLength={3} onChangeText={(value) => update("capacity", value)} value={fields.capacity} /></View>
      </View>
    </View> : null}

    {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
    <Button disabled={picking} loading={saving} onPress={() => void submit()} variant="primary">
      {saved ? photoUri ? "Retry cover photo" : "Open activity" : uncertainCreate ? "Retry publishing" : activity ? "Save changes" : "Publish activity"}
    </Button>
    {saved && photoUri ? <Button disabled={saving || picking} onPress={() => finish(saved)} variant="ghost">Continue without this photo</Button> : null}
  </View>;
}

function Choice({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => {
    tactileFeedback("selection");
    onPress();
  }} style={({ pressed }) => [styles.choice, selected && styles.selected, pressed && styles.pressed]}>
    {selected ? <Ionicons color={colors.forest} name="checkmark" size={17} /> : null}
    <Text variant="label" style={selected && styles.selectedCopy}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  form: { gap: spacing.lg },
  field: { gap: spacing.sm },
  pair: { flexDirection: "row", alignItems: "flex-end", gap: spacing.md },
  flexField: { flex: 1, minWidth: 0 },
  disclosure: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 52, paddingVertical: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  optionCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  photoPanel: { gap: spacing.sm },
  cover: { aspectRatio: 2, borderRadius: radius.xl },
  photoActions: { alignItems: "flex-start", flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  choice: { minHeight: 44, borderRadius: radius.pill, paddingHorizontal: spacing.md, alignItems: "center", justifyContent: "center", flexDirection: "row", backgroundColor: colors.surface, gap: spacing.xs },
  selected: { backgroundColor: colors.mist },
  selectedCopy: { color: colors.forest },
  pressed: { opacity: 0.72 },
});
