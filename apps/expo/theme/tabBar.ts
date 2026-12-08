import { useMemo } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, layout } from "./tokens";

export function useCompactTabBarStyle(): ViewStyle {
  const { bottom } = useSafeAreaInsets();
  return useMemo(() => ({
    position: "absolute",
    right: 0,
    bottom: 0,
    left: 0,
    height: layout.tabBarHeight + bottom,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.bg,
    paddingBottom: 4 + bottom,
    paddingTop: 6,
  }), [bottom]);
}

export const hiddenTabBarStyle: ViewStyle = {
  display: "none",
};
