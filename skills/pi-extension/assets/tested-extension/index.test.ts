import { expect, test } from 'vitest';
import wordCount from './index.ts';
import { callTool } from './pi-session.ts';

test('counts words separated by any whitespace', async () => {
  const result = await callTool(wordCount, 'word_count', {
    text: 'one  two\nthree',
  });

  expect(result).toEqual({ text: '3 words', isError: false });
});
