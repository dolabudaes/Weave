import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Tabs } from "expo-router";
import { CommonActions, PlatformPressable, useLinkBuilder } from "expo-router/react-navigation";
import { Animated, Keyboard, Platform, StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { springTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { colors, layout, radius } from "@/theme/tokens";
import { Text } from "@/components/ui/Text";

type Props = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

function useKeyboardVisible() {
  const [visible, setVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    if (Platform.OS === "web") {
      if (typeof window === "undefined" || !window.visualViewport) return;
      const viewport = window.visualViewport;
      const update = () => {
        const element = document.activeElement;
        const editable = element instanceof HTMLElement && (element.matches("input, textarea") || element.isContentEditable);
        setVisible(editable && window.innerHeight - viewport.height > 140);
      };
      viewport.addEventListener("resize", update);
      document.addEventListener("focusin", update);
      document.addEventListener("focusout", update);
      return () => {
        viewport.removeEventListener("resize", update);
        document.removeEventListener("focusin", update);
        document.removeEventListener("focusout", update);
      };
    }

    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setVisible(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return visible;
}

function TabIcon({ active, children, reduced }: { active: boolean; children: ReactNode; reduced: boolean }) {
  const progress = useAnimatedValue(active ? 1 : 0);
  useEffect(() => {
    if (reduced) {
      progress.setValue(active ? 1 : 0);
      return;
    }
    const transition = springTo(progress, active ? 1 : 0, "press");
    transition.start();
    return () => transition.stop();
  }, [active, progress, reduced]);

  return (
    <Animated.View
      aria-hidden
      style={[
        styles.icon,
        {
          transform: [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, -1] }) },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.02] }) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function MotionTabBar({ descriptors, insets, navigation, state }: Props) {
  const { buildHref } = useLinkBuilder();
  const reduced = useReducedMotion();
  const keyboardVisible = useKeyboardVisible();
  const [rowWidth, setRowWidth] = useState(0);
  const focusedKey = state.routes[state.index].key;
  const focusedOptions = descriptors[focusedKey].options;
  const barStyle = StyleSheet.flatten(focusedOptions.tabBarStyle);
  const routes = state.routes.filter(({ key }) => StyleSheet.flatten(descriptors[key].options.tabBarItemStyle)?.display !== "none");
  const focusedIndex = routes.findIndex(({ key }) => key === focusedKey);
  const position = useAnimatedValue(Math.max(0, focusedIndex));

  useEffect(() => {
    if (focusedIndex === -1) return;
    if (reduced) {
      position.setValue(focusedIndex);
      return;
    }
    const transition = springTo(position, focusedIndex, "settle");
    transition.start();
    return () => transition.stop();
  }, [focusedIndex, position, reduced]);

  const hidden = barStyle && "display" in barStyle && barStyle.display === "none";
  if (!routes.length || hidden || (focusedOptions.tabBarHideOnKeyboard && keyboardVisible)) {
    return null;
  }

  const itemWidth = rowWidth / routes.length;
  const indicatorWidth = Math.min(49, itemWidth - 12);
  return (
    <Animated.View style={[styles.bar, { height: layout.tabBarHeight + insets.bottom, paddingBottom: insets.bottom }, focusedOptions.tabBarStyle]}>
      <View onLayout={(event) => setRowWidth(event.nativeEvent.layout.width)} role="tablist" style={styles.row}>
        {focusedIndex >= 0 && indicatorWidth > 0 ? (
          <Animated.View
            aria-hidden
            pointerEvents="none"
            style={[
              styles.indicator,
              {
                width: indicatorWidth,
                left: (itemWidth - indicatorWidth) / 2,
                transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, itemWidth] }) }],
              },
            ]}
          />
        ) : null}
        {routes.map((route) => {
          const active = focusedKey === route.key;
          const { options } = descriptors[route.key];
          const color = active ? colors.forest : colors.muted;
          const title = options.title ?? route.name;
          const label = typeof options.tabBarLabel === "string" ? options.tabBarLabel : title;
          return (
            <PlatformPressable
              key={route.key}
              accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
              accessibilityState={{ selected: active }}
              aria-selected={active}
              href={buildHref(route.name, route.params)}
              onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
              onPress={() => {
                const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (!event.defaultPrevented && !active) {
                  tactileFeedback("selection");
                  navigation.dispatch({ ...CommonActions.navigate(route), target: state.key });
                }
              }}
              role="tab"
              style={[styles.item, options.tabBarItemStyle]}
              testID={options.tabBarButtonTestID}
            >
              <TabIcon active={active} reduced={reduced}>
                {options.tabBarIcon?.({ focused: active, color, size: 21 })}
              </TabIcon>
              {focusedOptions.tabBarShowLabel !== false ? (
                typeof options.tabBarLabel === "function"
                  ? options.tabBarLabel({ focused: active, color, position: "below-icon", children: title })
                  : <Text variant="small" style={[styles.label, { color, fontWeight: active ? "700" : "500" }]}>{label}</Text>
              ) : null}
            </PlatformPressable>
          );
        })}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
    zIndex: 10,
  },
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "stretch",
    justifyContent: "space-between",
  },
  item: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
    minHeight: 44,
  },
  icon: { height: 27, justifyContent: "center" },
  label: { fontSize: 11, marginTop: 2, textAlign: "center" },
  indicator: {
    position: "absolute",
    top: 2,
    height: 27,
    borderRadius: radius.pill,
    backgroundColor: colors.mist,
  },
});
