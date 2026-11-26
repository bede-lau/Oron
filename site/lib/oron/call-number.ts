/** UK standard geographic and mobile formats. Local trunk prefixes and service ranges are never inferred. */
export function ukCallNumber(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 28 || /[^+0-9 -]/u.test(value) || !/^\+44[\d -]+$/.test(value)) return null;
  const number = value.replace(/[ -]/g, '');
  return /^\+44(?:[12]\d{9}|7[1-57-9]\d{8})$/.test(number) ? number : null;
}
