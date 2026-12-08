import { Animated, Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { Text } from "@/components/ui/Text";
import { colors, radius, spacing } from "@/theme/tokens";

type Props = {
  label: string;
  tone?: "stable" | "recent" | "soft";
  selected?: boolean;
  onPress?: () => void;
  style?: ViewStyle;
};

export function InterestChip({ label, tone = "soft", selected, onPress, style }: Props) {
  const reduced = useReducedMotion();
  const scale = useAnimatedValue(1);
  const active = selected ? "recent" : tone;
  const copy = <Text variant="small" style={active === "recent" ? styles.recentText : styles.text}>{label}</Text>;
  if (!onPress) return <View style={[styles.chip, styles[tone], style]}>{copy}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={() => { tactileFeedback("selection"); onPress(); }}
      onPressIn={() => { if (!reduced) springTo(scale, 0.94, "press").start(); }}
      onPressOut={() => { if (!reduced) springTo(scale, 1, "press").start(); }}
      style={({ pressed }) => [pressed && styles.pressed, style]}>
      <Animated.View style={[styles.chip, styles[active], styles.selectable, { transform: [{ scale: reduced ? 1 : scale }] }]}>{copy}</Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    justifyContent: "center",
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
  },
  stable: {
    backgroundColor: colors.soft,
  },
  recent: {
    backgroundColor: colors.accentSoft,
  },
  soft: {
    backgroundColor: colors.soft,
  },
  text: {
    color: colors.muted,
  },
  recentText: {
    color: colors.forest,
    fontWeight: "600",
  },
  pressed: {
    opacity: 0.7,
  },
  selectable: { minHeight: 44 },
});
