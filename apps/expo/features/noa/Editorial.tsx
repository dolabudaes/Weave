import type { ComponentProps, ReactNode } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Redirect, useRouter, type Href } from "expo-router";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type RefreshControlProps, type TextInputProps } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text } from "@/components/ui/Text";
import { Reveal } from "@/components/motion/Reveal";
import { useSession } from "@/features/auth/session";
import { useResponsive } from "@/hooks/useResponsive";
import { colors, fonts, spacing } from "@/theme/tokens";

export function EditorialPage({
  fallback = "/ai",
  title,
  description,
  children,
  overlay,
  refreshControl,
  onBack,
}: {
  fallback?: Href;
  title: string;
  description?: string;
  children: ReactNode;
  overlay?: ReactNode;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  onBack?: () => void;
}) {
  const router = useRouter();
  const { pagePadding } = useResponsive();
  const { loading, session, startupError, user } = useSession();

  if (loading) {
    return <SafeAreaView style={[styles.page, styles.center]}><ActivityIndicator color={colors.forest} accessibilityLabel="Loading Weave" /></SafeAreaView>;
  }
  if (startupError) return <Redirect href="/" />;
  if (!session) return <Redirect href="/login" />;
  if (!user?.profile?.onboarding_completed) return <Redirect href="/onboarding" />;

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(fallback);
  };

  return (
    <SafeAreaView edges={["top", "bottom", "left", "right"]} style={styles.page}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.page}>
        <View style={[styles.rail, styles.back, { paddingHorizontal: pagePadding }]}>
          <IconButton icon="arrow-back" label="Go back" onPress={onBack ?? goBack} />
        </View>
        <ScrollView
          contentContainerStyle={[styles.rail, styles.content, { paddingHorizontal: pagePadding }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
          showsVerticalScrollIndicator={false}
        >
          <Reveal style={styles.intro}>
            <Text accessibilityRole="header" variant="hero" style={typeStyles.title}>{title}</Text>
            {description ? <Text style={typeStyles.description}>{description}</Text> : null}
          </Reveal>
          {children}
        </ScrollView>
        {overlay}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type Icon = ComponentProps<typeof Ionicons>["name"];

export function IconButton({ icon, label, onPress, disabled = false }: { icon: Icon; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.icon, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <Ionicons color={colors.forest} name={icon} size={21} />
    </Pressable>
  );
}

export function EditorialRow({ detail, icon, label, onPress }: { detail?: string; icon: Icon; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <View style={styles.rowIcon}><Ionicons color={colors.forest} name={icon} size={19} /></View>
      <View style={styles.rowCopy}>
        <Text variant="label" style={typeStyles.rowLabel}>{label}</Text>
        {detail ? <Text variant="small" style={typeStyles.caption}>{detail}</Text> : null}
      </View>
      <Ionicons color={colors.muted} name="chevron-forward" size={17} />
    </Pressable>
  );
}

export function NoaField({ label, multiline, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text variant="label">{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        multiline={multiline}
        placeholderTextColor={colors.muted}
        style={[styles.input, multiline && styles.multiline]}
      />
    </View>
  );
}

export const typeStyles = StyleSheet.create({
  title: {
    color: colors.ink,
    fontFamily: fonts.display,
    fontSize: 34,
    fontWeight: "600",
    lineHeight: 40,
    letterSpacing: -0.9,
  },
  subtitle: {
    color: colors.ink,
    fontFamily: fonts.display,
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 28,
    letterSpacing: -0.4,
  },
  description: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  rowLabel: { color: colors.ink, fontSize: 15, lineHeight: 21, fontWeight: "600" },
  caption: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  overline: { color: colors.forest, fontSize: 11, lineHeight: 16, letterSpacing: 1.2, fontWeight: "700", textTransform: "uppercase" },
  error: { color: colors.warning, fontSize: 13, lineHeight: 19 },
});

const styles = StyleSheet.create({
  page: { backgroundColor: colors.parchment, flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  rail: { alignSelf: "center", maxWidth: 680, width: "100%" },
  back: { paddingTop: spacing.sm },
  content: { paddingTop: spacing.sm, paddingBottom: 32, gap: spacing.lg },
  intro: { gap: spacing.sm },
  icon: {
    alignItems: "center",
    borderRadius: 22,
    backgroundColor: colors.surface,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  row: {
    minHeight: 64,
    paddingVertical: spacing.sm,
    borderTopColor: colors.line,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.md,
  },
  rowIcon: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.mist, alignItems: "center", justifyContent: "center" },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  pressed: { opacity: 0.63 },
  disabled: { opacity: 0.4 },
  field: { gap: 6 },
  input: {
    minHeight: 46,
    paddingVertical: 11,
    paddingHorizontal: 13,
    borderRadius: 12,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontFamily: fonts.sans,
    fontSize: 15,
    lineHeight: 22,
  },
  multiline: { minHeight: 78, textAlignVertical: "top" },
});
