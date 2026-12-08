import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { Redirect, useLocalSearchParams } from "expo-router";
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text as NativeText, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { LegalLinks } from "@/components/legal";
import { PasswordRecovery } from "@/components/auth/PasswordRecovery";
import { Reveal } from "@/components/motion/Reveal";
import { FreeRail } from "@/components/motion/FreeRail";
import { useReducedMotion } from "@/components/motion/useMotion";
import { WeaveLogo } from "@/components/social/WeaveLogo";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { activityHref, activityIdParam } from "@/features/activities/models";
import { useResponsive } from "@/hooks/useResponsive";
import { editorialPhotos } from "@/theme/editorialPhotography";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import type { Session } from "@/types/weave";

const photos = [editorialPhotos.coffee, editorialPhotos.gallery, editorialPhotos.cycling];
const fieldPlaceholder = colors.muted;

export default function LoginScreen() {
  const { api, loading, saveSession, session, startupError, user } = useSession();
  const params = useLocalSearchParams<{ activityId?: string }>();
  const activityId = activityIdParam(params.activityId);
  const { width } = useResponsive();
  const reduced = useReducedMotion();
  const [mode, setMode] = React.useState<"login" | "register" | "recover">("login");
  const [email, setEmail] = React.useState("");
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [visible, setVisible] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [panel, setPanel] = React.useState(0);
  const gallery = React.useRef<ScrollView>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const inFlight = React.useRef(false);
  const emailInput = React.useRef<TextInput>(null);
  const usernameInput = React.useRef<TextInput>(null);
  const passwordInput = React.useRef<TextInput>(null);
  const registering = mode === "register";
  const wide = width >= 860;
  const compactDesktop = wide && width < 1024;
  const photoWidth = Math.min(358, Math.round(width * 0.68));
  const slideWidth = photoWidth + spacing.sm;

  if (loading || startupError) return <Redirect href="/" />;
  if (session && user) {
    if (!user.profile.onboarding_completed) {
      return <Redirect href={activityId ? { pathname: "/onboarding", params: { activityId } } : "/onboarding"} />;
    }
    return <Redirect href={activityId ? activityHref(activityId) : "/home"} />;
  }

  async function submit() {
    if (mode === "recover" || inFlight.current) return;
    if (!email.trim()) {
      setError(registering ? "Enter an email address." : "Enter your email or username.");
      emailInput.current?.focus();
      return;
    }
    if (registering && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError("Enter a valid email address.");
      emailInput.current?.focus();
      return;
    }
    if (registering && !/^[a-zA-Z0-9_]{2,32}$/.test(username.trim())) {
      setError("Use 2–32 letters, numbers or underscores for your username.");
      usernameInput.current?.focus();
      return;
    }
    if (!password || (registering && password.length < 8)) {
      setError(registering ? "Use at least 8 characters for your password." : "Enter your password.");
      passwordInput.current?.focus();
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      const body = registering ? { email: email.trim(), username: username.trim(), password } : { email: email.trim(), password };
      const data = await api.request<Session>(`/auth/${mode}`, { body: JSON.stringify(body), method: "POST" }, false);
      await saveSession(data);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : registering ? "Couldn’t create your account." : "Couldn’t sign in.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  function switchMode() {
    setError("");
    setNotice("");
    setPassword("");
    setVisible(false);
    setMode(registering ? "login" : "register");
  }

  return (
    <SafeAreaView style={styles.page}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.page}>
        <ScrollView contentContainerStyle={[styles.wrapper, wide && styles.wrapperWide]} keyboardShouldPersistTaps="handled">
          <View style={[styles.layout, wide && styles.layoutWide]}>
            <Reveal style={[styles.hero, wide && styles.heroWide]}>
              <WeaveLogo size="large" />
              <Text accessibilityRole="header" style={[styles.heroTitle, wide && styles.heroTitleWide, compactDesktop && styles.heroTitleCompact]} variant="display">
                Meet through{"\n"}shared interests<NativeText style={styles.period}>.</NativeText>
              </Text>
              {wide ? (
                <View style={styles.photoSpread}>
                  <View style={styles.coverFrame}>
                    <Image accessible={false} source={photos[0].source} style={styles.cover} />
                  </View>
                  <View style={styles.photoStack}>
                    {photos.slice(1).map(({ label, source }) => <View key={label} style={styles.coverFrame}>
                      <Image accessible={false} source={source} style={styles.cover} />
                    </View>)}
                  </View>
                </View>
              ) : (
                <>
                  <FreeRail scrollRef={gallery} style={styles.photoScroll} contentStyle={styles.photoScrollContent}
                    onScroll={({ nativeEvent }) => setPanel(Math.min(photos.length - 1, Math.max(0, Math.round(nativeEvent.contentOffset.x / slideWidth))))}>
                    {photos.map(({ label, source }, index) => <Image key={label} accessible={false} source={source}
                      style={[styles.slide, { width: photoWidth }, index % 2 === 1 && styles.slideOffset]} />)}
                  </FreeRail>
                  <View style={styles.pager}>
                    {photos.map(({ label }, index) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={`Show ${label.toLowerCase()} photo`}
                      accessibilityState={{ selected: index === panel }} style={styles.pageControl}
                      onPress={() => gallery.current?.scrollTo({ x: index * slideWidth, animated: !reduced })}>
                      <View style={[styles.pageDot, index === panel && styles.pageDotOn]} />
                    </Pressable>)}
                  </View>
                </>
              )}
            </Reveal>

            <Reveal index={1} style={[styles.form, wide && styles.formWide, compactDesktop && styles.formCompact]}>
              {mode === "recover" ? <PasswordRecovery initialEmail={email} onBack={() => setMode("login")} onReset={(address) => {
                setEmail(address);
                setPassword("");
                setNotice("Password updated. Sign in with your new password.");
                setMode("login");
              }} /> : <>
              <Text accessibilityRole="header" variant="title" style={styles.formTitle}>
                {registering ? "Create your account" : "Sign in"}
              </Text>
              <TextInput
                ref={emailInput}
                accessibilityLabel={registering ? "Email" : "Email or username"}
                autoComplete={registering ? "email" : "username"}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!submitting}
                keyboardType="email-address"
                onChangeText={setEmail}
                onSubmitEditing={() => registering ? usernameInput.current?.focus() : passwordInput.current?.focus()}
                placeholder={registering ? "Email" : "Email or username"}
                placeholderTextColor={fieldPlaceholder}
                returnKeyType="next"
                style={styles.input}
                value={email}
              />
              {registering ? (
                <TextInput ref={usernameInput} accessibilityLabel="Username" autoComplete="username" autoCapitalize="none"
                  autoCorrect={false} editable={!submitting} onChangeText={setUsername}
                  onSubmitEditing={() => passwordInput.current?.focus()} placeholder="Username" placeholderTextColor={fieldPlaceholder}
                  returnKeyType="next" style={styles.input} value={username} />
              ) : null}
              <View style={styles.passwordRow}>
                <TextInput ref={passwordInput} accessibilityLabel="Password"
                  autoComplete={registering ? "new-password" : "current-password"} autoCapitalize="none"
                  autoCorrect={false} editable={!submitting} onChangeText={setPassword}
                  onSubmitEditing={() => void submit()} placeholder="Password" placeholderTextColor={fieldPlaceholder}
                  returnKeyType="go" secureTextEntry={!visible} style={[styles.input, styles.password]} value={password} />
                <Pressable accessibilityRole="button" accessibilityLabel={visible ? "Hide password" : "Show password"}
                  onPress={() => setVisible((current) => !current)} style={styles.passwordButton}>
                  <Ionicons name={visible ? "eye-off-outline" : "eye-outline"} color={colors.muted} size={20} />
                </Pressable>
              </View>
              {!registering ? <Pressable accessibilityRole="button" disabled={submitting} style={styles.recovery}
                onPress={() => { setError(""); setNotice(""); setVisible(false); setPassword(""); setMode("recover"); }}>
                <Text variant="label" style={styles.switchText}>Forgot password?</Text>
              </Pressable> : null}
              {error ? <Text accessibilityRole="alert" variant="small" style={styles.error}>{error}</Text> : null}
              {notice ? <View accessibilityLiveRegion="polite"><Text variant="small" style={styles.switchText}>{notice}</Text></View> : null}
              <Button loading={submitting} onPress={() => void submit()} variant="primary" style={styles.submit}>
                {registering ? "Create account" : "Sign in"}
              </Button>
              <Pressable accessibilityRole="button" disabled={submitting} onPress={switchMode} style={styles.switch}>
                <Text variant="label" style={styles.switchText}>{registering ? "Back to sign in" : "Create an account"}</Text>
              </Pressable>
              </>}
              <LegalLinks />
            </Reveal>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  wrapper: { flexGrow: 1 },
  wrapperWide: { justifyContent: "center", alignItems: "center", padding: spacing.xxl },
  layout: { width: "100%", maxWidth: 550, alignSelf: "center" },
  layoutWide: { maxWidth: 1112, flexDirection: "row", alignItems: "center", gap: spacing.section },
  hero: { paddingTop: spacing.md, paddingHorizontal: spacing.page, gap: spacing.md, overflow: "hidden" },
  heroWide: { flex: 1, minWidth: 0, paddingHorizontal: 0, gap: spacing.lg },
  heroTitle: { fontSize: 40, lineHeight: 42, letterSpacing: -2.25 },
  heroTitleWide: { fontSize: 61, lineHeight: 62, letterSpacing: -3.5 },
  heroTitleCompact: { fontSize: 48, lineHeight: 50, letterSpacing: -2.6 },
  period: { color: colors.forest },
  photoScroll: { marginRight: -spacing.page },
  photoScrollContent: { gap: spacing.sm, paddingRight: spacing.page, alignItems: "center" },
  slide: { height: 171, borderRadius: radius.lg, backgroundColor: colors.surface },
  slideOffset: { height: 151, marginTop: spacing.lg },
  photoSpread: { flexDirection: "row", height: 328, gap: spacing.md, marginTop: spacing.xs },
  coverFrame: { flex: 1, minWidth: 0, borderRadius: radius.lg, overflow: "hidden", backgroundColor: colors.surface },
  cover: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  photoStack: { width: "31%", flexShrink: 0, gap: spacing.md, marginTop: spacing.xl, marginBottom: spacing.xs },
  pager: { flexDirection: "row", gap: 2, marginTop: -spacing.md },
  pageControl: { minWidth: 44, height: 44, alignItems: "center", justifyContent: "center" },
  pageDot: { width: 6, height: 6, borderRadius: 4, backgroundColor: colors.lineStrong },
  pageDotOn: { width: 19, backgroundColor: colors.forest },
  form: { paddingHorizontal: spacing.page, paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing.sm },
  formWide: { width: 380, padding: spacing.lg },
  formCompact: { width: 320 },
  formTitle: { marginBottom: spacing.xs },
  input: {
    minHeight: 48, color: colors.ink, fontSize: 16, fontFamily: fonts.sans,
    borderRadius: radius.md, paddingHorizontal: 15, backgroundColor: colors.surface,
  },
  passwordRow: { position: "relative" },
  password: { paddingRight: 53 },
  passwordButton: { position: "absolute", right: 3, top: 0, bottom: 0, width: 44, alignItems: "center", justifyContent: "center" },
  submit: { minHeight: 48, marginTop: spacing.xs },
  recovery: { minHeight: 44, alignSelf: "flex-end", justifyContent: "center" },
  switch: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  switchText: { color: colors.forest },
  error: { color: colors.warning },
});
