import { useEffect, useState } from "react";
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { easeTo, springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { colors, motion, radius, spacing } from "@/theme/tokens";
import { Text } from "./Text";

type Tone = "success" | "error" | "neutral";

type Props = {
  message: string;
  tone?: Tone;
  duration?: number;
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
};

export function Toast({ message, tone = "neutral", duration, onDismiss, style }: Props) {
  const reduced = useReducedMotion();
  const [previous, setPrevious] = useState({ message, tone });
  const opacity = useAnimatedValue(message ? 1 : 0);
  const shift = useAnimatedValue(0);

  useEffect(() => {
    if (message) setPrevious({ message, tone });
  }, [message, tone]);

  useEffect(() => {
    if (reduced) {
      opacity.setValue(message ? 1 : 0);
      shift.setValue(0);
      if (!message) setPrevious({ message: "", tone });
      return;
    }

    if (message) shift.setValue(6);
    const transition = Animated.parallel([
      easeTo(opacity, message ? 1 : 0, motion.duration.quick),
      springTo(shift, message ? 0 : -3),
    ]);
    transition.start(({ finished }) => {
      if (finished && !message) setPrevious({ message: "", tone });
    });
    return () => transition.stop();
  }, [message, opacity, reduced, shift, tone]);

  useEffect(() => {
    if (!message || !duration || !onDismiss) return;
    const timeout = setTimeout(onDismiss, duration);
    return () => clearTimeout(timeout);
  }, [duration, message, onDismiss]);

  const display = message ? { message, tone } : previous;
  if (!display.message) return null;
  const warning = display.tone === "error";
  return (
    <Animated.View
      aria-hidden={!message}
      accessibilityLiveRegion={warning ? "assertive" : "polite"}
      accessibilityRole={warning ? "alert" : undefined}
      style={[styles.toast, warning && styles.warning, style, { opacity, transform: [{ translateY: shift }] }]}
    >
      <Ionicons
        name={warning ? "alert-circle-outline" : display.tone === "success" ? "checkmark-circle-outline" : "information-circle-outline"}
        color={warning ? colors.rust : colors.forest}
        size={19}
      />
      <Text variant="small" style={[styles.copy, warning && styles.warningCopy]}>{display.message}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.mist,
  },
  warning: { backgroundColor: colors.dangerBg },
  copy: { flexShrink: 1, color: colors.forest },
  warningCopy: { color: colors.rust },
});
