import { useEffect } from "react";
import { Animated, Image, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Avatar } from "@/components/ui/Avatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { colors, motion, radius, spacing } from "@/theme/tokens";
import { Reveal } from "./Reveal";
import { tactileFeedback } from "./haptics";
import { easeTo, useAnimatedValue, useReducedMotion } from "./useMotion";

type Props = {
  visible: boolean;
  onClose: () => void;
  onContinue: () => void;
  name?: string | null;
  imageUrl?: string | null;
};

const ribbons = [
  { source: require("@/assets/brand/connection-green.png"), direction: -1 },
  { source: require("@/assets/brand/connection-clay.png"), direction: 1 },
];

export function ConnectionMoment({ visible, onClose, onContinue, name, imageUrl }: Props) {
  const reduced = useReducedMotion();
  const approach = useAnimatedValue(1);
  const joined = useAnimatedValue(1);

  useEffect(() => {
    if (visible) tactileFeedback("success");
  }, [visible]);

  useEffect(() => {
    if (!visible || reduced) {
      approach.setValue(1);
      joined.setValue(1);
      return;
    }

    approach.setValue(0);
    joined.setValue(0);
    const weave = Animated.parallel([
      easeTo(approach, 1, motion.duration.page),
      easeTo(joined, 1, motion.duration.base, 125),
    ]);
    weave.start();
    return () => weave.stop();
  }, [approach, joined, reduced, visible]);

  return (
    <BottomSheet accessibilityLabel="Introduction accepted" onClose={onClose} visible={visible}>
      <View style={styles.content}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={styles.stage}
        >
          <View style={styles.backdrop} />
          {ribbons.map(({ source, direction }) => (
            <Animated.View
              key={direction}
              style={[
                styles.ribbon,
                {
                  opacity: approach.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }),
                  transform: [
                    { translateX: approach.interpolate({ inputRange: [0, 1], outputRange: [direction * 38, 0] }) },
                    { translateY: approach.interpolate({ inputRange: [0, 1], outputRange: [direction * 25, 0] }) },
                    { rotate: approach.interpolate({ inputRange: [0, 1], outputRange: [`${direction * 13}deg`, "0deg"] }) },
                    { scaleX: approach.interpolate({ inputRange: [0, 1], outputRange: [0.72, 1] }) },
                  ],
                },
              ]}
            >
              <Image source={source} style={[styles.ribbonImage, { tintColor: direction < 0 ? colors.accent : colors.forest }]} />
            </Animated.View>
          ))}
          <Animated.View style={[styles.ribbon, { opacity: joined }]}>
            <Image source={require("@/assets/brand/connection-overlap.png")} style={[styles.ribbonImage, { tintColor: colors.storyRingAlt }]} />
          </Animated.View>
          <Animated.View
            style={[
              styles.profileReveal,
              {
                opacity: joined,
                transform: [{ scale: joined.interpolate({ inputRange: [0, 1], outputRange: [0.78, 1] }) }],
              },
            ]}
          >
            {name || imageUrl
              ? <Avatar imageUrl={imageUrl ?? undefined} name={name ?? undefined} size={43} />
              : <Ionicons name="checkmark" color={colors.forest} size={24} />}
          </Animated.View>
        </View>
        <Reveal enabled={visible} index={2} style={styles.copy} variant="settle">
          <Text accessibilityRole="header" variant="hero" style={styles.center}>You’re connected.</Text>
          <Text muted style={styles.center}>{name ? `You and ${name} both accepted the introduction.` : "You both accepted the introduction."}</Text>
        </Reveal>
        <View style={styles.actions}>
          <Button magnetic onPress={onContinue} variant="primary">Open conversation</Button>
          <Button onPress={onClose} variant="ghost">Later</Button>
        </View>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg, paddingBottom: spacing.xs },
  stage: { height: 112, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  backdrop: { position: "absolute", width: 92, height: 74, borderRadius: radius.pill, backgroundColor: colors.mist },
  ribbon: { position: "absolute", width: 208, height: 208 },
  ribbonImage: { width: "100%", height: "100%" },
  profileReveal: {
    width: 53,
    height: 53,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.sage,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.paper,
  },
  copy: { alignItems: "center", gap: spacing.xs },
  center: { textAlign: "center" },
  actions: { gap: spacing.xs, marginTop: spacing.xs },
});
