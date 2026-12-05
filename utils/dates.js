function daysInUtcMonth(year, monthIndexZeroBased) {
  // Day 0 of month + 1 gives the final calendar day of monthIndexZeroBased (handles leap years).
  return new Date(Date.UTC(year, monthIndexZeroBased + 1, 0)).getUTCDate();
}

export function getNextExpectedPayday(expectedPayday, referenceDate = new Date()) {
  if (!Number.isInteger(expectedPayday) || expectedPayday < 1 || expectedPayday > 31) {
    return null;
  }

  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();
  const todayDay = referenceDate.getUTCDate();

  const currentMonthDay = Math.min(expectedPayday, daysInUtcMonth(year, month));
  if (todayDay <= currentMonthDay) {
    return new Date(Date.UTC(year, month, currentMonthDay)).toISOString().slice(0, 10);
  }

  const nextMonth = month === 11 ? 0 : month + 1;
  const nextYear = month === 11 ? year + 1 : year;
  const nextMonthDay = Math.min(expectedPayday, daysInUtcMonth(nextYear, nextMonth));
  return new Date(Date.UTC(nextYear, nextMonth, nextMonthDay)).toISOString().slice(0, 10);
}
