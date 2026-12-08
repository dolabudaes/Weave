import { Platform, StyleSheet, View } from "react-native";
import { FreeRail } from "@/components/motion/FreeRail";
import { ScrollReveal } from "@/components/motion/ScrollReveal";
import { InterestChip } from "@/components/social/InterestChip";
import { Text } from "@/components/ui/Text";
import { useResponsive } from "@/hooks/useResponsive";
import { editorialPhotos } from "@/theme/editorialPhotography";
import { fonts, mediaRatios, spacing } from "@/theme/tokens";
import { StoryCard } from "./StoryCard";

const interestPhotos = [
  editorialPhotos.coffee,
  editorialPhotos.art,
  editorialPhotos.cycling,
  editorialPhotos.music,
  editorialPhotos.travel,
];
const moreInterests = ["Photography", "Technology", "Books", "Cooking", "Design", "Outdoors"] as const;

export const exploreInterestLabels = [...interestPhotos.map(({ label }) => label), ...moreInterests];

export function ExploreJournal({ onInterest }: { onInterest: (topic: string) => void }) {
  const { width, pagePadding } = useResponsive();
  const edge = width < 720 ? -pagePadding : 0;
  const cardWidth = Math.round(Math.min(208, width * 0.44));

  return <ScrollReveal>
    <View style={styles.interests}>
      <Text accessibilityRole="header" variant="title">Interests</Text>
      <FreeRail style={{ marginHorizontal: edge }} contentStyle={{ paddingHorizontal: -edge }}>
        {interestPhotos.map((photo) => <StoryCard key={photo.id} photo={photo}
          categoryOnly ratio={mediaRatios.interest} style={{ width: cardWidth }} />)}
      </FreeRail>
      <FreeRail style={{ marginHorizontal: edge }} contentStyle={{ paddingHorizontal: -edge, gap: spacing.sm }}>
        {moreInterests.map((label) => <InterestChip key={label} label={label} onPress={() => onInterest(label)} />)}
      </FreeRail>
    </View>
  </ScrollReveal>;
}

export const journalTypography = StyleSheet.create({
  headline: { fontFamily: fonts.display, fontSize: 34, lineHeight: 40, letterSpacing: -1.3 },
  serif: { fontFamily: Platform.OS === "ios" ? "Georgia" : Platform.OS === "web" ? "Georgia, serif" : "serif",
    fontStyle: "italic", fontWeight: "400", letterSpacing: -0.5 },
});

const styles = StyleSheet.create({ interests: { gap: spacing.sm } });
