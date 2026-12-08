const coverRatio = 16 / 9;
const maxCoverHeight = 240;

export function interestCoverFrame(availableWidth: number) {
  const width = Math.max(0, Math.min(availableWidth, maxCoverHeight * coverRatio));
  return { width, height: width / coverRatio };
}
