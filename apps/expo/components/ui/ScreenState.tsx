import { Ionicons } from "@expo/vector-icons";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Reveal } from "@/components/motion/Reveal";
import { colors, radius, spacing } from "@/theme/tokens";
import { Button } from "./Button";
import { Skeleton } from "./Skeleton";
import { Text } from "./Text";

type Kind = "loading" | "empty" | "error" | "offline" | "success";
type IconName = keyof typeof Ionicons.glyphMap;

type Props = {
  kind: Kind;
  title?: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: IconName;
  style?: StyleProp<ViewStyle>;
};

const defaults: Record<Kind, { title: string; icon: IconName }> = {
  loading: { title: "Loading…", icon: "ellipsis-horizontal" },
  empty: { title: "Nothing here yet", icon: "leaf-outline" },
  error: { title: "Something went wrong", icon: "alert-circle-outline" },
  offline: { title: "You’re offline", icon: "cloud-offline-outline" },
  success: { title: "Done", icon: "checkmark" },
};

export function ScreenState({ kind, title = defaults[kind].title, message, actionLabel, onAction, icon = defaults[kind].icon, style }: Props) {
  const loading = kind === "loading";
  const warning = kind === "error" || kind === "offline";
  return (
    <Reveal key={kind} enabled={!loading} style={[styles.state, style]} variant="settle">
      <View accessibilityLiveRegion="polite" accessibilityState={{ busy: loading }} style={styles.copy}>
        {!loading ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.icon, warning && styles.warningIcon]}>
            <Ionicons name={icon} size={22} color={warning ? colors.rust : colors.forest} />
          </View>
        ) : null}
        <Text variant={loading ? "label" : "heading"} muted={loading}>{title}</Text>
        {message ? <Text muted style={styles.message}>{message}</Text> : null}
      </View>
      {loading ? <Skeleton style={styles.skeleton} /> : null}
      {actionLabel && onAction ? <Button onPress={onAction}>{actionLabel}</Button> : null}
    </Reveal>
  );
}

const styles = StyleSheet.create({
  state: {
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xxl,
  },
  copy: {
    alignItems: "center",
    gap: spacing.sm,
  },
  icon: {
    width: 46,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.mist,
    marginBottom: spacing.xs,
  },
  warningIcon: {
    backgroundColor: colors.peachSoft,
  },
  message: {
    textAlign: "center",
    maxWidth: 350,
  },
  skeleton: {
    alignSelf: "stretch",
    marginTop: spacing.sm,
  },
});
