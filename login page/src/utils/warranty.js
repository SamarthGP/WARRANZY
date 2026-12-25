export const WARRANTY_CATEGORIES = [
  'Electronics',
  'Appliances',
  'Vehicles',
  'Gadgets',
  'Home & Furniture',
  'Other',
];

export function calculateExpiryDate(purchaseDate, durationValue, durationUnit) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(purchaseDate || '').trim());
  if (!match) return '';

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const count = Number(durationValue);
  if (!Number.isFinite(count) || count <= 0) return '';

  const monthsToAdd = durationUnit === 'years' ? count * 12 : count;
  const targetMonthIndex = month + monthsToAdd;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);

  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(
    clampedDay
  ).padStart(2, '0')}`;
}

export function formatDisplayDate(isoDate) {
  if (!isoDate) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function getTodayLocalIso(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatWarrantyDuration(item = {}) {
  const unit = String(item.durationUnit || '').trim().toLowerCase();
  const months = Number(item.warrantyDurationMonths) || 0;
  const rawVal = Number(item.durationValue) || 0;

  if (unit === 'years' && rawVal > 0) {
    return `${rawVal} ${rawVal === 1 ? 'Year' : 'Years'}`;
  }
  if (months >= 12 && months % 12 === 0) {
    const years = months / 12;
    return `${years} ${years === 1 ? 'Year' : 'Years'}`;
  }
  const effectiveMonths = months || rawVal || 12;
  return `${effectiveMonths} ${effectiveMonths === 1 ? 'Month' : 'Months'}`;
}

export function evaluateWarrantyStatusClient(expiryDate, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryDate || '').trim());
  if (!match) return null;
  const expiryUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const todayLocal = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const daysRemaining = Math.round((expiryUtc - todayLocal) / 86_400_000);
  if (daysRemaining < 0) return { status: 'expired', daysRemaining };
  if (daysRemaining <= 30) return { status: 'expiring_soon', daysRemaining };
  return { status: 'active', daysRemaining };
}

export function getStatusLabel(status, daysRemaining) {
  if (status === 'active') {
    return `Active · ${daysRemaining}d left`;
  }
  if (status === 'expiring_soon') {
    if (daysRemaining === 0) return 'Expires today';
    return `Expiring in ${daysRemaining}d`;
  }
  const ago = Math.abs(daysRemaining);
  return ago === 0 ? 'Expired' : `Expired ${ago}d ago`;
}
