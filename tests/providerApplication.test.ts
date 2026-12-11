import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.SUPABASE_URL ??= 'https://example.supabase.co'
process.env.SUPABASE_ANON_KEY ??= 'a'.repeat(30)
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'b'.repeat(30)
process.env.NODE_ENV = 'test'

const d = await import('../src/domain/providerApplication.js')

const complete = { displayName: 'Wanjiru', bio: 'Five years of experience cleaning homes.', activeServiceCount: 1, zoneCount: 1, windowCount: 3, documentTypes: ['national_id', 'selfie'] }

test('a complete application can be submitted', () => {
  assert.ok(d.computeSteps(complete).every((s) => s.done))
})

test('each missing piece blocks submission', () => {
  const pick = (over: object) => d.computeSteps({ ...complete, ...over }).filter((s) => !s.done).map((s) => s.key)
  assert.deepEqual(pick({ bio: 'too short' }), ['profile'])
  assert.deepEqual(pick({ activeServiceCount: 0 }), ['services'])
  assert.deepEqual(pick({ zoneCount: 0 }), ['zones'])
  assert.deepEqual(pick({ windowCount: 0 }), ['availability'])
  assert.deepEqual(pick({ documentTypes: ['national_id'] }), ['documents'])
  assert.deepEqual(pick({ documentTypes: ['reference_letter', 'good_conduct'] }), ['documents'])
})

test('availability: valid schedule passes', () => {
  assert.equal(d.validateWindows([{ weekday: 1, startMinute: 480, endMinute: 720 }, { weekday: 1, startMinute: 720, endMinute: 1020 }]), null)
})

test('availability: bad schedules are rejected', () => {
  const bad = (w: object[]) => d.validateWindows(w as never)
  assert.match(bad([{ weekday: 8, startMinute: 0, endMinute: 60 }])!, /Weekday/)
  assert.match(bad([{ weekday: 1, startMinute: 600, endMinute: 600 }])!, /after it starts/)
  assert.match(bad([{ weekday: 1, startMinute: 10, endMinute: 60 }])!, /15-minute/)
  assert.match(bad([{ weekday: 1, startMinute: 0, endMinute: 1500 }])!, /within one day/)
  assert.match(bad([{ weekday: 2, startMinute: 480, endMinute: 720 }, { weekday: 2, startMinute: 705, endMinute: 900 }])!, /overlap/)
  const five = [0, 1, 2, 3, 4].map((i) => ({ weekday: 3, startMinute: i * 120, endMinute: i * 120 + 60 }))
  assert.match(bad(five)!, /At most/)
})

test('file sniffing trusts the bytes, not the name', () => {
  assert.equal(d.sniffFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))?.mime, 'image/jpeg')
  assert.equal(d.sniffFileType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.mime, 'image/png')
  assert.equal(d.sniffFileType(Buffer.from('%PDF-1.7 ...'))?.isImage, false)
  assert.equal(d.sniffFileType(Buffer.from('<script>alert(1)</script>')), null)
  assert.equal(d.sniffFileType(Buffer.from('MZ\x90\x00')), null) // Windows executable
})

test('file names are sanitised', () => {
  assert.equal(d.cleanFileName('../../etc/passwd'), 'passwd')
  assert.equal(d.cleanFileName('my id <1>.jpg'), 'my id _1_.jpg')
  assert.ok(d.cleanFileName('a'.repeat(500)).length <= 120)
})

test('review decisions follow the allowed paths only', () => {
  assert.equal(d.reviewTransition('pending', 'approve'), 'approved')
  assert.equal(d.reviewTransition('pending', 'reject'), 'rejected')
  assert.equal(d.reviewTransition('approved', 'suspend'), 'suspended')
  assert.equal(d.reviewTransition('suspended', 'reinstate'), 'approved')
  assert.throws(() => d.reviewTransition('draft', 'approve'), { code: 'INVALID_REVIEW' })
  assert.throws(() => d.reviewTransition('rejected', 'approve'), { code: 'INVALID_REVIEW' })
  assert.throws(() => d.reviewTransition('approved', 'approve'), { code: 'INVALID_REVIEW' })
})

test('rejecting or suspending needs a note', () => {
  assert.ok(d.decisionNeedsNote('reject') && d.decisionNeedsNote('suspend'))
  assert.ok(!d.decisionNeedsNote('approve') && !d.decisionNeedsNote('reinstate'))
})