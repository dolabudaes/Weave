import { useEffect } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { WeaveGuide } from "@/components/social/WeaveGuide";
import { colors } from "@/theme/tokens";
import { springTo, useAnimatedValue, useAppActive, useNativeDriver, useReducedMotion } from "./useMotion";

export type NoaOrbState = "idle" | "listening" | "thinking" | "searching" | "match" | "responding";

type Props = {
  state: NoaOrbState;
  size?: number;
  activity?: number;
  active?: boolean;
};

const appearances = {
  idle: { halfCycle: 3000, stretch: 0.04, turn: 5, light: 0.56 },
  listening: { halfCycle: 0, stretch: 0.065, turn: 9, light: 0.72 },
  thinking: { halfCycle: 1500, stretch: 0.095, turn: 19, light: 0.82 },
  searching: { halfCycle: 1150, stretch: 0.04, turn: 9, light: 0.76 },
  match: { halfCycle: 0, stretch: 0.16, turn: 13, light: 1 },
  responding: { halfCycle: 610, stretch: 0.04, turn: 4, light: 0.85 },
} as const;

function pulse(value: Animated.Value, toValue: number, duration: number) {
  return Animated.timing(value, {
    toValue,
    duration,
    easing: Easing.inOut(Easing.sin),
    useNativeDriver,
    isInteraction: false,
  });
}

export function NoaOrb({ state, size = 160, activity = 0, active = true }: Props) {
  const reduced = useReducedMotion();
  const appActive = useAppActive();
  const phase = useAnimatedValue(0);
  const orbit = useAnimatedValue(0);
  const inputPulse = useAnimatedValue(0);
  const appearance = appearances[state];
  const movementAllowed = active && appActive && !reduced;

  useEffect(() => {
    if (!movementAllowed) {
      phase.setValue(state === "match" ? 1 : 0);
      orbit.setValue(0);
      return;
    }

    // The ambient and search loops run only while the caller's state is active.
    const { halfCycle } = appearances[state];
    const motion = state === "match"
      ? springTo(phase, 1)
      : halfCycle > 0
        ? Animated.loop(Animated.sequence([pulse(phase, 1, halfCycle), pulse(phase, 0, halfCycle)]), { resetBeforeIteration: false })
        : springTo(phase, 0);

    motion.start();
    const scan = state === "searching"
      ? Animated.loop(Animated.timing(orbit, { toValue: 1, duration: 3100, easing: Easing.linear, useNativeDriver, isInteraction: false }))
      : null;
    if (scan) {
      orbit.setValue(0);
      scan.start();
    }

    return () => {
      motion.stop();
      scan?.stop();
    };
  }, [movementAllowed, orbit, phase, state]);

  useEffect(() => {
    if (!movementAllowed || (state !== "listening" && state !== "responding") || !activity) {
      inputPulse.setValue(0);
      return;
    }
    const feedback = Animated.sequence([pulse(inputPulse, 1, 105), springTo(inputPulse, 0)]);
    feedback.start();
    return () => feedback.stop();
  }, [activity, inputPulse, movementAllowed, state]);

  const haloScale = phase.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1.08] });
  const shapeX = phase.interpolate({ inputRange: [0, 1], outputRange: [1, 1 + appearance.stretch] });
  const shapeY = phase.interpolate({ inputRange: [0, 1], outputRange: [1, 1 - appearance.stretch * 0.4] });
  const bodyTurn = phase.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${appearance.turn}deg`] });
  const touchScale = inputPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.085] });
  const trackRotation = orbit.interpolate({ inputRange: [0, 1], outputRange: ["-24deg", "336deg"] });
  const haloOpacity = phase.interpolate({ inputRange: [0, 1], outputRange: [appearance.light * 0.78, appearance.light] });
  const core = size * 0.65;
  const orbitWidth = size * 0.88;
  const orbitHeight = size * 0.66;

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[styles.root, { width: size, height: size }]}
    >
      <Animated.View style={[styles.layer, { width: size, height: size, opacity: haloOpacity, transform: [{ scale: haloScale }] }]}>
        <View style={[styles.halo, { width: size * 0.83, height: size * 0.83, borderRadius: size / 2 }]} />
      </Animated.View>
      <Animated.View
        style={[
          styles.orbit,
          { width: orbitWidth, height: orbitHeight, borderRadius: size, transform: [{ rotate: trackRotation }, { scale: haloScale }] },
        ]}
      >
        {state === "searching" ? <View style={[styles.signal, { top: -size * 0.023, width: size * 0.047, height: size * 0.047 }]} /> : null}
      </Animated.View>
      <View style={[styles.orbit, styles.secondOrbit, { width: orbitWidth, height: orbitHeight, borderRadius: size }]} />
      <Animated.View
        style={[
          styles.layer,
          { width: core, height: core, transform: [{ scale: touchScale }, { scaleX: shapeX }, { scaleY: shapeY }, { rotate: bodyTurn }] },
        ]}
      >
        <WeaveGuide size={core} />
      </Animated.View>
      {state === "match" ? <View style={[styles.matchPin, { right: size * 0.17, top: size * 0.23, width: size * 0.047, height: size * 0.047 }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    justifyContent: "center",
  },
  layer: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  halo: {
    backgroundColor: colors.accentSoft,
  },
  orbit: {
    position: "absolute",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.storyRing,
  },
  secondOrbit: {
    borderColor: colors.sage,
    transform: [{ rotate: "36deg" }, { scale: 0.94 }],
  },
  signal: {
    position: "absolute",
    left: "50%",
    backgroundColor: colors.accent,
    borderRadius: 99,
  },
  matchPin: {
    position: "absolute",
    backgroundColor: colors.accentBright,
    borderRadius: 99,
  },
});
