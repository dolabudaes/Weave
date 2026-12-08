import { useContext, useEffect, useRef, useState } from "react";
import { useIsFocused } from "expo-router/react-navigation";
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { Animated, Image, Platform, StyleSheet, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native";
import { ScrollDepth } from "@/components/layout/ScreenFrame";
import { ScrollVisibility } from "@/components/motion/ScrollReveal";
import { useAppActive, useReducedMotion } from "@/components/motion/useMotion";
import { colors } from "@/theme/tokens";

const clip = require("@/assets/editorial/issue-rides-motion.mp4");

function canPlayLocalCover() {
  if (Platform.OS !== "web" || typeof navigator === "undefined") return true;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return navigator.onLine && !connection?.saveData;
}

export function EditorialMedia({ source, ratio, emphasis, movement = false, playMotion = false, style, onError }: {
  source: ImageSourcePropType; ratio?: number; emphasis?: Animated.Value; movement?: boolean; playMotion?: boolean;
  style?: StyleProp<ViewStyle>; onError?: () => void;
}) {
  const target = useRef<View>(null);
  const depth = useContext(ScrollDepth);
  const observe = useContext(ScrollVisibility);
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  const active = useAppActive();
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [anchor, setAnchor] = useState<number>();
  const immediate = Platform.OS === "web" ? typeof IntersectionObserver !== "function" : !observe;
  const play = movement && playMotion && !reduced && focused && active && visible;
  const [prepared, setPrepared] = useState(false);
  const [mediaAllowed, setMediaAllowed] = useState(canPlayLocalCover);
  useEffect(() => {
    if (!movement || Platform.OS !== "web" || typeof window === "undefined") return;
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    const update = () => setMediaAllowed(canPlayLocalCover());
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    connection?.addEventListener("change", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      connection?.removeEventListener("change", update);
    };
  }, [movement]);

  useEffect(() => {
    if (play && mediaAllowed) setPrepared(true);
  }, [mediaAllowed, play]);

  useEffect(() => {
    if (!target.current) return;
    let active = true;
    const update = (next: boolean, top: number) => {
      if (!active) return;
      setVisible(next);
      if (next) {
        setLoaded(true);
        setAnchor((current) => current ?? top + (depth?.offset.current ?? 0));
      }
    };
    if (Platform.OS === "web" && typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver(([entry]) => update(entry.intersectionRatio > (movement ? 0.45 : 0), entry.boundingClientRect.top),
        { threshold: movement ? [0, 0.46] : [0, 0.01] });
      observer.observe(target.current as unknown as Element);
      return () => { active = false; observer.disconnect(); };
    }
    const stop = observe?.((top, bottom) => target.current?.measureInWindow((_x, y, _w, height) => {
      const shown = Math.min(y + height, bottom) - Math.max(y, top);
      update(height > 0 && shown > height * (movement ? 0.45 : 0), y - top);
    }));
    return () => { active = false; stop?.(); };
  }, [depth, movement, observe]);

  const lift = !reduced && depth && anchor !== undefined
    ? depth.y.interpolate({ inputRange: [anchor - 550, anchor + 170], outputRange: [-8, 9], extrapolate: "clamp" }) : 0;

  return (
    <View ref={target} collapsable={false} style={[styles.frame, { aspectRatio: ratio }, style]}>
      {loaded || immediate ? (
        <Animated.View pointerEvents="none" style={[styles.fill, !reduced && depth && styles.overscan,
          { transform: [{ translateY: lift }, { scale: reduced ? 1 : emphasis ?? 1 }] }]}>
          <Image accessible={false} source={source} onError={onError} style={styles.fill} resizeMode="cover" />
          {prepared && playMotion && !reduced && movement ? <MotionPhoto playing={play && mediaAllowed} /> : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

function MotionPhoto({ playing }: { playing: boolean }) {
  const player = useVideoPlayer(clip, (created) => { created.loop = true; created.muted = true; });
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  useEffect(() => {
    if (playing) player.play();
    else player.pause();
  }, [player, playing]);
  return <VideoView player={player} contentFit="cover" nativeControls={false} fullscreenOptions={{ enable: false }}
    style={[styles.fill, { opacity: isPlaying ? 1 : 0 }]} />;
}

const styles = StyleSheet.create({
  frame: { width: "100%", overflow: "hidden", backgroundColor: colors.surface },
  fill: { ...StyleSheet.absoluteFill, width: "100%", height: "100%" },
  overscan: { top: "-9%", height: "118%", bottom: undefined },
});
