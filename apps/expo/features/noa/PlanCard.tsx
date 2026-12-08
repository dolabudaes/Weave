import React from "react";
import { Ionicons } from "@expo/vector-icons";
import Slider from "@react-native-community/slider";
import { useRouter } from "expo-router";
import { Image, Platform, Pressable, StyleSheet, View } from "react-native";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { SharedPhotoTarget, useSharedPhotoSource } from "@/components/motion/SharedPhoto";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { topicPhotography } from "@/theme/editorialPhotography";
import { colors, radius, spacing } from "@/theme/tokens";
import { NoaField, typeStyles } from "./Editorial";
import { errorCopy, planControls, planStatus, type Plan, type PlanAction, type PlanFields } from "./model";

const actionCopy = {
  confirm: "Confirm",
  edit: "Edit",
  pause: "Pause",
  resume: "Resume",
  complete: "End plan",
  cancel: "Cancel plan",
};

const fieldDefinitions: { key: keyof PlanFields; label: string; placeholder: string; limit: number; multiline?: boolean }[] = [
  { key: "title", label: "Title", placeholder: "A Saturday gallery visit", limit: 100 },
  { key: "topic", label: "Activity", placeholder: "Photography, exhibitions, or coffee", limit: 100 },
  { key: "time_window", label: "When", placeholder: "Saturday afternoon", limit: 100 },
  { key: "location", label: "Area", placeholder: "Near downtown or online", limit: 120 },
  { key: "preferences", label: "Who", placeholder: "A small group or one-on-one", limit: 240 },
  { key: "notes", label: "Notes", placeholder: "Anything Noa should keep in mind", limit: 500, multiline: true },
];

const emptyPlan: PlanFields = { title: "", topic: "", time_window: "", location: "", preferences: "", notes: "" };
const expiryDateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

type CardProps = {
  plan: Plan;
  inConversation?: boolean;
  onUpdated: (plan: Plan) => void;
  onEdit: (plan: Plan) => void;
  onReview?: (plan: Plan, action: "cancel" | "complete") => void;
  onIntroductions?: () => void;
  detailPhotoKey?: string;
  detailPhotoRef?: React.Ref<View>;
};

