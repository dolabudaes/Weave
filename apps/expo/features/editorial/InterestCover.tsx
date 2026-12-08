import { useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Image, Modal, Pressable, StyleSheet, View, type ImageSourcePropType } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useReducedMotion } from "@/components/motion/useMotion";
import { IconButton } from "@/features/noa/Editorial";
import { colors, radius, spacing } from "@/theme/tokens";
import { interestCoverFrame } from "./interestCoverLayout";

export function InterestCover({ label, source, availableWidth }: {
  label: string;
  source: ImageSourcePropType;
  availableWidth: number;
}) {
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const reduced = useReducedMotion();
  const frame = interestCoverFrame(availableWidth);
  const close = () => setOpen(false);
  const fail = () => { setFailed(true); close(); };

  if (failed) return <View accessible accessibilityLabel={`${label} photo unavailable`} style={[styles.cover, frame]}>
    <Ionicons accessible={false} name="image-outline" color={colors.forest} size={30} />
  </View>;

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`View ${label} photo`}
      onPress={() => setOpen(true)} style={({ pressed }) => [styles.cover, frame, pressed && styles.pressed]}>
      <Image accessible={false} source={source} resizeMode="cover" onError={fail} style={styles.photo} />
    </Pressable>
    <Modal visible={open} animationType={reduced ? "none" : "fade"} onRequestClose={close}>
      <SafeAreaView accessibilityViewIsModal style={styles.viewer}>
        <View style={styles.viewerBar}>
          <IconButton icon="close" label="Close photo" onPress={close} />
        </View>
        <View style={styles.original}>
          <Image accessible accessibilityRole="image" accessibilityLabel={`${label} photo`}
            source={source} resizeMode="contain" onError={fail} style={styles.photo} />
        </View>
      </SafeAreaView>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  cover: { alignSelf: "center", alignItems: "center", justifyContent: "center", overflow: "hidden", borderRadius: radius.lg, backgroundColor: colors.surface },
  photo: { width: "100%", height: "100%" },
  pressed: { opacity: 0.84 },
  viewer: { flex: 1, backgroundColor: colors.bg },
  viewerBar: { alignItems: "flex-end", paddingHorizontal: spacing.md },
  original: { flex: 1, minHeight: 0, width: "100%", alignSelf: "center" },
});
