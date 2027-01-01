import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { findTokens, render } from '../shared/template.ts';
import { parseNumbers } from '../server/phone.ts';
import { describeTable, readTable } from '../server/spreadsheet.ts';

const book = (rows: unknown[][]) => {
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet(rows), 'Family');
  return XLSX.write(b, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};

test('Indian numbers in the ways people write them', () => {
  for (const raw of ['9876543210', '98765 43210', '98765-43210', '09876543210', '919876543210', '+91 98765 43210', '0091 9876543210', ' (+91) 98765-43210 ']) {
    assert.deepEqual(parseNumbers(raw), ['+919876543210'], raw);
  }
});
test('foreign numbers with + are kept', () => {
  assert.deepEqual(parseNumbers('+1 415 555 2671'), ['+14155552671']);
  assert.deepEqual(parseNumbers('+44 7400 123456'), ['+447400123456']);
});
test('two numbers in one cell, in order', () => {
  for (const sep of [' / ', '/', ', ', '\n', ' or ', ' & ']) assert.deepEqual(parseNumbers(`9876543210${sep}9123456780`), ['+919876543210', '+919123456780'], JSON.stringify(sep));
});
test('things that are not mobile numbers', () => {
  for (const raw of ['', 'n/a', '12345', '987654321', '98765432101', '1234567890', '022 2266 1234']) assert.deepEqual(parseNumbers(raw), [], raw);
});

test('numeric cells keep every digit', () => {
  const t = readTable(book([['Name', 'Mobile', 'City'], ['Asha', 919876543210, 'Surat'], ['Ravi', 9123456780, '']]), 'a.xlsx');
  assert.deepEqual(t.rows, [['Asha', '919876543210', 'Surat'], ['Ravi', '9123456780', '']]);
  assert.deepEqual(describeTable(t).guess, { nameCol: 'Name', phoneCol: 'Mobile' });
});
test('sheet without a header row keeps the first person', () => {
  const t = readTable(book([['Asha', 9876543210], ['Ravi', 9123456780]]), 'a.xlsx');
  assert.deepEqual(t.columns, ['Column A', 'Column B']);
  assert.equal(t.rows.length, 2);
  assert.deepEqual(describeTable(t).guess, { nameCol: 'Column A', phoneCol: 'Column B' });
});
test('csv keeps + and Gujarati names', () => {
  const t = readTable(Buffer.from('\uFEFFName,Phone\nઆશા,+919876543210\n'), 'a.csv');
  assert.deepEqual(t.rows, [['આશા', '+919876543210']]);
});
test('repeated and blank headers get unique names', () => {
  assert.deepEqual(readTable(book([['Name', 'Name', '', 'No'], ['a', 'b', 'c', 9876543210]]), 'a.xlsx').columns, ['Name', 'Name 2', 'Column C', 'No']);
});
test('empty file is refused', () => assert.throws(() => readTable(book([[]]), 'a.xlsx'), /no rows/));

test('placeholders', () => {
  assert.deepEqual(findTokens('Hi { name }, {Name} {city}', ['Name', 'Mobile']), { used: ['Name'], unknown: ['city'] });
  assert.equal(render('Hi {name}!', { Name: '$& Asha' }, {}), 'Hi $& Asha!');
  assert.equal(render('Hi {name}!', { Name: ' ' }, { Name: 'Family' }), 'Hi Family!');
});