export function PlanCard({ plan, inConversation = false, onUpdated, onEdit, onReview, onIntroductions, detailPhotoKey, detailPhotoRef }: CardProps) {
  const { api } = useSession();
  const router = useRouter();
  const animateLayout = useLayoutMotion();
  const [pending, setPending] = React.useState<PlanAction | null>(null);
  const requestInFlight = React.useRef(false);
  const [error, setError] = React.useState("");
  const actions = planControls(plan);
  const status = planStatus(plan);
  const photo = topicPhotography(plan.topic || plan.title);
  const photoKey = `activity-${plan.id}`;
  const shared = useSharedPhotoSource({ id: photoKey, imageSource: photo?.source });
  const title = plan.title || plan.topic || "Your plan";
  const draft = plan.status === "draft";
  const visibleActions = inConversation ? actions.filter((action) => draft && (action === "confirm" || action === "edit")) : actions;
  const looking = plan.status === "active" && plan.match_status === "waiting" && actions.length > 0;
  const summary = [plan.time_window, plan.location].filter(Boolean).join(" · ");
  const openDetails = () => shared.open(() => router.push({ pathname: "/plans", params: { id: String(plan.id), photoKey } }));
  const ready = plan.status === "active" && plan.match_status === "candidates" && actions.length > 0;
  const expires = plan.expires_at ? Date.parse(plan.expires_at) : Number.NaN;
  const searchUntil = Number.isFinite(expires) ? expiryDateFormat.format(expires) : "";
  const details = [
    { label: "Activity", icon: "pricetag-outline", value: plan.topic?.trim().toLowerCase() === title.trim().toLowerCase() ? "" : plan.topic },
    { label: "When", icon: "time-outline", value: plan.time_window },
    { label: "Where", icon: "location-outline", value: plan.location },
    { label: "Who", icon: "people-outline", value: plan.preferences },
  ] as const;

  async function act(action: PlanAction | "edit") {
    if (requestInFlight.current) return;
    if (action === "edit") {
      onEdit(plan);
      return;
    }
    if (action === "cancel" || action === "complete") {
      onReview?.(plan, action);
      return;
    }

    requestInFlight.current = true;
    setPending(action);
    setError("");
    try {
      const updated = await api.request<Plan>(`/plans/${plan.id}/${action}`, { method: "POST" });
      animateLayout();
      onUpdated(updated);
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t update this plan."));
    } finally {
      requestInFlight.current = false;
      setPending(null);
    }
  }

  return (
    <View style={styles.card}>
      {photo && detailPhotoRef ? <View ref={detailPhotoRef} collapsable={false}>
        <SharedPhotoTarget id={detailPhotoKey || photoKey}>
          <Image accessible={false} resizeMode="cover" source={photo.source} style={styles.detailCover} />
        </SharedPhotoTarget>
      </View> : photo ? <Pressable accessibilityRole="button" accessibilityLabel={`Open plan: ${title}`}
        onPress={openDetails}>
        <View ref={shared.ref} collapsable={false}><Image accessible={false} resizeMode="cover" source={photo.source} style={styles.cover} /></View>
      </Pressable> : null}
      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <Text accessibilityRole="header" variant="heading" style={styles.cardTitle}>{title}</Text>
          {!inConversation ? <View accessibilityLiveRegion="polite" style={styles.status}>
            <Text variant="small" muted={!ready} style={ready ? styles.statusReady : undefined}>{status}</Text>
          </View> : null}
        </View>
        {inConversation && summary ? <Text muted variant="small">{summary}</Text> : null}
      {!inConversation && details.some((item) => item.value) ? (
        <View style={styles.details}>
          {details.filter((item) => item.value).map(({ label, icon, value }) => (
            <View key={label} style={styles.detail} accessible accessibilityLabel={`${label}: ${value}`}>
              <Ionicons color={colors.forest} name={icon} size={16} />
              <Text style={styles.detailValue}>{value}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {!inConversation && plan.notes ? <Text muted>{plan.notes}</Text> : null}
      {looking && !inConversation && searchUntil ? <Text variant="small" muted>Until {searchUntil}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
      {inConversation || visibleActions.length || (ready && onIntroductions) ? (
        <View style={styles.actions}>
          {ready && onIntroductions ? <Button onPress={onIntroductions} variant="primary">Introductions</Button> : null}
          {visibleActions.map((action) => (
            <Button
              disabled={Boolean(pending)}
              key={action}
              loading={pending === action}
              onPress={() => void act(action)}
              variant={action === "confirm" || action === "resume" ? "primary" : "ghost"}
            >
              {actionCopy[action]}
            </Button>
          ))}
          {inConversation ? <Button onPress={openDetails} variant="link">Details</Button> : null}
        </View>
      ) : null}
      </View>
    </View>
  );
}

export function PlanEditor({
  plan,
  onClose,
  onSaved,
  visible,
}: {
  plan?: Plan;
  onClose: () => void;
  onSaved: (plan: Plan) => void;
  visible: boolean;
}) {
  const { api } = useSession();
  const [fields, setFields] = React.useState<PlanFields>(() => plan ?? emptyPlan);
  const [searchDays, setSearchDays] = React.useState(plan?.search_days ?? 14);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const inFlight = React.useRef(false);
  const canSave = Boolean(fields.topic.trim());
  const duration = searchDays === 1 ? "1 day" : `${searchDays} days`;

  async function save() {
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    const payload = Object.fromEntries(fieldDefinitions.map(({ key }) => [key, fields[key].trim()]));
    try {
      const next = await api.request<Plan>(plan ? `/plans/${plan.id}` : "/plans", {
        method: plan ? "PATCH" : "POST",
        body: JSON.stringify({ ...payload, search_days: searchDays }),
      });
      onSaved(next);
      onClose();
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t save this plan."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <BottomSheet accessibilityLabel={plan ? "Edit plan" : "Draft a plan"} dismissible={!saving} onClose={onClose} scrollable sheetStyle={styles.sheet} visible={visible}>
      <Text accessibilityRole="header" variant="heading" style={typeStyles.subtitle}>{plan ? "Edit plan" : "New plan"}</Text>
      {fieldDefinitions.map(({ key, label, placeholder, limit, multiline }) => (
        <NoaField
          editable={!saving}
          key={key}
          label={label}
          maxLength={limit}
          multiline={multiline}
          onChangeText={(value) => setFields((current) => ({ ...current, [key]: value }))}
          placeholder={placeholder}
          value={fields[key]}
        />
      ))}
      <View>
        <View style={styles.duration}>
          <Text variant="label">How long should Noa look?</Text>
          <Text variant="label" style={typeStyles.caption}>{duration}</Text>
        </View>
        {Platform.OS === "web" ? (
          <input
            aria-label="How long should Noa look?"
            aria-valuetext={duration}
            disabled={saving}
            max={30}
            min={1}
            onChange={(event) => setSearchDays(event.currentTarget.valueAsNumber)}
            step={1}
            style={{ accentColor: colors.forest, height: 44, margin: 0, width: "100%" }}
            type="range"
            value={searchDays}
          />
        ) : (
          <Slider
            accessibilityLabel="How long should Noa look?"
            accessibilityValue={{ min: 1, max: 30, now: searchDays, text: duration }}
            disabled={saving}
            maximumTrackTintColor={colors.lineStrong}
            maximumValue={30}
            minimumTrackTintColor={colors.forest}
            minimumValue={1}
            onValueChange={setSearchDays}
            step={1}
            style={styles.slider}
            tapToSeek
            value={plan?.search_days ?? 14}
          />
        )}
      </View>
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
      <Button disabled={!canSave} loading={saving} onPress={() => void save()} variant="primary">{plan ? "Save changes" : "Save draft"}</Button>
      <Button onPress={onClose} disabled={saving} variant="ghost">Back</Button>
    </BottomSheet>
  );
}

type Review = { plan: Plan; action: "cancel" | "complete" };

export function PlanReview({ review, onClose, onSaved }: { review: Review; onClose: () => void; onSaved: (plan: Plan) => void }) {
  const { api } = useSession();
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const inFlight = React.useRef(false);
  const cancel = review.action === "cancel";

  async function apply() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const updated = await api.request<Plan>(`/plans/${review.plan.id}/${review.action}`, { method: "POST" });
      onSaved(updated);
      onClose();
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t update this plan."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <BottomSheet accessibilityLabel={cancel ? "Cancel this plan" : "End this plan"} dismissible={!saving} onClose={onClose} sheetStyle={styles.sheet} visible>
      <Text accessibilityRole="header" variant="heading" style={typeStyles.subtitle}>{cancel ? "Cancel this plan?" : "End this plan?"}</Text>
      <Text style={typeStyles.description}>{review.plan.status === "draft" ? "The draft will move to your plan history." : "Noa will stop looking for introductions for this plan."}</Text>
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
      <Button loading={saving} onPress={() => void apply()} variant="primary">{actionCopy[review.action]}</Button>
      <Button disabled={saving} onPress={onClose} variant="ghost">Go back</Button>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  duration: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  slider: { width: "100%", height: 44 },
  card: { borderRadius: radius.lg, overflow: "hidden", backgroundColor: colors.paper, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  cover: { width: "100%", height: 148, backgroundColor: colors.surface },
  detailCover: { width: "100%", aspectRatio: 3 / 2, backgroundColor: colors.surface },
  cardBody: { gap: spacing.sm, padding: spacing.md },
  cardTop: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: spacing.sm },
  cardTitle: { flexShrink: 1 },
  status: { marginLeft: "auto" },
  statusReady: { color: colors.forest },
  details: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, paddingTop: spacing.xs },
  detail: { flexGrow: 1, flexBasis: 104, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  detailValue: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  sheet: { backgroundColor: colors.parchment },
});
