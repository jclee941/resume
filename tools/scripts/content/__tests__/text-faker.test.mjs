import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fakeText } from '../fixtures/text-faker.mjs';

test('splits mixed Latin and Hangul tokens while preserving 다. ending', () => {
  const input = '계층형 Terraform IaC입니다.';
  const fake = fakeText(input);

  assert.ok(fake.endsWith('다.'), `expected 다. ending, got: ${fake}`);
  assert.match(fake, /^\p{Script=Hangul}+ [A-Za-z]+ [A-Za-z]+\p{Script=Hangul}+다\.$/u);
  assert.ok(!fake.includes('계층형'));
  assert.ok(!fake.includes('Terraform'));
  assert.ok(!fake.includes('IaC'));
});

test('splits mixed Latin and Japanese script tokens without turning CJK into Latin', () => {
  const input = 'Cloudflareで運用する';
  const fake = fakeText(input);

  assert.match(fake, /^[A-Za-z]+\p{Script=Hiragana}+\p{Script=Han}+\p{Script=Hiragana}+$/u);
  assert.ok(!fake.includes('Cloudflare'));
  assert.ok(!fake.includes('運用'));
});
