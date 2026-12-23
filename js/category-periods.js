// Use recorded expense dates, not the date of the funding paycheck.
function entryPeriod(entry, scope) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:$|T)/.exec(entry.occurredAt ?? '');
  if (!match) return null;
  return scope === 'monthly' ? `${match[1]}-${match[2]}` : match[1];
}

export function currentCategoryPeriod(scope, now = new Date()) {
  const year = String(now.getFullYear()).padStart(4, '0');
  return scope === 'monthly' ? `${year}-${String(now.getMonth() + 1).padStart(2, '0')}` : year;
}

export function categoryPeriods(paychecks, scope, now = new Date()) {
  const periods = new Set([currentCategoryPeriod(scope, now)]);
  for (const paycheck of paychecks) for (const entry of paycheck.entries ?? []) {
    if (entry.kind !== 'expense') continue;
    const period = entryPeriod(entry, scope);
    if (period) periods.add(period);
  }
  return [...periods].sort().reverse();
}

export function categorySpendingEntries(paychecks, scope, selectedId, period) {
  const periodScope = scope === 'monthly' || scope === 'yearly';
  return paychecks.flatMap((paycheck) => {
    if (scope === 'selected' && paycheck.id !== selectedId) return [];
    return (paycheck.entries ?? [])
      .filter((entry) => entry.kind === 'expense' && Number.isSafeInteger(entry.usdMinor)
        && (!periodScope || (period != null && entryPeriod(entry, scope) === period)))
      .map((entry) => ({ paycheck, entry }));
  });
}
