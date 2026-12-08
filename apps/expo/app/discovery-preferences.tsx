import { useCallback, useRef, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { MotionSwitch } from "@/components/ui/MotionSwitch";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { deviceTimeZone, DiscoveryFields, discoveryPreferencesPath, type DiscoveryPreferences } from "@/features/discovery/DiscoveryFields";
import { EditorialPage, IconButton } from "@/features/noa/Editorial";
import { colors, spacing } from "@/theme/tokens";

const privacyDetails = {
  city: {
    title: "Your city",
    description: "Your Discovery city stays private. Weave uses the city you enter to suggest nearby plans.",
  },
  use_activity_history: {
    title: "Use activity history",
    description: "When recommendations are personalized, Weave uses activities you save or join to suggest other activities. Your activity sharing stays the same.",
  },
  use_shared_posts_for_matching: {
    title: "Use shared posts for matching",
    description: "Weave’s servers use topics from shared posts that are used in your profile to help Noa suggest people. Private posts stay private.",
  },
} as const;

type PrivacyTopic = keyof typeof privacyDetails;

export default function DiscoveryPreferencesScreen() {
  const { api, session, user } = useSession();
  const router = useRouter();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const [form, setForm] = useState<DiscoveryPreferences>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [privacy, setPrivacy] = useState<{ topic: PrivacyTopic; enable: boolean; open: boolean }>();
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(false);
  const ready = Boolean(session && user?.profile.onboarding_completed);

  useFocusEffect(useCallback(() => {
    if (!ready) return;
    let active = true;
    const controller = new AbortController();
    setError("");
    void api.request<DiscoveryPreferences>(discoveryPreferencesPath, { signal: controller.signal })
      .then((preferences) => { if (active) setForm(preferences); })
      .catch((failure) => { if (active) setError(failure instanceof Error ? failure.message : "Couldn’t load preferences."); });
    return () => { active = false; controller.abort(); };
  }, [api, attempt, ready]));

  async function save(clear = false) {
    if (pending.current || !form) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api.request<DiscoveryPreferences>(discoveryPreferencesPath, clear ? { method: "DELETE" }
        : { method: "PUT", body: JSON.stringify({ ...form, time_zone: deviceTimeZone() }) });
      setForm(result);
      setConfirm(false);
      setNotice(clear ? "Discovery cleared." : "Saved.");
      if (!clear && from === "nearby" && result.city) {
        if (router.canGoBack()) router.back();
        else router.replace({ pathname: "/discover", params: { order: "nearby" } });
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t save preferences.");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function openPrivacy(topic: PrivacyTopic, enable = false) {
    setPrivacy({ topic, enable, open: true });
  }

  function closePrivacy() {
    setPrivacy((current) => current && { ...current, open: false });
  }

  function toggle(topic: Exclude<PrivacyTopic, "city">, value: boolean) {
    if (value) openPrivacy(topic, true);
    else setForm((current) => current && { ...current, [topic]: false });
  }

  function enable() {
    if (privacy && privacy.topic !== "city") {
      const topic = privacy.topic;
      setForm((current) => current && { ...current, [topic]: true });
    }
    closePrivacy();
  }

  return <EditorialPage title="Discovery" fallback={from === "nearby" ? "/discover" : "/profile"}>
    {form ? <View style={styles.content}>
      <DiscoveryFields value={form} onChange={(draft) => setForm({ ...form, ...draft })}
        onCityInfo={() => openPrivacy("city")} />
      <View>
        <Text accessibilityRole="header" variant="heading" style={styles.sectionTitle}>Personalization</Text>
        <View style={styles.setting}>
          <Text style={styles.label}>Personalized recommendations</Text>
          <MotionSwitch accessibilityLabel="Personalized recommendations" disabled={saving} value={form.personalize}
            onValueChange={(personalize) => setForm({ ...form, personalize })} />
        </View>
        {(["use_activity_history", "use_shared_posts_for_matching"] as const).map((topic) => {
          const { title } = privacyDetails[topic];
          return <View key={topic} style={styles.setting}>
            <Text style={styles.label}>{title}</Text>
            <IconButton icon="information-circle-outline" label={`About ${title.toLowerCase()}`}
              onPress={() => openPrivacy(topic)} />
            <MotionSwitch accessibilityLabel={title} disabled={saving}
              value={form[topic]} onValueChange={(value) => toggle(topic, value)} />
          </View>;
        })}
      </View>
      {notice ? <Toast message={notice} tone="success" /> : null}
      {error && !confirm ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Button variant="primary" loading={saving && !confirm} disabled={saving} onPress={() => void save()}>Save</Button>
      <Button variant="ghost" disabled={saving} onPress={() => { setError(""); setConfirm(true); }}>Clear preferences</Button>
      <BottomSheet visible={confirm} accessibilityLabel="Clear preferences" dismissible={!saving} onClose={() => setConfirm(false)}>
        <Text accessibilityRole="header" variant="title">Clear preferences?</Text>
        <Text>Clears your city and availability, unfollows your interests and turns off personalization and matching permissions.</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button variant="primary" loading={saving} onPress={() => void save(true)}>Clear preferences</Button>
        <Button variant="ghost" disabled={saving} onPress={() => setConfirm(false)}>Cancel</Button>
      </BottomSheet>
      {privacy ? <BottomSheet accessibilityLabel={privacyDetails[privacy.topic].title} visible={privacy.open} onClose={closePrivacy}>
        <Text accessibilityRole="header" variant="title">{privacyDetails[privacy.topic].title}</Text>
        <Text>{privacyDetails[privacy.topic].description}</Text>
        {privacy.enable ? <Button variant="primary" onPress={enable}>Turn on</Button> : null}
        <Button variant="ghost" onPress={closePrivacy}>{privacy.enable ? "Cancel" : "Done"}</Button>
      </BottomSheet> : null}
    </View> : error ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => setAttempt((value) => value + 1)} />
      : <ScreenState kind="loading" title="Loading preferences…" />}
  </EditorialPage>;
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg },
  sectionTitle: { marginBottom: spacing.xs },
  setting: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: spacing.xs },
  label: { flex: 1, minWidth: 0 },
  error: { color: colors.rust },
});
