import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

const DEFAULT_COUNTRY = 'IN';
const SEPARATOR = /[/,;|&\n\r]+|\s+(?:or|and)\s+/i;

function parseOne(raw: string): string | null {
  const text = raw.trim().replace(/^00(?=[1-9])/, '+');
  if (!text) return null;
  const phone = parsePhoneNumberFromString(text, DEFAULT_COUNTRY);
  if (!phone?.isValid()) return null;
  const type = phone.getType();
  // Some countries (US, Canada) don't distinguish mobile from landline.
  return type === 'MOBILE' || type === 'FIXED_LINE_OR_MOBILE' ? phone.number : null;
}

/** All mobile numbers in a cell as +E.164, in order, without repeats. */
export function parseNumbers(raw: string): string[] {
  const found = raw.split(SEPARATOR).map(parseOne).filter((n): n is string => n !== null);
  return [...new Set(found)];
}
