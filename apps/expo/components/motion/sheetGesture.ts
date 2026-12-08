const MIN_FLING_TRAVEL = 22;
const DOWNWARD_FLING_VELOCITY = 0.85;
const REVERSE_VELOCITY = -0.4;

export function sheetDragOffset(distance: number) {
  return distance >= 0 ? distance : -Math.min(14, Math.sqrt(-distance) * 1.1);
}

export function shouldDismissSheet(distance: number, velocity: number, sheetHeight: number) {
  if (velocity < REVERSE_VELOCITY) return false;

  const threshold = Math.min(108, Math.max(62, sheetHeight * 0.27));
  return distance >= threshold || (distance >= MIN_FLING_TRAVEL && velocity > DOWNWARD_FLING_VELOCITY);
}
