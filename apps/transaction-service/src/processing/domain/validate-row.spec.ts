import type { RawRow } from './transaction-row';
import { validateRow } from './validate-row';

const row = (overrides: Partial<RawRow> = {}): RawRow => ({
  position: 2,
  sheet: null,
  rowNumber: 2,
  date: '21/03/2020 10:20:11',
  content: 'Any text there',
  amount: '+100.000',
  type: 'Deposit',
  columnCountMatches: true,
  ...overrides,
});
const codes = (overrides: Partial<RawRow>) => {
  const result = validateRow(row(overrides));
  return result.ok ? [] : result.errors.map((error) => error.code);
};

describe('validateRow', () => {
  it('accepts the deposit from the assignment', () => {
    expect(validateRow(row())).toEqual({
      ok: true,
      row: {
        position: 2,
        transactionDate: '2020-03-21T10:20:11+07:00',
        content: 'Any text there',
        amount: '100000',
        type: 'DEPOSIT',
      },
    });
  });

  it('accepts the withdrawal from the assignment', () => {
    expect(validateRow(row({ amount: '-50.000', type: 'Withdraw' }))).toMatchObject({
      row: { amount: '-50000', type: 'WITHDRAW' },
    });
  });

  it.each([
    ['100.000', '100000'],
    ['+1.234.567', '1234567'],
    ['+500', '500'],
    ['+999999999999999999', '999999999999999999'],
  ])('reads amount %s as %s', (amount, expected) => {
    expect(validateRow(row({ amount }))).toMatchObject({ ok: true, row: { amount: expected } });
  });

  it.each(['', '+', '100.50', '1.00.000', '100,000', '1e6', '0', '+0.000', '9'.repeat(19)])(
    'rejects amount "%s" instead of guessing',
    (amount) => expect(codes({ amount })).toEqual(['INVALID_AMOUNT']),
  );

  it.each(['31/02/2020 10:00:00', '29/02/2021 10:00:00', '21/03/2020 24:00:00', '2020-03-21', ''])(
    'rejects date "%s"',
    (date) => expect(codes({ date })).toEqual(['INVALID_DATE']),
  );

  it('accepts 29 February in a leap year', () => {
    expect(codes({ date: '29/02/2020 10:00:00' })).toEqual([]);
  });

  it.each([
    ['-50.000', 'Deposit'],
    ['+50.000', 'Withdraw'],
  ])('rejects %s as %s', (amount, type) => {
    expect(codes({ amount, type })).toEqual(['SIGN_TYPE_MISMATCH']);
  });

  it('does not treat inherited object keys as a type', () => {
    expect(codes({ type: 'constructor' })).toContain('INVALID_TYPE');
  });

  it('reports every problem in a row at once', () => {
    expect(codes({ date: 'x', amount: 'x', type: 'x', columnCountMatches: false })).toEqual([
      'COLUMN_COUNT',
      'INVALID_DATE',
      'INVALID_AMOUNT',
      'INVALID_TYPE',
    ]);
  });
});
