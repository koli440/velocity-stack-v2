import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PUBLIC_PATHS, PRIVATE_PATHS, DISALLOWED_PATTERNS, CRAWLABLE_ASSETS } from '../seo.js'

// Minimal robots.txt matcher (Google/Bing semantics: `*` wildcard, `$` end anchor, longest rule wins, Allow wins ties).
const toRe = (rule) => new RegExp('^' + rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$'))
const allowed = (url) => {
  const hits = [
    ...['/', ...CRAWLABLE_ASSETS].filter((r) => toRe(r).test(url)).map((r) => [r.length, true]),
    ...[...PRIVATE_PATHS, ...DISALLOWED_PATTERNS].filter((r) => toRe(r).test(url)).map((r) => [r.length, false]),
  ].sort((a, b) => b[0] - a[0] || Number(b[1]) - Number(a[1]))
  return hits.length ? hits[0][1] : true
}

test('public pages stay crawlable', () => {
  for (const p of [...PUBLIC_PATHS, '/velodromes/derby-derby-arena-gbr', '/blog/strava-alternative', '/developers/docs']) {
    assert.ok(allowed(p), p)
  }
})

test('app, auth and API routes are not crawled', () => {
  for (const p of ['/api/mcp', '/activities', '/activities/123', '/coach', '/coach/abc/calendar', '/chat', '/chat/1', '/lab', '/lab/power',
    '/payments', '/training-plan', '/gym/new', '/oauth/authorize', '/developers', '/recap/2026', '/recap/s/x', '/login']) {
    assert.ok(!allowed(p), p)
  }
})

test('parameter variants are not crawled, page assets and social images are', () => {
  for (const p of ['/?scope=following', '/blog?_rsc=abc', '/velodromes?utm_source=x', '/login?next=/developers']) assert.ok(!allowed(p), p)
  for (const p of ['/_next/static/chunks/main.js', '/_next/image?url=%2Fabout-photo.jpg&w=640&q=75', '/opengraph-image?1a2b', '/c/x/twitter-image?9f']) {
    assert.ok(allowed(p), p)
  }
})

test('sitemap does not stamp pages with a deploy-time or "now" lastmod', () => {
  const src = fs.readFileSync('src/app/sitemap.js', 'utf8')
  assert.ok(!/new Date\(\)/.test(src))
  assert.ok(!/statSync|mtime/.test(src))
})
