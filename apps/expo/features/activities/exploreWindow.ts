export function localWeekendWindow(today = new Date()) {
  const daysToSaturday = today.getDay() === 0 ? -1 : 6 - today.getDay();
  const year = today.getFullYear();
  const month = today.getMonth();
  const saturday = today.getDate() + daysToSaturday;
  return {
    from: new Date(year, month, saturday).toISOString(),
    to: new Date(year, month, saturday + 2).toISOString(),
  };
}
