import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Animated, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { tactileFeedback } from "@/components/motion/haptics";
import { springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { colors, radius, spacing } from "@/theme/tokens";
import { Text } from "./Text";

type Props = {
  children: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  loading?: boolean;
  success?: boolean;
  magnetic?: boolean;
  haptic?: boolean;
  accessibilityLabel?: string;
  variant?: "primary" | "secondary" | "ghost" | "link";
  style?: StyleProp<ViewStyle>;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function Button({
  children,
  disabled = false,
  loading = false,
  success = false,
  magnetic = false,
  haptic,
  accessibilityLabel,
  onPress,
  variant = "secondary",
  style,
}: Props) {
  const reduced = useReducedMotion();
  const scale = useAnimatedValue(1);
  const magnetX = useAnimatedValue(0);
  const magnetY = useAnimatedValue(0);
  const feedbackSize = useAnimatedValue(1);
  const magneticOrigin = useRef<{ x: number; y: number }>(null);
  const [pressed, setPressed] = useState(false);
  const disabledOrLoading = disabled || loading;
  const primary = variant === "primary";
  const statusColor = primary ? colors.onAccent : colors.forest;

  useEffect(() => {
    if (success && !loading) tactileFeedback("success");
  }, [loading, success]);

  useEffect(() => {
    if ((!loading && !success) || reduced) return;

    feedbackSize.setValue(0.65);
    const indicator = springTo(feedbackSize, 1, "press");
    indicator.start();
    return () => indicator.stop();
  }, [feedbackSize, loading, reduced, success]);

  useEffect(() => {
    if (!reduced) return;
    scale.setValue(1);
    magnetX.setValue(0);
    magnetY.setValue(0);
  }, [magnetX, magnetY, reduced, scale]);

  function disarmMagnet() {
    magneticOrigin.current = null;
    if (reduced) return;
    Animated.parallel([springTo(magnetX, 0, "press"), springTo(magnetY, 0, "press")]).start();
  }

  function press(next: boolean) {
    setPressed(next);
    if (!reduced) springTo(scale, next ? 0.968 : 1, "press").start();
  }

  return (
    <AnimatedPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled: disabledOrLoading }}
      disabled={disabledOrLoading}
      onPress={onPress ? () => { if (haptic ?? primary) tactileFeedback("selection"); onPress(); } : undefined}
      onPressIn={() => press(true)}
      onPressOut={() => press(false)}
      onPointerLeave={magnetic ? disarmMagnet : undefined}
      onPointerMove={magnetic && Platform.OS === "web" && !reduced && !disabledOrLoading ? (event) => {
        const { pageX, pageY, pointerType } = event.nativeEvent;
        if (pointerType !== "mouse") return;
        magneticOrigin.current ??= { x: pageX, y: pageY };
        magnetX.setValue(Math.max(-3, Math.min(3, (pageX - magneticOrigin.current.x) * 0.07)));
        magnetY.setValue(Math.max(-2, Math.min(2, (pageY - magneticOrigin.current.y) * 0.09)));
      } : undefined}
      style={[
        styles.button,
        styles[variant],
        pressed && styles.pressed,
        disabled && !loading && styles.disabled,
        style,
        { transform: [{ translateX: magnetX }, { translateY: magnetY }, { scale }] },
      ]}
    >
      <View style={styles.content}>
        {loading || success ? (
          <Animated.View accessible={false} style={{ transform: [{ scale: reduced ? 1 : feedbackSize }] }}>
            {loading ? <ActivityIndicator size="small" color={statusColor} /> : <Ionicons name="checkmark" size={17} color={statusColor} />}
          </Animated.View>
        ) : null}
        <Text variant="label" style={primary ? styles.primaryText : styles.secondaryText}>{children}</Text>
      </View>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
  },
  primary: {
    backgroundColor: colors.accent,
  },
  secondary: {
    backgroundColor: colors.surface,
    borderColor: colors.lineStrong,
    borderWidth: StyleSheet.hairlineWidth,
  },
  ghost: {
    backgroundColor: "transparent",
  },
  link: {
    backgroundColor: "transparent",
    paddingHorizontal: spacing.sm,
  },
  content: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  primaryText: {
    color: colors.onAccent,
    fontWeight: "600",
    textAlign: "center",
  },
  secondaryText: {
    color: colors.forest,
    fontWeight: "600",
    textAlign: "center",
  },
  pressed: {
    opacity: 0.82,
  },
  disabled: {
    opacity: 0.46,
  },
});
