import { useEffect } from "react";
import { Animated, Pressable, StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { colors, radius } from "@/theme/tokens";

type Props = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel: string;
};

export function MotionSwitch({ value, onValueChange, disabled = false, accessibilityLabel }: Props) {
  const reduced = useReducedMotion();
  const progress = useAnimatedValue(value ? 1 : 0);

  useEffect(() => {
    if (reduced) {
      progress.setValue(value ? 1 : 0);
      return;
    }
    const transition = springTo(progress, value ? 1 : 0, "settle");
    transition.start();
    return () => transition.stop();
  }, [progress, reduced, value]);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => { tactileFeedback("selection"); onValueChange(!value); }}
      style={[styles.touchTarget, disabled && styles.disabled]}
    >
      <View style={styles.track}>
        <Animated.View pointerEvents="none" style={[styles.on, { opacity: progress }]} />
        <Animated.View
          pointerEvents="none"
          style={[styles.thumb, { transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 18] }) }] }]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  touchTarget: {
    width: 55,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  track: {
    width: 46,
    height: 28,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.oat,
    justifyContent: "center",
  },
  on: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.forest,
    borderRadius: radius.pill,
  },
  thumb: {
    position: "absolute",
    left: 3,
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    backgroundColor: colors.paper,
  },
  disabled: { opacity: 0.48 },
});
