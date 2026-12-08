import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sheetDragOffset, shouldDismissSheet } from "@/components/motion/sheetGesture";
import { easeTo, springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { useResponsive } from "@/hooks/useResponsive";
import { colors, layout, motion, radius, spacing } from "@/theme/tokens";

type Props = {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  scrollable?: boolean;
  maxHeightRatio?: number;
  sheetStyle?: ViewStyle;
  dismissible?: boolean;
  accessibilityLabel?: string;
};

export function BottomSheet({
  visible,
  onClose,
  children,
  scrollable = false,
  maxHeightRatio = 0.92,
  sheetStyle,
  dismissible = true,
  accessibilityLabel,
}: Props) {
  const { width, height, phonePreview, isCompact } = useResponsive();
  const { bottom } = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const sheetWidth = phonePreview || isCompact ? width : Math.min(width, layout.screenMax);
  const maxSheetHeight = Math.round(height * maxHeightRatio);
  const bottomPad = Math.max(spacing.xl, bottom + spacing.md);
  const [retained, setRetained] = useState(visible);
  const translateY = useAnimatedValue(visible ? 32 : 0);
  const dim = useAnimatedValue(visible ? 0 : 1);
  const sheetHeight = useRef(0);
  const origin = useRef(0);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!visible && !retained) return;

    if (reduced) {
      translateY.setValue(0);
      dim.setValue(1);
      setRetained(visible);
      return;
    }

    if (visible && !retained) {
      translateY.setValue(32);
      dim.setValue(0);
      setRetained(true);
      return;
    }

    if (visible) {
      const entering = Animated.parallel([springTo(translateY, 0, "sheet"), easeTo(dim, 1, motion.duration.base)]);
      entering.start();
      return () => entering.stop();
    }

    const exitY = sheetHeight.current || maxSheetHeight;
    const exit = Animated.parallel([easeTo(translateY, exitY, motion.duration.base), easeTo(dim, 0, motion.duration.base)]);
    exit.start(({ finished }) => { if (finished) setRetained(false); });
    return () => exit.stop();
  }, [dim, maxSheetHeight, reduced, retained, translateY, visible]);

  useEffect(() => {
    if (Platform.OS !== "web" || !phonePreview || !visible || !dismissible) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [dismissible, phonePreview, visible]);

  const gesture = useMemo(() => {
    const enabled = visible && dismissible && !reduced;
    const settle = () => springTo(translateY, 0, "sheet").start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, state) => enabled && Math.abs(state.dy) > 5 && Math.abs(state.dy) > Math.abs(state.dx),
      onPanResponderGrant: () => {
        origin.current = 0;
        translateY.stopAnimation((value) => { origin.current = value; });
      },
      onPanResponderMove: (_, state) => translateY.setValue(sheetDragOffset(origin.current + state.dy)),
      onPanResponderRelease: (_, state) => {
        if (shouldDismissSheet(state.dy, state.vy, sheetHeight.current || maxSheetHeight)) {
          close.current();
        } else {
          settle();
        }
      },
      onPanResponderTerminate: settle,
    });
  }, [dismissible, maxSheetHeight, reduced, translateY, visible]);

  if (!visible && !retained) return null;

  const dismiss = () => { if (dismissible && visible) onClose(); };
  const dragDim = translateY.interpolate({
    inputRange: [0, maxSheetHeight * 0.7, maxSheetHeight],
    outputRange: [1, 0.3, 0],
    extrapolate: "clamp",
  });

  const contents = scrollable
    ? (
      <ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
        contentContainerStyle={[styles.contents, { paddingBottom: bottomPad }, sheetStyle]}
      >
        {children}
      </ScrollView>
    )
    : <View style={[styles.contents, { paddingBottom: bottomPad }, sheetStyle]}>{children}</View>;

  const overlay = (
    <View style={styles.overlay}>
      <Animated.View pointerEvents="none" style={[styles.scrim, { opacity: Animated.multiply(dim, dragDim) }]} />
      <Pressable
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no"
        tabIndex={-1}
        onPress={dismiss}
        style={StyleSheet.absoluteFill}
      />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} pointerEvents="box-none" style={styles.keyboard}>
        <Animated.View
          accessibilityViewIsModal
          aria-modal={true}
          role="dialog"
          accessibilityLabel={accessibilityLabel}
          onAccessibilityEscape={dismiss}
          onLayout={(event) => { sheetHeight.current = event.nativeEvent.layout.height; }}
          pointerEvents={visible ? "auto" : "none"}
          style={[styles.sheet, { width: sheetWidth, maxHeight: maxSheetHeight, transform: [{ translateY }] }]}
        >
          <View {...gesture.panHandlers} style={styles.grabZone}>
            {dismissible
              ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Close sheet" hitSlop={{ top: 10, bottom: 10, left: 20, right: 20 }} onPress={dismiss} style={styles.handle}>
                  <View style={styles.handleLine} />
                </Pressable>
              )
              : <View style={[styles.handle, styles.handleLine]} />}
          </View>
          {contents}
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );

  if (Platform.OS === "web" && phonePreview) return overlay;

  return (
    <Modal animationType="none" onRequestClose={dismiss} statusBarTranslucent transparent visible>
      {overlay}
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 2000,
    justifyContent: "flex-end",
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.overlay,
  },
  keyboard: {
    justifyContent: "flex-end",
    width: "100%",
  },
  sheet: {
    alignSelf: "center",
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderColor: colors.line,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    backgroundColor: colors.paper,
    overflow: "hidden",
  },
  grabZone: {
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    paddingTop: spacing.xs,
    ...(Platform.OS === "web" ? { touchAction: "none" } : {}),
  },
  handle: {
    width: 42,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  handleLine: {
    width: 34,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.lineStrong,
  },
  scroll: {
    minHeight: 0,
    flexGrow: 0,
  },
  contents: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xs,
  },
});
