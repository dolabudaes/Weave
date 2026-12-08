import React, { type ReactNode } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { Reveal } from "@/components/motion/Reveal";
import { NoaOrb } from "@/components/motion/NoaOrb";
import { useAnimatedValue, useNativeDriver } from "@/components/motion/useMotion";
import { Text } from "@/components/ui/Text";
import { colors, spacing } from "@/theme/tokens";

const REVEAL_STEP_MS = 32;
const DOTS = [0, 1, 2];

function textUnits(content: string) {
  if (typeof Intl.Segmenter !== "function") return Array.from(content);
  return Array.from(new Intl.Segmenter().segment(content), ({ segment }) => segment);
}

export function NoaReply({ content, animate, children }: { content: string; animate: boolean; children?: ReactNode }) {
  const units = React.useMemo(() => textUnits(content), [content]);
  const [visibleCount, setVisibleCount] = React.useState(() => animate ? 0 : units.length);
  const hasFinished = React.useRef(false);
  const complete = !animate || visibleCount >= units.length;
  const attachments = React.Children.toArray(children);

  React.useEffect(() => {
    if (!animate) {
      hasFinished.current = true;
      setVisibleCount(units.length);
      return;
    }
    if (hasFinished.current || units.length === 0) return;
    const start = Date.now();
    const duration = Math.min(576, Math.max(168, units.length * 7));
    const timer = setInterval(() => {
      const portion = Math.min(1, (Date.now() - start + REVEAL_STEP_MS) / duration);
      setVisibleCount(Math.ceil(units.length * portion));
      if (portion === 1) {
        hasFinished.current = true;
        clearInterval(timer);
      }
    }, REVEAL_STEP_MS);
    return () => clearInterval(timer);
  }, [animate, units]);

  return (
    <View style={styles.reply}>
      {content ? (
        <Reveal enabled={animate} variant="settle" style={styles.message}>
          <NoaOrb active={false} size={32} state="idle" />
          <View accessible accessibilityLabel={content} style={styles.bubble}>
            <Text style={styles.copy}>
              {complete ? content : <>
                {units.slice(0, visibleCount).join("")}
                <Text style={styles.unrevealed}>{units.slice(visibleCount).join("")}</Text>
              </>}
            </Text>
          </View>
        </Reveal>
      ) : null}
      {complete && attachments.length ? <Reveal enabled={animate} variant="unfold" style={styles.attachments}>{attachments}</Reveal> : null}
    </View>
  );
}

export function NoaThinking({ animate }: { animate: boolean }) {
  const phase = useAnimatedValue(0);
  React.useEffect(() => {
    phase.setValue(0);
    if (!animate) return;
    const pulse = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration: 980, easing: Easing.linear, useNativeDriver, isInteraction: false,
    }));
    pulse.start();
    return () => pulse.stop();
  }, [animate, phase]);
  return (
    <View accessible accessibilityLabel="Noa is thinking" style={styles.message}>
      <NoaOrb active={false} size={32} state="idle" />
      <View style={[styles.bubble, styles.thinking]}>
      {DOTS.map((dot) => {
        const peak = 0.18 + dot * 0.20;
        const wave = phase.interpolate({ inputRange: [0, peak, peak + 0.20, 1], outputRange: [0, 1, 0, 0] });
        return <Animated.View key={dot} style={[
          styles.dot,
          animate && { opacity: wave.interpolate({ inputRange: [0, 1], outputRange: [0.42, 1] }),
            transform: [{ translateY: Animated.multiply(wave, -4) }] },
        ]} />;
      })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  reply: { gap: spacing.sm },
  message: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, maxWidth: "100%" },
  bubble: { flexShrink: 1, backgroundColor: colors.surface, borderRadius: 18, borderTopLeftRadius: 5, paddingHorizontal: 15, paddingVertical: 12 },
  copy: { color: colors.ink, fontSize: 16, lineHeight: 24 },
  unrevealed: { opacity: 0, fontSize: 16, lineHeight: 24, color: colors.ink },
  attachments: { gap: spacing.sm, marginLeft: spacing.sm },
  thinking: { flexDirection: "row", gap: 6, alignItems: "center", minHeight: 43 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.forest },
});
