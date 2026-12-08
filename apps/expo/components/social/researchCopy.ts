const REDACTIONS = /\[(?:ORGANIZATION|PERSON|LOCATION|URL)\]/g;

export function formatResearchPost(text?: string) {
  return (text ?? "").replace(REDACTIONS, "[…]").trim();
}

export function omitGeneratedBio(bio?: string, example?: boolean) {
  const value = (bio ?? "").trim();
  return example && /^Interests:\s/i.test(value) ? "" : value;
}
