import React from "react";
import { Image, Platform, StyleSheet, View, type ImageSourcePropType } from "react-native";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { API_BASE_URL } from "@/services/api/client";
import { colors, mediaRatios, radius } from "@/theme/tokens";
import type { Recommendation } from "@/types/weave";
import { personAvatarUrl } from "./profileDisplay";

export function usePostPhotoSource(path?: string): { source: ImageSourcePropType | undefined; failed: boolean } {
  const { session } = useSession();
  const token = session?.access_token;
  const [webPhoto, setWebPhoto] = React.useState<{ path: string; token: string; objectUrl: string }>();
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
    if (Platform.OS !== "web" || !token || !path) return;
    const controller = new AbortController();
    let objectUrl = "";
    void fetch(API_BASE_URL + path, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Photo unavailable");
        return response.blob();
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setWebPhoto({ path, token, objectUrl });
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, token]);

  if (!token || !path) return { source: undefined, failed };
  if (Platform.OS === "web") {
    return { source: webPhoto?.path === path && webPhoto.token === token ? { uri: webPhoto.objectUrl } : undefined, failed };
  }
  return { source: { uri: API_BASE_URL + path, headers: { Authorization: `Bearer ${token}` }, cache: "reload" }, failed };
}

export function useIntroductionPhoto(recommendation?: Recommendation | null) {
  const avatar = personAvatarUrl(recommendation?.candidate);
  const sharedPath = recommendation?.candidate_context?.posts.find(
    (post) => post.image_url && /^\/posts\/\d+\/photo$/.test(post.image_url),
  )?.image_url;
  const { source } = usePostPhotoSource(avatar ? undefined : sharedPath || undefined);
  return avatar ? { uri: avatar } : source;
}

export function PostPhoto({ path, label = "Post photo", fit = "contain", variant = "full" }: {
  path: string; label?: string; fit?: "contain" | "cover"; variant?: "full" | "thumbnail";
}) {
  const { source, failed } = usePostPhotoSource(path);
  const [imageError, setImageError] = React.useState(false);
  React.useEffect(() => { setImageError(false); }, [path]);
  if (failed || imageError) return <View style={[styles.photo, styles.placeholder, variant === "thumbnail" && styles.thumbnail]}>
    <Text muted variant="small">Photo unavailable</Text>
  </View>;
  if (!source) return <View style={[styles.photo, variant === "thumbnail" && styles.thumbnail]} />;

  return (
    <Image
      accessibilityLabel={label}
      onError={() => setImageError(true)}
      resizeMode={fit}
      source={source}
      style={[styles.photo, variant === "thumbnail" && styles.thumbnail]}
    />
  );
}

const styles = StyleSheet.create({
  photo: { width: "100%", aspectRatio: mediaRatios.post, borderRadius: radius.lg, backgroundColor: colors.surface },
  thumbnail: { borderRadius: 0 },
  placeholder: { justifyContent: "center", alignItems: "center" },
});
