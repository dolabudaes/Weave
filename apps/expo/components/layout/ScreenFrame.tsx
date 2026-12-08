import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Platform, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from "react-native";
import { usePageLayout } from "@/theme/pageStyles";
import { colors, spacing } from "@/theme/tokens";
import { ScrollVisibility } from "@/components/motion/ScrollReveal";
import { useAnimatedValue, useNativeDriver, useReducedMotion } from "@/components/motion/useMotion";

export const ScrollDepth = createContext<{ y: Animated.Value; offset: { current: number } } | null>(null);

type Props = {
  children: ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
  scroll?: boolean;
  movingHeader?: boolean;
  trackDepth?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
};

export function ScreenFrame({ children, header, footer, scroll = true, contentStyle, movingHeader = false, trackDepth = false }: Props) {
  const page = usePageLayout();
  const pad = { paddingHorizontal: page.pagePadding };
  const viewport = useRef<ScrollView>(null);
  const reduced = useReducedMotion();
  const y = useAnimatedValue(0);
  const offset = useRef(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const floatHeader = Boolean(header && movingHeader && !reduced && scroll);
  const depth = useMemo(() => ({ y, offset }), [y]);
  const headerOffset = useMemo(() => Animated.multiply(
    Animated.diffClamp(y, 0, Math.max(1, headerHeight)), -1,
  ), [y, headerHeight]);
  const checks = useRef(new Set<(top: number, bottom: number) => void>());
  const queued = useRef<number | null>(null);

  const refreshVisibility = useCallback(() => {
    if (Platform.OS === "web" || queued.current !== null || !checks.current.size) return;
    queued.current = requestAnimationFrame(() => {
      queued.current = null;
      viewport.current?.getNativeScrollRef()?.measureInWindow((_x, top, _width, height) => {
        if (height > 0) checks.current.forEach((check) => check(top, top + height));
      });
    });
  }, []);

  const observe = useCallback((check: (top: number, bottom: number) => void) => {
    checks.current.add(check);
    refreshVisibility();
    return () => { checks.current.delete(check); };
  }, [refreshVisibility]);

  const onScroll = useMemo(() => {
    const listener = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = Math.max(0, event.nativeEvent.contentOffset.y);
      refreshVisibility();
    };
    return !reduced && (trackDepth || floatHeader)
      ? Animated.event([{ nativeEvent: { contentOffset: { y } } }], { useNativeDriver, listener })
      : listener;
  }, [floatHeader, reduced, refreshVisibility, trackDepth, y]);

  useEffect(() => () => {
    if (queued.current !== null) cancelAnimationFrame(queued.current);
    queued.current = null;
  }, []);

  return (
    <View style={[styles.root, page.phonePreview && styles.phoneRoot]}>
      {header && !floatHeader ? <View style={[styles.header, pad]}>{header}</View> : null}
      {scroll ? (
        <Animated.ScrollView
          contentContainerStyle={[styles.content, pad, { paddingBottom: footer ? spacing.md : page.bottomInset }, contentStyle, floatHeader && { marginTop: headerHeight }]}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={refreshVisibility}
          onLayout={refreshVisibility}
          onScroll={onScroll}
          ref={viewport}
          scrollEventThrottle={trackDepth || floatHeader ? 16 : 48}
          showsVerticalScrollIndicator={false}
          style={styles.scroll}
        >
          <ScrollDepth.Provider value={trackDepth ? depth : null}>
            <ScrollVisibility.Provider value={observe}>{children}</ScrollVisibility.Provider>
          </ScrollDepth.Provider>
        </Animated.ScrollView>
      ) : (
        <View style={[styles.body, pad, contentStyle]}>{children}</View>
      )}
      {floatHeader ? <Animated.View onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}
        style={[styles.header, styles.floating, pad, { transform: [{ translateY: headerOffset }] }]}>{header}</Animated.View> : null}
      {footer ? <View style={[styles.footer, pad, { paddingBottom: page.bottomInset }]}>{footer}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: colors.bg,
  },
  phoneRoot: {
    overflow: "hidden",
  },
  header: {
    flexShrink: 0,
    backgroundColor: colors.bg,
  },
  floating: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 3 },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  content: {
    flexGrow: 1,
  },
  footer: {
    flexShrink: 0,
    backgroundColor: colors.bg,
  },
});
