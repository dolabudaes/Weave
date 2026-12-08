import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export function tactileFeedback(kind: "selection" | "success") {
  const feedback = Platform.OS === "android"
    ? Haptics.performAndroidHapticsAsync(kind === "success" ? Haptics.AndroidHaptics.Confirm : Haptics.AndroidHaptics.Segment_Tick)
    : kind === "success"
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : Haptics.selectionAsync();
  void feedback.catch(() => {});
}
