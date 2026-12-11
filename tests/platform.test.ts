import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/domain/slug.js'

test('slugify makes safe, readable slugs', () => {
  assert.equal(slugify('Post-event cleaning!'), 'post-event-cleaning')
  assert.equal(slugify('  Compound & Garden  '), 'compound-garden')
  assert.equal(slugify('Café Hélène'), 'cafe-helene')
  assert.equal(slugify('!!!'), '')
  assert.ok(slugify('a'.repeat(200)).length <= 60)
})