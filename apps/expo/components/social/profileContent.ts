type DisplayInterest = { label: string; topic: string; shared: boolean };

const interestFamilies: Array<[string, RegExp]> = [
  ["Gardening", /\b(?:gardens?|gardening|home\s+grown\s+produce)\b/iu],
  ["Photography", /\b(?:photos?|photography|photo\s+walks?)\b/iu],
  ["Cycling", /\b(?:cycling|bicycling|bicycles?|bike\s+rides?)\b/iu],
  ["Coffee", /^(?:coffee(?:\s+culture)?|caf[eé]s?|specialty\s+coffee)$/iu],
  ["Exhibitions", /^(?:art\s+exhibits?|art\s+exhibitions?|gallery\s+visits?|exhibitions?)$/iu],
];

export function representativeInterests(tags: string[], shared: string[] = []): DisplayInterest[] {
  const topics = new Map<string, DisplayInterest>();
  for (const raw of shared) addInterest(topics, raw, true);
  for (const raw of tags) addInterest(topics, raw, false);
  return [...topics.values()];
}

function addInterest(interests: Map<string, DisplayInterest>, raw: string, shared: boolean) {
  const topic = raw.trim();
  const normalized = topic.normalize("NFKC").replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  const family = interestFamilies.find(([, pattern]) => pattern.test(normalized))?.[0];
  const key = (family ?? normalized).toLowerCase();
  if (key && !interests.has(key)) {
    interests.set(key, { label: family ?? topic, topic, shared });
  }
}

export function postPreview(text: string, characterLimit = 300, lineLimit = 5) {
  const lines = text.split("\n");
  const excerpt = lines.slice(0, lineLimit).join("\n");
  const chars = Array.from(excerpt);
  if (chars.length <= characterLimit && lines.length <= lineLimit) return { excerpt: text, canExpand: false };

  return { excerpt: `${chars.slice(0, characterLimit).join("").trimEnd()}…`, canExpand: true };
}
