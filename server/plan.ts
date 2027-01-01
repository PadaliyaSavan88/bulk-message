import type { Plan, Sheet } from '../shared/types.ts';
import { findTokens, render } from '../shared/template.ts';

/** Works out exactly who would get what, without sending anything. */
export function buildPlan(sheet: Sheet): Plan {
  const { text, fallbacks, attachment } = sheet.draft;
  const { used, unknown } = findTokens(text, sheet.columns);
  const selected = sheet.people.filter((p) => p.selected);
  const label = (p: { name: string; phoneRaw: string }) => p.name || p.phoneRaw;

  const byNumber = new Map<string, typeof selected>();
  for (const person of selected) {
    if (person.status !== 'on' || !person.number || !person.waId) continue;
    byNumber.set(person.number, [...(byNumber.get(person.number) ?? []), person]);
  }
  const kept = [...byNumber.values()].map(([first]) => first);

  const blanks = used
    .map((column) => ({
      column,
      people: kept.filter((p) => !p.data[column]?.trim()).map(label),
      fallback: (fallbacks[column] ?? '').trim(),
    }))
    .filter((b) => b.people.length > 0);

  const unchecked = selected.filter((p) => p.status === 'unchecked').length;
  const problems: string[] = [];
  if (!text.trim() && !attachment) problems.push('Write a message or add an attachment.');
  for (const name of unknown) problems.push(`{${name}} isn't a column in this list.`);
  for (const b of blanks) if (!b.fallback) problems.push(`Choose what to use when {${b.column}} is blank.`);
  if (unchecked > 0) problems.push(`${unchecked} selected ${unchecked === 1 ? 'number is' : 'numbers are'} still waiting to be checked.`);
  if (kept.length === 0) problems.push('Nobody on WhatsApp is selected.');

  return {
    recipients: kept.map((p) => ({
      personId: p.id, name: p.name, number: p.number!, waId: p.waId!,
      text: render(text, p.data, fallbacks).trim(),
    })),
    duplicates: [...byNumber].filter(([, group]) => group.length > 1)
      .map(([number, [first, ...rest]]) => ({ number, kept: label(first), dropped: rest.map(label) })),
    blanks, unchecked, problems,
  };
}
