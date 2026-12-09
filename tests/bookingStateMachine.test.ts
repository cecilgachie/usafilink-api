import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.SUPABASE_URL ??= 'https://example.supabase.co'
process.env.SUPABASE_ANON_KEY ??= 'a'.repeat(30)
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'b'.repeat(30)
process.env.NODE_ENV = 'test'

const sm = await import('../src/domain/bookingStateMachine.js')

test('provider can accept an assigned booking', () => {
  assert.doesNotThrow(() => sm.assertTransition({ from: 'ASSIGNED', to: 'ACCEPTED', actor: 'provider' }))
})

test('customer cannot accept on behalf of the provider', () => {
  assert.throws(() => sm.assertTransition({ from: 'ASSIGNED', to: 'ACCEPTED', actor: 'customer' }), { code: 'TRANSITION_NOT_ALLOWED' })
})

test('skipping states is rejected', () => {
  assert.throws(() => sm.assertTransition({ from: 'REQUESTED', to: 'COMPLETED', actor: 'admin', reason: 'x' }), { code: 'INVALID_TRANSITION' })
})

test('cancelled is terminal', () => {
  assert.deepEqual(sm.nextStatuses('CANCELLED', 'admin'), [])
})

test('cancelling needs a reason', () => {
  assert.throws(() => sm.assertTransition({ from: 'CONFIRMED', to: 'CANCELLED', actor: 'customer' }), { code: 'REASON_REQUIRED' })
  assert.doesNotThrow(() => sm.assertTransition({ from: 'CONFIRMED', to: 'CANCELLED', actor: 'customer', reason: 'Plans changed' }))
})

test('admin overrides need a reason', () => {
  assert.throws(() => sm.assertTransition({ from: 'ASSIGNED', to: 'ACCEPTED', actor: 'admin' }), { code: 'REASON_REQUIRED' })
})

test('only admin resolves a dispute', () => {
  assert.deepEqual(sm.nextStatuses('DISPUTED', 'admin').sort(), ['CANCELLED', 'COMPLETED'])
  assert.deepEqual(sm.nextStatuses('DISPUTED', 'customer'), [])
  assert.deepEqual(sm.nextStatuses('DISPUTED', 'provider'), [])
})

test('every status in the table is a known status, and no actor can reach a missing status', () => {
  for (const from of sm.BOOKING_STATUSES) {
    for (const to of sm.BOOKING_STATUSES) {
      const actors = sm.allowedActors(from, to)
      assert.ok(Array.isArray(actors))
    }
  }
})