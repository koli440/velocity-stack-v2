import test from 'node:test'
import assert from 'node:assert/strict'
import { shrinkOwnImagesOnce } from '../shrinkOwnImages.js'

const UID = '11111111-1111-1111-1111-111111111111'
const URL_OLD = `https://x.supabase.co/storage/v1/object/public/avatars/${UID}/avatar-1.jpg`

test('overlapping profile loads shrink the avatar once and keep it', async () => {
  const store = new Map([[`${UID}/avatar-1.jpg`, 1]])
  const profile = { avatar_url: URL_OLD }
  const bucket = {
    upload: async (path) => {
      store.set(path, 1)
      return { error: null }
    },
    getPublicUrl: (path) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/avatars/${path}` } }),
    list: async () => ({ data: [...store.keys()].map((k) => ({ name: k.split('/')[1] })) }),
    remove: async (paths) => {
      paths.forEach((p) => store.delete(p))
      return { error: null }
    },
  }
  const client = {
    storage: { from: () => bucket },
    from: () => ({
      update: (row) => {
        Object.assign(profile, row)
        return { eq: async () => ({ error: null }) }
      },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...profile }, error: null }) }) }),
    }),
  }
  const saved = { window: globalThis.window, fetch: globalThis.fetch, now: Date.now }
  let clock = 1000
  Date.now = () => ++clock // each upload gets its own file name, as in a real browser
  const local = new Map()
  globalThis.window = { localStorage: { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, v) } }
  globalThis.fetch = async (_url, opts) =>
    opts?.method === 'HEAD'
      ? { ok: true, headers: { get: () => String(4 * 1024 * 1024) } }
      : { ok: true, blob: async () => new Blob(['x'], { type: 'image/jpeg' }) }
  try {
    const p = { id: UID, avatar_url: URL_OLD }
    const results = await Promise.all([shrinkOwnImagesOnce(client, p), shrinkOwnImagesOnce(client, p), shrinkOwnImagesOnce(client, p)])
    const uploaded = [...store.keys()]
    assert.equal(uploaded.length, 1, 'exactly one image remains')
    assert.equal(profile.avatar_url.endsWith(uploaded[0]), true, 'the profile points at an existing image')
    assert.equal(results[0].avatar_url, profile.avatar_url)
  } finally {
    globalThis.window = saved.window
    globalThis.fetch = saved.fetch
    Date.now = saved.now
  }
})
