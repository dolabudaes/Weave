import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Image, StyleSheet, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "@/theme/tokens";
import { motion } from "@/theme/tokens";
import { easeTo, useAnimatedValue, useReducedMotion } from "./useMotion";

type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Photo = {
  id: string;
  imageSource?: ImageSourcePropType;
  borderRadius?: number;
};

type Pending = {
  id: string;
  imageSource: ImageSourcePropType;
  borderRadius: number;
  source: Rect;
  startedAt: number;
};

type Flight = {
  pending: Pending;
  source: Rect;
  destination: Rect;
  borderRadius: number;
};

type ContextValue = {
  activeId: string | null;
  begin: (pending: Pending) => void;
  land: (id: string, destination: Rect, borderRadius: number) => void;
  preview: (id: string) => ImageSourcePropType | undefined;
  returnTo: (id: string, source: Rect, navigate: () => void) => void;
};

const SharedPhotoContext = createContext<ContextValue | null>(null);
const MAX_WAIT_MS = 900;
const valid = (rect: Rect) => Number.isFinite(rect.x) && Number.isFinite(rect.y) && rect.width > 0 && rect.height > 0;

export function SharedPhotoProvider({ children }: { children: ReactNode }) {
  const host = useRef<View>(null);
  const pending = useRef<Pending>(null);
  const history = useRef(new Map<string, { pending: Pending; radius: number }>());
  const [flight, setFlight] = useState<Flight | null>(null);
  const reduced = useReducedMotion();
  const progress = useAnimatedValue(0);

  const begin = useCallback((next: Pending) => {
    pending.current = next;
    setFlight(null);
  }, []);

  const preview = useCallback((id: string) => pending.current?.id === id ? pending.current.imageSource : undefined, []);

  const land = useCallback((id: string, destination: Rect, borderRadius: number) => {
    const next = pending.current;
    if (!next || next.id !== id || !valid(destination)) return;
    pending.current = null;
    if (reduced || Date.now() - next.startedAt > MAX_WAIT_MS) return;

    host.current?.measureInWindow((x, y) => {
      const toOverlay = (rect: Rect) => ({ ...rect, x: rect.x - x, y: rect.y - y });
      if (!Number.isFinite(x) || !Number.isFinite(y) || pending.current) return;
      progress.setValue(0);
      if (history.current.size >= 24) history.current.delete(history.current.keys().next().value!);
      history.current.set(id, { pending: next, radius: borderRadius });
      setFlight({ pending: next, source: toOverlay(next.source), destination: toOverlay(destination), borderRadius });
    });
  }, [progress, reduced]);

  const returnTo = useCallback((id: string, source: Rect, navigate: () => void) => {
    const previous = history.current.get(id);
    history.current.delete(id);
    if (!previous || !valid(source) || reduced || !host.current) { navigate(); return; }
    let waiting = true;
    const fallback = setTimeout(() => { waiting = false; navigate(); }, 90);
    host.current.measureInWindow((x, y) => {
      if (!waiting) return;
      waiting = false;
      clearTimeout(fallback);
      const relative = (rect: Rect) => ({ ...rect, x: rect.x - x, y: rect.y - y });
      progress.setValue(0);
      setFlight({ pending: { ...previous.pending, borderRadius: previous.radius }, source: relative(source),
        destination: relative(previous.pending.source), borderRadius: previous.pending.borderRadius });
      navigate();
    });
  }, [progress, reduced]);

  useEffect(() => {
    if (!flight) return;
    if (reduced) {
      setFlight(null);
      return;
    }
    const transition = easeTo(progress, 1, motion.duration.sharedPhoto);
    transition.start(({ finished }) => {
      if (finished) setFlight((current) => current === flight ? null : current);
    });
    return () => transition.stop();
  }, [flight, progress, reduced]);

  const context = useMemo(() => ({ activeId: flight?.pending.id ?? null, begin, land, preview, returnTo }), [begin, flight, land, preview, returnTo]);

  return (
    <SharedPhotoContext.Provider value={context}>
      <View collapsable={false} ref={host} style={styles.host}>
        {children}
        {flight && !reduced ? (
          <View
            testID="shared-photo-flight"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={styles.cover}
          >
            <Animated.View
              style={[
                styles.floatingImage,
                {
                  left: flight.destination.x,
                  top: flight.destination.y,
                  width: flight.destination.width,
                  height: flight.destination.height,
                  borderRadius: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [
                      flight.pending.borderRadius * flight.destination.width / flight.source.width,
                      flight.borderRadius,
                    ],
                    extrapolate: "clamp",
                  }),
                  transformOrigin: "left top",
                  transform: [
                    { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [flight.source.x - flight.destination.x, 0] }) },
                    { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [flight.source.y - flight.destination.y, 0] }) },
                    { scaleX: progress.interpolate({ inputRange: [0, 1], outputRange: [flight.source.width / flight.destination.width, 1] }) },
                    { scaleY: progress.interpolate({ inputRange: [0, 1], outputRange: [flight.source.height / flight.destination.height, 1] }) },
                  ],
                },
              ]}
            >
              <Image source={flight.pending.imageSource} style={styles.image} resizeMode="cover" />
            </Animated.View>
          </View>
        ) : null}
      </View>
    </SharedPhotoContext.Provider>
  );
}

export function useSharedPhotoPreview(id?: string) {
  const context = useContext(SharedPhotoContext);
  return id ? context?.preview(id) : undefined;
}

export function useSharedPhotoBack(id?: string) {
  const context = useContext(SharedPhotoContext);
  const ref = useRef<View>(null);
  function close(navigate: () => void) {
    if (!context || !id || !ref.current) { navigate(); return; }
    let waiting = true;
    const fallback = setTimeout(() => { waiting = false; navigate(); }, 90);
    ref.current.measureInWindow((x, y, width, height) => {
      if (!waiting) return;
      clearTimeout(fallback);
      context.returnTo(id, { x, y, width, height }, navigate);
    });
  }
  return { ref, close };
}

export function useSharedPhotoSource({ id, imageSource, borderRadius = 0 }: Photo) {
  const context = useContext(SharedPhotoContext);
  const reduced = useReducedMotion();
  const ref = useRef<View>(null);

  function open(navigate: () => void) {
    if (!context || !imageSource || reduced || !ref.current) {
      navigate();
      return;
    }

    let navigated = false;
    const fallback = setTimeout(() => {
      navigated = true;
      navigate();
    }, 90);
    ref.current.measureInWindow((x, y, width, height) => {
      if (navigated) return;
      navigated = true;
      clearTimeout(fallback);
      const source = { x, y, width, height };
      if (valid(source)) context.begin({ id, imageSource, borderRadius, source, startedAt: Date.now() });
      navigate();
    });
  }

  return { ref, open };
}

type TargetProps = {
  children: ReactNode;
  id: string;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
};

export function SharedPhotoTarget({ id, borderRadius = 0, children, style }: TargetProps) {
  const context = useContext(SharedPhotoContext);
  const ref = useRef<View>(null);

  return (
    <View
      collapsable={false}
      ref={ref}
      style={[style, context?.activeId === id && styles.hidden]}
      onLayout={() => {
        ref.current?.measureInWindow((x, y, width, height) => context?.land(id, { x, y, width, height }, borderRadius));
      }}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, minHeight: 0, minWidth: 0 },
  cover: { ...StyleSheet.absoluteFill, zIndex: 999 },
  floatingImage: { position: "absolute", backgroundColor: colors.mist, overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  hidden: { opacity: 0 },
});
