import { toCopyText } from './copy-text';

it('escapes free text so that it cannot break out of its COPY column', () => {
  const text = toCopyText('id', [
    { position: 2, transactionDate: 'd', content: 'a\tb\nc\\N\r', amount: '1', type: 'DEPOSIT' },
  ]);
  expect(text).toBe('id\t2\td\ta\\tb\\nc\\\\N\\r\t1\tDEPOSIT\n');
});
