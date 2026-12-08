import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, LayoutAnimation, Platform } from "react-native";
import { motion } from "@/theme/tokens";

export const useNativeDriver = Platform.OS !== "web";

function webReduction() {
  return Platform.OS === "web" && typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : undefined;
}

export function useReducedMotion() {
  // Keep movement off while a native accessibility preference is being read.
  const [reduced, setReduced] = useState(() => webReduction()?.matches ?? true);

  useEffect(() => {
    if (Platform.OS === "web") {
      const query = webReduction();
      if (!query) {
        setReduced(false);
        return;
      }
      const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
      setReduced(query.matches);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    }

    let active = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      changed = true;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => { if (active && !changed) setReduced(value); },
      () => {},
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return reduced;
}

export function useAppActive() {
  const [active, setActive] = useState(() => AppState.currentState !== "background" && AppState.currentState !== "inactive");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  return active;
}

export function useAnimatedValue(initial: number) {
  const value = useRef<Animated.Value>(null);
  if (value.current === null) value.current = new Animated.Value(initial);
  return value.current;
}

export function springTo(value: Animated.Value, toValue: number, preset: keyof typeof motion.spring = "settle") {
  return Animated.spring(value, { ...motion.spring[preset], useNativeDriver, toValue, isInteraction: false });
}

export function easeTo(value: Animated.Value, toValue: number, duration: number, delay = 0) {
  return Animated.timing(value, {
    duration,
    delay,
    easing: Easing.bezier(0.24, 0.74, 0.3, 1),
    toValue,
    useNativeDriver,
    isInteraction: false,
  });
}

export function useLayoutMotion() {
  const reduced = useReducedMotion();
  return useCallback(() => {
    if (!reduced && Platform.OS !== "web") {
      LayoutAnimation.configureNext(
        LayoutAnimation.create(motion.duration.base, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity),
      );
    }
  }, [reduced]);
}
