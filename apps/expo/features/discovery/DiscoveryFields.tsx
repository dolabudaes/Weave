import { StyleSheet, TextInput, View } from "react-native";
import { InterestChip } from "@/components/social/InterestChip";
import { Text } from "@/components/ui/Text";
import { IconButton } from "@/features/noa/Editorial";
import { categories } from "@/theme/editorialPhotography";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

export type DiscoveryDraft = { city: string; interests: string[]; time_preference: "any" | "weekdays" | "weekends" };
export type DiscoveryPreferences = DiscoveryDraft & {
  time_zone: string;
  personalize: boolean;
  use_activity_history: boolean;
  use_shared_posts_for_matching: boolean;
};
export const discoveryPreferencesPath = "/me/discovery-preferences";
export const initialDiscovery: DiscoveryDraft = { city: "", interests: [], time_preference: "any" };
export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const dayOptions = [["any", "Any day"], ["weekdays", "Weekdays"], ["weekends", "Weekends"]] as const;
const interestNames = new Map<string, string>(categories.map((label) => [label.toLowerCase(), label]));

export function interestDisplayName(slug: string) {
  return interestNames.get(slug.toLowerCase()) ?? slug.replaceAll("-", " ");
}

export function DiscoveryFields({ value, onChange, onCityInfo }: {
  value: DiscoveryDraft; onChange: (draft: DiscoveryDraft) => void; onCityInfo?: () => void;
}) {
  const choices = [...new Set([...categories.map((label) => label.toLowerCase()), ...value.interests])];
  return <View style={styles.fields}>
    <View style={styles.field}>
      <Text accessibilityRole="header" variant="heading">Interests</Text>
      <View style={styles.choices}>
        {choices.map((slug) => <InterestChip key={slug} label={interestDisplayName(slug)} selected={value.interests.includes(slug)} onPress={() => onChange({
          ...value, interests: value.interests.includes(slug) ? value.interests.filter((item) => item !== slug) : [...value.interests, slug],
        })} />)}
      </View>
    </View>
    <View style={styles.field}>
      <View style={styles.fieldHeader}>
        <Text accessibilityRole="header" variant="heading">City</Text>
        {onCityInfo ? <IconButton icon="information-circle-outline" label="How Weave uses your city" onPress={onCityInfo} /> : null}
      </View>
      <TextInput accessibilityLabel="City" autoComplete="off" autoCapitalize="words" maxLength={60}
        value={value.city} onChangeText={(city) => onChange({ ...value, city })} placeholder="Add a city"
        placeholderTextColor={colors.muted} style={styles.input} />
      {onCityInfo ? null : <Text muted variant="small">For nearby plans. Your city stays private.</Text>}
    </View>
    <View style={styles.field}>
      <Text accessibilityRole="header" variant="heading">Availability</Text>
      <View style={styles.choices}>
        {dayOptions.map(([day, label]) => <InterestChip key={day} label={label} selected={value.time_preference === day}
          onPress={() => onChange({ ...value, time_preference: day })} />)}
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  fields: { gap: spacing.xl },
  field: { gap: spacing.sm },
  fieldHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  input: { minHeight: 48, borderRadius: radius.md, backgroundColor: colors.surface, color: colors.ink, fontFamily: fonts.sans,
    fontSize: 16, paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
});
