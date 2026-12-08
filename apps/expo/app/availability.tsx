import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import { StyleSheet, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { MotionSwitch } from "@/components/ui/MotionSwitch";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { EditorialPage, NoaField, typeStyles } from "@/features/noa/Editorial";
import { errorCopy, isOffline, type IntroductionPreferences } from "@/features/noa/model";
import { colors, spacing } from "@/theme/tokens";

type PreferencesForm = Omit<IntroductionPreferences, "topics" | "activities"> & { topics: string; activities: string };

function toForm(data: IntroductionPreferences): PreferencesForm {
  return { ...data, topics: data.topics.join(", "), activities: data.activities.join(", ") };
}

function tags(value: string) {
  return [...new Set(value.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean))];
}

export default function AvailabilityScreen() {
  const { api, session, user } = useSession();
  const [form, setForm] = React.useState<PreferencesForm | null>(null);
  const [saved, setSaved] = React.useState<PreferencesForm | null>(null);
  const [loadError, setLoadError] = React.useState("");
  const [saveError, setSaveError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const inFlight = React.useRef(false);
  const revision = React.useRef(0);
  const pausedInPrivacy = user?.profile?.accepts_online === false || user?.profile?.accepts_online === 0;

  const load = React.useCallback(async () => {
    if (!session || !user?.profile?.onboarding_completed) return;
    const request = ++revision.current;
    setLoadError("");
    try {
      const data = await api.request<IntroductionPreferences>("/me/introductions");
      if (request !== revision.current) return;
      const next = toForm(data);
      setForm(next);
      setSaved(next);
    } catch (failure) {
      if (request === revision.current) setLoadError(errorCopy(failure, "Couldn’t load your settings."));
    }
  }, [api, session, user?.profile?.onboarding_completed]);

  useFocusEffect(React.useCallback(() => { void load(); }, [load]));

  function update<K extends keyof PreferencesForm>(key: K, value: PreferencesForm[K]) {
    setSaveError("");
    setNotice("");
    setForm((current) => current ? { ...current, [key]: value } : current);
  }

  async function save() {
    if (!form || inFlight.current) return;
    const topics = tags(form.topics);
    const activities = tags(form.activities);
    const circle = form.circle.trim().toLowerCase();
    if (form.enabled && !topics.length && !activities.length) {
      setSaveError("Add a topic or activity to turn on Open to Introductions.");
      return;
    }
    if (topics.length > 12 || activities.length > 12 || [...topics, ...activities].some((item) => item.length > 64)) {
      setSaveError("Use up to 12 topics and 12 activities, with up to 64 characters each.");
      return;
    }
    if (circle && !/^[a-z0-9][a-z0-9-]{1,31}$/.test(circle)) {
      setSaveError("Circle codes use 2–32 letters, numbers, or hyphens and start with a letter or number.");
      return;
    }
    revision.current += 1;
    inFlight.current = true;
    setSaving(true);
    setSaveError("");
    setNotice("");
    try {
      const data = await api.request<IntroductionPreferences>("/me/introductions", {
        method: "PUT",
        body: JSON.stringify({ ...form, topics, activities, circle, availability: form.availability.trim(), location: form.location.trim() }),
      });
      const next = toForm(data);
      setForm(next);
      setSaved(next);
      setNotice(next.enabled ? "Introduction preferences saved." : "Open to Introductions is off.");
    } catch (failure) {
      setSaveError(errorCopy(failure, "Couldn’t save your settings."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const changed = JSON.stringify(form) !== JSON.stringify(saved);

  return (
    <EditorialPage
      fallback="/profile"
      title="Introductions"
    >
      {!form && !loadError ? <ScreenState kind="loading" title="Loading your preferences" /> : null}
      {loadError ? <ScreenState actionLabel="Try again" kind={isOffline(loadError) ? "offline" : "error"} message={loadError} onAction={() => void load()} title="Preferences couldn’t refresh" /> : null}
      {form ? (
        <>
          <View style={styles.toggleRow}>
            <View style={styles.toggleCopy}>
              <Text variant="label" style={typeStyles.rowLabel}>Open to meeting people</Text>
            </View>
            <MotionSwitch accessibilityLabel="Open to meeting people" disabled={saving} onValueChange={(enabled) => update("enabled", enabled)} value={form.enabled} />
          </View>
          {pausedInPrivacy ? (
            <Text style={typeStyles.caption}>Introductions are paused in Privacy settings.</Text>
          ) : null}
          <View style={styles.fields}>
            <NoaField editable={!saving} label="Conversation topics" maxLength={780} onChangeText={(value) => update("topics", value)} placeholder="AI, street photography, design" value={form.topics} />
            <NoaField editable={!saving} label="Activities" maxLength={780} onChangeText={(value) => update("activities", value)} placeholder="Coffee, gallery visits, walking" value={form.activities} />
            <Text variant="small" style={typeStyles.caption}>Separate topics and activities with commas.</Text>
            <NoaField editable={!saving} label="Typical availability" maxLength={120} onChangeText={(value) => update("availability", value)} placeholder="Most weekends after lunch" value={form.availability} />
            <NoaField editable={!saving} label="Area or online" maxLength={100} onChangeText={(value) => update("location", value)} placeholder="Your city, neighborhood, or online" value={form.location} />
            <NoaField autoCapitalize="none" autoCorrect={false} editable={!saving} label="Circle code (optional)" maxLength={32} onChangeText={(value) => update("circle", value)} placeholder="A code shared by your group" value={form.circle} />
            <Text variant="small" style={typeStyles.caption}>Meet only people with the same code.</Text>
          </View>
          <View style={styles.privacy}>
            <Ionicons color={colors.forest} name="lock-closed-outline" size={18} />
            <Text style={[typeStyles.caption, styles.privacyCopy]}>Noa uses these preferences to find people. You choose what to share.</Text>
          </View>
          {saveError ? <Text accessibilityRole="alert" style={typeStyles.error}>{saveError}</Text> : null}
          {notice ? <View accessibilityLiveRegion="polite"><Text style={typeStyles.caption}>{notice}</Text></View> : null}
          <Button disabled={!changed} loading={saving} onPress={() => void save()} variant="primary">Save</Button>
        </>
      ) : null}
    </EditorialPage>
  );
}

const styles = StyleSheet.create({
  toggleRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, justifyContent: "space-between", paddingVertical: spacing.md, paddingHorizontal: 15, minHeight: 70, backgroundColor: colors.mist, borderRadius: 16 },
  toggleCopy: { flex: 1, gap: 4 },
  fields: { gap: spacing.lg },
  privacy: { alignItems: "flex-start", flexDirection: "row", gap: spacing.sm },
  privacyCopy: { flex: 1 },
});
