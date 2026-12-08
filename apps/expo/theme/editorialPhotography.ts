import type { ImageSourcePropType } from "react-native";

export const categories = ["Coffee", "Exhibitions", "Cycling", "Music", "Travel"] as const;
export type InterestCategory = typeof categories[number];
export type EditorialPhoto = {
  id: string;
  label: InterestCategory;
  title: string;
  ratio: number;
  source: ImageSourcePropType;
};

export const editorialPhotos = {
  coffee: { id: "coffee", label: "Coffee", title: "Coffee in good company", ratio: 0.75, source: require("@/assets/editorial/issue-coffee.jpg") },
  cafeFriends: { id: "cafe-friends", label: "Coffee", title: "One more cup", ratio: 1.25, source: require("@/assets/editorial/coffee.jpg") },
  gallery: { id: "gallery", label: "Exhibitions", title: "An afternoon in colour", ratio: 1.35, source: require("@/assets/editorial/issue-gallery.jpg") },
  cycling: { id: "cycling", label: "Cycling", title: "Take the long way", ratio: 0.78, source: require("@/assets/editorial/issue-cycling.jpg") },
  music: { id: "music", label: "Music", title: "Out after sundown", ratio: 1.35, source: require("@/assets/editorial/issue-music.jpg") },
  travel: { id: "travel", label: "Travel", title: "A city on foot", ratio: 1.5, source: require("@/assets/editorial/issue-travel.jpg") },
  records: { id: "records", label: "Music", title: "Between the record racks", ratio: 0.74, source: require("@/assets/editorial/issue-records.jpg") },
  art: { id: "art", label: "Exhibitions", title: "See it together", ratio: 1.16, source: require("@/assets/editorial/issue-art.jpg") },
  rides: { id: "rides", label: "Cycling", title: "The open road", ratio: 1.23, source: require("@/assets/editorial/issue-rides.jpg") },
} as const satisfies Record<string, EditorialPhoto>;

// Interest pages use wide compositions regardless of the card that opened them.
export const interestCoverPhotography = {
  Coffee: editorialPhotos.cafeFriends,
  Exhibitions: editorialPhotos.gallery,
  Cycling: editorialPhotos.rides,
  Music: editorialPhotos.music,
  Travel: editorialPhotos.travel,
} as const satisfies Record<InterestCategory, EditorialPhoto>;

const patterns: Record<InterestCategory, RegExp> = {
  Coffee: /coffee|café|cafe|brunch|咖啡/i,
  Exhibitions: /galler|exhibition|museum|art show|art &|展览|美术馆|博物馆/i,
  Cycling: /cycl|bicycl|bike|biking|骑行|单车/i,
  Music: /music|concert|vinyl|gig|音乐|演出/i,
  Travel: /travel|city exploration|road trip|旅行|城市探索/i,
};

export function photoCategory(text: string) {
  return categories.find((category) => patterns[category].test(text));
}

export function topicPhotography(topic: string): EditorialPhoto | undefined {
  const category = photoCategory(topic);
  return Object.values(editorialPhotos).find((photo) => photo.label === category);
}

export function interestRouteId(topic: string) {
  return topicPhotography(topic)?.id ?? topic.trim();
}
