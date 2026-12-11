import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

process.env.SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_ANON_KEY = 'a'.repeat(30)
process.env.SUPABASE_SERVICE_ROLE_KEY = 'b'.repeat(30)
process.env.NODE_ENV = 'test'

let server: Server
let base = ''

before(async () => {
  const { createApp } = await import('../src/app.js')
  server = createApp().listen(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
})
after(() => { server.close() })

test('health is public', async () => {
  const res = await fetch(`${base}/health`)
  assert.equal(res.status, 200)
  assert.equal((await res.json() as { status: string }).status, 'ok')
})

test('protected routes reject requests with no token', async () => {
  for (const path of ['/me', '/admin/users', '/admin/commission-rules', '/admin/audit-log']) {
    const res = await fetch(`${base}${path}`)
    assert.equal(res.status, 401, path)
    assert.equal((await res.json() as { error: { code: string } }).error.code, 'UNAUTHORIZED')
  }
})

test('unknown routes return JSON 404', async () => {
  const res = await fetch(`${base}/nope`)
  assert.equal(res.status, 404)
  assert.equal((await res.json() as { error: { code: string } }).error.code, 'NOT_FOUND')
})

test('security headers are set and x-powered-by is hidden', async () => {
  const res = await fetch(`${base}/health`)
  assert.equal(res.headers.get('x-powered-by'), null)
  assert.ok(res.headers.get('x-content-type-options'))
})

test('malformed JSON gets a clean 400', async () => {
  const res = await fetch(`${base}/me`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{bad' })
  assert.equal(res.status, 400)
})

test('auth endpoints validate input before touching Supabase', async () => {
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  assert.equal((await post('/auth/login', { email: 'not-an-email', password: 'x' })).status, 400)
  assert.equal((await post('/auth/register', { email: 'a@b.co', password: 'short', fullName: 'A', phone: '1' })).status, 400)
  assert.equal((await post('/auth/refresh', {})).status, 400)
  assert.equal((await post('/auth/forgot-password', { email: 'nope' })).status, 400)
})

test('logout and reset-password need a token', async () => {
  assert.equal((await fetch(`${base}/auth/logout`, { method: 'POST' })).status, 401)
  assert.equal((await fetch(`${base}/auth/reset-password`, { method: 'POST' })).status, 401)
  assert.equal((await fetch(`${base}/me/market`)).status, 401)
})

test('register accepts customer or provider but never admin', async () => {
  const attempt = (accountType: string) =>
    fetch(`${base}/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', password: 'longenough1', fullName: 'Ann', phone: 'bad', accountType }),
    })
  // phone is deliberately invalid so no request reaches Supabase; we check which field is blamed.
  for (const bad of ['admin', 'superuser']) {
    const body = (await (await attempt(bad)).json()) as { error: { details: { field: string }[] } }
    assert.ok(body.error.details.some((d) => d.field === 'accountType'), `${bad} must be rejected`)
  }
  for (const ok of ['customer', 'provider']) {
    const body = (await (await attempt(ok)).json()) as { error: { details: { field: string }[] } }
    assert.ok(!body.error.details.some((d) => d.field === 'accountType'), `${ok} must be accepted`)
  }
})

test('provider and provider-review routes need a token', async () => {
  for (const [method, path] of [['GET', '/provider/application'], ['PUT', '/provider/profile'], ['POST', '/provider/submit'], ['POST', '/provider/documents'], ['GET', '/admin/provider-applications'], ['POST', '/admin/provider-applications/x/review']]) {
    const res = await fetch(`${base}${path}`, { method })
    assert.equal(res.status, 401, `${method} ${path}`)
  }
})

test('admin stats, categories and user search need a token', async () => {
  for (const [method, path] of [['GET', '/admin/stats'], ['GET', '/admin/service-categories'], ['POST', '/admin/service-categories'], ['PATCH', '/admin/service-categories/x'], ['GET', '/admin/users?q=ann']]) {
    assert.equal((await fetch(`${base}${path}`, { method })).status, 401, `${method} ${path}`)
  }
})