import { useEffect, type ReactNode } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";
import { motion } from "@/theme/tokens";
import { easeTo, useAnimatedValue, useReducedMotion } from "./useMotion";

type Variant = "rise" | "unfold" | "settle";

type Props = {
  children: ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
  variant?: Variant;
  enabled?: boolean;
  ready?: boolean;
};

const layouts = {
  rise: { y: 12, scale: 1, opacity: 0 },
  unfold: { y: -8, scale: 0.93, opacity: 0.26 },
  settle: { y: 3, scale: 0.98, opacity: 0.12 },
} as const;

export function Reveal({ children, index = 0, style, variant = "rise", enabled = true, ready = true }: Props) {
  const reduced = useReducedMotion();
  const opacity = useAnimatedValue(reduced || !enabled ? 1 : 0);
  const movement = useAnimatedValue(reduced || !enabled ? 1 : 0);
  const from = layouts[variant];
  const startDelay = Math.min(Math.max(index, 0) * motion.stagger, motion.maxStagger);

  useEffect(() => {
    if (reduced || !enabled) {
      opacity.setValue(1);
      movement.setValue(1);
      return;
    }

    opacity.setValue(0);
    movement.setValue(0);
    if (!ready) return;
    const entrance = Animated.parallel([
      easeTo(opacity, 1, motion.duration.base, startDelay),
      easeTo(movement, 1, motion.duration.page, startDelay),
    ]);
    entrance.start();
    return () => entrance.stop();
  }, [enabled, movement, opacity, ready, reduced, startDelay, variant]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: opacity.interpolate({ inputRange: [0, 1], outputRange: [from.opacity, 1], extrapolate: "clamp" }),
          transformOrigin: variant === "unfold" ? "top center" : undefined,
          transform: [
            { translateY: movement.interpolate({ inputRange: [0, 1], outputRange: [from.y, 0] }) },
            { scaleY: movement.interpolate({ inputRange: [0, 1], outputRange: [from.scale, 1] }) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}
