import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BANNER_IDS,
  BANNER_STYLES,
  isValidBanner,
  hashString,
  resolveBanner,
  bannerShapes,
  validateBannerFile,
  buildBannerPath,
  isOwnBannerUrl,
  saveBannerChoice,
} from '../riderBanner.js'

const ID = 'da31a9de-858d-434a-9dba-30fc421cccad'

test('24 built-in banners, ids match the database CHECK', () => {
  assert.equal(BANNER_IDS.length, 24)
  assert.deepEqual(BANNER_STYLES.map((s) => s.key), ['track', 'trace', 'oval', 'stripes'])
  for (const id of BANNER_IDS) assert.match(id, /^(track|trace|oval|stripes)-[0-5]$/)
  assert.ok(isValidBanner('oval-5'))
  assert.ok(!isValidBanner('oval-6'))
  assert.ok(!isValidBanner(null))
})

test('resolveBanner: chosen wins, automatic is stable per rider and varied across riders', () => {
  assert.equal(resolveBanner(ID, 'stripes-2').id, 'stripes-2')
  assert.equal(resolveBanner(ID, null).id, resolveBanner(ID, 'bogus').id)
  assert.equal(resolveBanner(ID).id, resolveBanner(ID).id)
  const seen = new Set()
  for (let i = 0; i < 200; i++) seen.add(resolveBanner(`rider-${i}`).id)
  assert.ok(seen.size >= 20, `only ${seen.size} distinct banners`)
  assert.equal(hashString('a'), hashString('a'))
  assert.notEqual(hashString('a'), hashString('b'))
})

test('bannerShapes is deterministic and draws something for every banner', () => {
  for (const id of BANNER_IDS) {
    const a = bannerShapes(ID, id)
    assert.ok(a.length > 1, id)
    assert.deepEqual(a, bannerShapes(ID, id))
  }
  // the ride trace differs between riders with the same choice
  assert.notDeepEqual(bannerShapes('x', 'trace-0'), bannerShapes('y', 'trace-0'))
})

test('own banner images: validation, path and URL check', () => {
  assert.equal(validateBannerFile(null), 'No file selected')
  assert.match(validateBannerFile({ type: 'image/gif', size: 1 }), /JPG/)
  assert.match(validateBannerFile({ type: 'image/png', size: 6 * 1024 * 1024 }), /5 MB/)
  assert.equal(validateBannerFile({ type: 'image/webp', size: 1000 }), null)
  assert.equal(buildBannerPath({ userId: 'u1', mimeType: 'image/png', version: 5 }), 'u1/banner-5.png')
  const url = `https://x.supabase.co/storage/v1/object/public/rider-banners/${ID}/banner-123.jpg`
  assert.ok(isOwnBannerUrl(url, ID))
  assert.ok(!isOwnBannerUrl(url, 'someone-else'))
  assert.ok(!isOwnBannerUrl('https://evil.example/banner.jpg', ID))
  assert.ok(!isOwnBannerUrl(null, ID))
})

test('saveBannerChoice stores valid ids and null for automatic', async () => {
  const calls = []
  const client = {
    from: () => ({ update: (v) => ({ eq: async (_c, id) => { calls.push({ v, id }); return { error: null } } }) }),
  }
  await saveBannerChoice(client, { userId: 'u1', banner: 'track-3' })
  await saveBannerChoice(client, { userId: 'u1', banner: 'nope' })
  assert.deepEqual(calls, [{ v: { banner: 'track-3' }, id: 'u1' }, { v: { banner: null }, id: 'u1' }])
  assert.ok((await saveBannerChoice(client, { userId: null })).error)
})
