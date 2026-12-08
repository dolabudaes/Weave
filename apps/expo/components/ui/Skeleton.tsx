import { useEffect } from "react";
import { Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useAnimatedValue, useNativeDriver, useReducedMotion } from "@/components/motion/useMotion";
import { colors, motion, radius, spacing } from "@/theme/tokens";

type Props = {
  rows?: number;
  photo?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Skeleton({ rows = 3, photo = false, style }: Props) {
  const reduced = useReducedMotion();
  const highlight = useAnimatedValue(0.7);

  useEffect(() => {
    if (reduced) {
      highlight.setValue(1);
      return;
    }
    const timing = (toValue: number, duration: number) => Animated.timing(highlight, {
      toValue,
      duration,
      easing: Easing.inOut(Easing.sin),
      useNativeDriver,
      isInteraction: false,
    });
    const settling = Animated.sequence([
      Animated.loop(Animated.sequence([timing(1, motion.duration.skeletonPulse), timing(0.7, motion.duration.skeletonPulse)]), { iterations: 2, resetBeforeIteration: false }),
      timing(1, motion.duration.page),
    ]);
    settling.start();
    return () => settling.stop();
  }, [highlight, reduced]);

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[styles.lines, style, { opacity: highlight }]}
    >
      {photo ? <View style={styles.photo} /> : null}
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={[styles.line, { width: index % 3 === 0 ? "72%" : index % 3 === 1 ? "100%" : "86%" }]} />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  lines: { gap: spacing.sm },
  photo: { aspectRatio: 2, borderRadius: radius.lg, backgroundColor: colors.surface },
  line: { height: 12, borderRadius: radius.pill, backgroundColor: colors.line },
});
