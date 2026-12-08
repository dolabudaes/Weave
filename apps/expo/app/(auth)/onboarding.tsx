import React from "react";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { EmailVerification } from "@/components/auth/EmailVerification";
import { LegalLinks } from "@/components/legal";
import { Reveal } from "@/components/motion/Reveal";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { WeaveLogo } from "@/components/social/WeaveLogo";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { activityHref, activityIdParam } from "@/features/activities/models";
import { useSession } from "@/features/auth/session";
import { deviceTimeZone, DiscoveryFields, initialDiscovery } from "@/features/discovery/DiscoveryFields";
import { useResponsive } from "@/hooks/useResponsive";
import { colors, layout, radius, spacing } from "@/theme/tokens";

export default function OnboardingScreen() {
  const { api, loading, logout, refreshMe, session, user } = useSession();
  const params = useLocalSearchParams<{ activityId?: string }>();
  const activityId = activityIdParam(params.activityId);
  const target = activityId ? activityHref(activityId) : "/home";
  const { pagePadding } = useResponsive();
  const [accepted, setAccepted] = React.useState(false);
  const [discoverable, setDiscoverable] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const [setup, setSetup] = React.useState(initialDiscovery);
  const [advanced, setAdvanced] = React.useState(false);
  const working = React.useRef(false);
  const animateLayout = useLayoutMotion();

  if (loading) return <SafeAreaView style={styles.page}><ScreenState kind="loading" title="Loading your account…" /></SafeAreaView>;
  if (!session) return <Redirect href={activityId ? { pathname: "/login", params: { activityId } } : "/login"} />;
  if (user?.profile?.onboarding_completed) return <Redirect href={target} />;

  const finish = async (withPreferences = true) => {
    if (working.current || !accepted) return;
    working.current = true;
    setPending(true);
    setError("");
    try {
      await api.request("/me/onboarding", {
        method: "POST",
        body: JSON.stringify({ age_confirmed: true, terms_accepted: true, discoverable,
          ...(withPreferences && advanced ? { ...setup, time_zone: deviceTimeZone() } : {}),
        }),
      });
      await refreshMe();
      router.replace(target);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't finish setup.");
    } finally {
      working.current = false;
      setPending(false);
    }
  };

  const deleteAccount = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await api.request("/me", { method: "DELETE" });
      await logout();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't delete the account.");
    } finally {
      setPending(false);
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.wrapper, { paddingHorizontal: pagePadding }]}>
        <WeaveLogo size="large" />
        {confirmDelete ? (
          <>
            <Text variant="title" style={styles.center}>Delete your Weave account?</Text>
            <Text muted style={styles.center}>Your account and its data will be removed permanently.</Text>
            <Button disabled={pending} onPress={deleteAccount} variant="primary">
              {pending ? "Deleting…" : "Permanently delete account"}
            </Button>
            <Button disabled={pending} onPress={() => setConfirmDelete(false)} variant="ghost">Cancel</Button>
          </>
        ) : (
          <>
            {user && !user.email_verified ? <EmailVerification email={user.email} /> : (
              <>
              <Reveal style={styles.intro}>
                <Text accessibilityRole="header" variant="display">Make it yours.</Text>
              </Reveal>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: accepted }}
              onPress={() => setAccepted(!accepted)}
              style={styles.check}
            >
              <Ionicons color={accepted ? colors.forest : colors.muted} name={accepted ? "checkbox" : "square-outline"} size={24} />
              <Text style={styles.checkLabel}>I’m at least 18 and agree to the Community Rules.</Text>
            </Pressable>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: discoverable }}
              onPress={() => setDiscoverable(!discoverable)}
              style={styles.check}
            >
              <Ionicons color={discoverable ? colors.forest : colors.muted} name={discoverable ? "checkbox" : "square-outline"} size={24} />
              <Text style={styles.checkLabel}>Let people find me by name.</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} style={styles.optional}
              onPress={() => { animateLayout(); setAdvanced((value) => !value); }}>
              <View style={styles.optionalCopy}>
                <Text variant="label">Add interests and a city</Text>
              </View>
              <Ionicons name={advanced ? "chevron-up" : "chevron-down"} size={19} color={colors.forest} />
            </Pressable>
            {advanced ? <View style={styles.preferences}><DiscoveryFields value={setup} onChange={setSetup} /></View> : null}
            <Button disabled={!accepted} loading={pending} onPress={() => void finish()} variant="primary">
              Continue
            </Button>
            {advanced ? <Button disabled={!accepted || pending} onPress={() => void finish(false)} variant="ghost">Skip for now</Button> : null}
              </>
            )}
            <LegalLinks />
            <Button disabled={pending} onPress={() => void logout().catch(() => setError("Couldn't clear the saved session."))} variant="ghost">
              Log out
            </Button>
            <Button disabled={pending} onPress={() => { setError(""); setConfirmDelete(true); }} variant="ghost">Delete account</Button>
          </>
        )}
        {error ? <Text accessibilityRole="alert" variant="small">{error}</Text> : null}
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  wrapper: {
    flexGrow: 1, gap: spacing.md,
    maxWidth: layout.screenMax, width: "100%", alignSelf: "center", paddingVertical: spacing.xxl,
  },
  center: { textAlign: "center" },
  intro: { gap: spacing.sm, paddingTop: spacing.xxl, paddingBottom: spacing.md },
  check: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface },
  checkLabel: { flexShrink: 1 },
  optional: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 52, paddingVertical: spacing.sm },
  optionalCopy: { flex: 1, gap: spacing.xs },
  preferences: { paddingBottom: spacing.lg },
});
