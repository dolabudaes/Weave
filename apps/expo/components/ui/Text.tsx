import type { ReactNode } from "react";
import { Text as RNText, StyleSheet, type StyleProp, type TextProps, type TextStyle } from "react-native";
import { colors, fonts, typography } from "@/theme/tokens";

type Props = {
  children: ReactNode;
  variant?: "display" | "hero" | "title" | "heading" | "body" | "small" | "label";
  muted?: boolean;
  subtle?: boolean;
  numberOfLines?: number;
  accessibilityRole?: TextProps["accessibilityRole"];
  style?: StyleProp<TextStyle>;
};

export function Text({ accessibilityRole, children, variant = "body", muted = false, subtle = false, numberOfLines, style }: Props) {
  return (
    <RNText accessibilityRole={accessibilityRole} numberOfLines={numberOfLines} style={[styles.base, styles[variant], muted && styles.muted, subtle && styles.subtle, style]}>
      {children}
    </RNText>
  );
}

const styles = StyleSheet.create({
  base: {
    color: colors.ink,
    fontFamily: fonts.sans,
    letterSpacing: 0.1,
  },
  display: {
    fontFamily: fonts.display,
    fontSize: typography.display,
    fontWeight: "600",
    lineHeight: 40,
    letterSpacing: -1.25,
  },
  hero: {
    fontFamily: fonts.display,
    fontSize: typography.hero,
    fontWeight: "600",
    lineHeight: 38,
    letterSpacing: -1.05,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: typography.title,
    fontWeight: "600",
    lineHeight: 28,
    letterSpacing: -0.75,
  },
  heading: {
    fontSize: typography.heading,
    fontWeight: "600",
    lineHeight: 22,
  },
  body: {
    fontSize: typography.body,
    lineHeight: 22,
  },
  small: {
    fontSize: typography.small,
    lineHeight: 16,
  },
  label: {
    fontSize: typography.label,
    fontWeight: "600",
    lineHeight: 18,
  },
  muted: {
    color: colors.muted,
  },
  subtle: {
    color: colors.subtle,
  },
});
