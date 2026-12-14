// Rider card banners (Find riders hero cards, rider detail page, Settings > Profile picker).
// A banner id is '<style>-<variant>'; profiles.banner stores the rider's choice, NULL means
// automatic: picked from the rider's id, so it stays the same on every visit.
// Shapes are drawn in a 320x96 box (see RiderBanner).

import { downscaleImage } from './imageResize.js'

export const BANNER_W = 320
export const BANNER_H = 96

const TRACK = [
  ['#c8925a', 18], ['#8a5a33', 30], ['#a9b1ba', 10], ['#d9b48a', 24], ['#6b4226', 14], ['#7c8794', 34],
]
const TRACE = ['#00F5A0', '#38BDF8', '#fb923c', '#a78bfa', '#f472b6', '#facc15']
const OVAL = [
  ['#062a20', '#00F5A0'], ['#0b1e33', '#38BDF8'], ['#2a1405', '#fb923c'],
  ['#1e1533', '#a78bfa'], ['#2e0f1f', '#f472b6'], ['#2a2205', '#facc15'],
]
const STRIPES = [
  ['#0f172a', '#f97316', '#fde68a'], ['#0b1e33', '#38BDF8', '#e2e8f0'], ['#111827', '#00F5A0', '#a78bfa'],
  ['#1e1b4b', '#f472b6', '#fef3c7'], ['#0f172a', '#facc15', '#38BDF8'], ['#052e2b', '#2dd4bf', '#f8fafc'],
]

export const BANNER_STYLES = Object.freeze([
  { key: 'track', label: 'Track markings', variants: TRACK.length },
  { key: 'trace', label: 'Ride trace', variants: TRACE.length },
  { key: 'oval', label: 'Coloured oval', variants: OVAL.length },
  { key: 'stripes', label: 'Kit stripes', variants: STRIPES.length },
])

/** Every banner id, grouped by style: track-0 … stripes-5. */
export const BANNER_IDS = Object.freeze(
  BANNER_STYLES.flatMap((s) => Array.from({ length: s.variants }, (_, i) => `${s.key}-${i}`))
)

export function isValidBanner(id) {
  return typeof id === 'string' && BANNER_IDS.includes(id)
}

// FNV-1a, 32-bit unsigned.
export function hashString(str) {
  let h = 0x811c9dc5
  const s = String(str ?? '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

// Small deterministic PRNG (mulberry32).
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The banner to show: the rider's choice when valid, else one picked from their id. */
export function resolveBanner(riderId, chosen) {
  const seed = hashString(riderId)
  const id = isValidBanner(chosen) ? chosen : BANNER_IDS[seed % BANNER_IDS.length]
  const [style, v] = id.split('-')
  return { id, style, variant: Number(v), seed }
}

const r1 = (n) => Math.round(n * 10) / 10

// Band that rises to the right by k px across the banner.
const band = (y0, h, k, fill, opacity = 1) => ({
  type: 'polygon',
  points: `0,${y0} ${BANNER_W},${y0 - k} ${BANNER_W},${y0 - k + h} 0,${y0 + h}`,
  fill,
  opacity,
})

function trackShapes(variant) {
  const [wood, k] = TRACK[variant]
  const shapes = [{ type: 'rect', x: 0, y: 0, w: BANNER_W, h: BANNER_H, fill: wood }]
  for (let i = -2; i < 14; i++) shapes.push(band(i * 9, 0.8, k, '#000000', 0.08)) // boards
  shapes.push(band(78, 30, k, '#38bdf8', 0.9)) // côte d'azur
  shapes.push(band(70, 3, k, '#0f172a')) // measurement line
  shapes.push(band(52, 3, k, '#dc2626')) // sprinter's line
  shapes.push(band(26, 3, k, '#2563eb')) // stayer's line
  return shapes
}

function traceShapes(variant, seed) {
  const color = TRACE[variant]
  const rand = rng(seed)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const shapes = [{ type: 'rect', x: 0, y: 0, w: BANNER_W, h: BANNER_H, fill: '#0B0F17' }]
  for (let x = 0; x < BANNER_W;) {
    const w = pick([6, 8, 10, 14, 20])
    const h = rand() < 0.35 ? pick([14, 18, 22, 30, 40, 56, 70]) : pick([10, 14, 18, 22])
    shapes.push({ type: 'rect', x, y: BANNER_H - h, w: w - 2, h, rx: 1.5, fill: color, opacity: h < 30 ? 0.35 : 0.8 })
    x += w
  }
  return shapes
}

function ovalShapes(variant, seed) {
  const [bg, color] = OVAL[variant]
  const rand = rng(seed)
  const scale = 1 + rand() * 0.35
  const dx = Math.round(rand() * 120 - 60)
  const w = 272 * scale
  const h = 68 * scale
  const shapes = [{ type: 'rect', x: 0, y: 0, w: BANNER_W, h: BANNER_H, fill: bg }]
  ;[0.55, 0.35, 0.2].forEach((opacity, i) => {
    const pad = i * 16 * scale
    const rh = h - 1.2 * pad
    shapes.push({
      type: 'rect', x: r1(24 + dx + pad), y: r1(14 + pad * 0.6 - (scale - 1) * 20), w: r1(w - 2 * pad), h: r1(rh),
      rx: r1(rh / 2), fill: 'none', stroke: color, opacity,
    })
  })
  return shapes
}

function stripeShapes(variant, seed) {
  const [bg, c1, c2] = STRIPES[variant]
  const off = seed % 90
  const shapes = [{ type: 'rect', x: 0, y: 0, w: BANNER_W, h: BANNER_H, fill: bg }]
  for (let x = -200; x < 400; x += 90) {
    const a = x + off
    shapes.push({ type: 'polygon', points: `${a},96 ${a + 40},96 ${a + 120},0 ${a + 80},0`, fill: c1 })
    shapes.push({ type: 'polygon', points: `${a + 44},96 ${a + 56},96 ${a + 136},0 ${a + 124},0`, fill: c2 })
  }
  return shapes
}

/** SVG shapes for a rider's banner (see resolveBanner). */
export function bannerShapes(riderId, chosen) {
  const { style, variant, seed } = resolveBanner(riderId, chosen)
  if (style === 'track') return trackShapes(variant)
  if (style === 'trace') return traceShapes(variant, seed)
  if (style === 'oval') return ovalShapes(variant, seed)
  return stripeShapes(variant, seed)
}

// Own banner images: public `rider-banners` bucket under `<user_id>/`, URL in profiles.banner_url
// (CHECK constraint in migration 20270205000000 accepts only the rider's own objects).
export const BANNER_BUCKET = 'rider-banners'
// Uploads are downscaled in the browser to this longest side before they are stored.
export const BANNER_MAX_DIMENSION = 1600
export const MAX_BANNER_BYTES = 5 * 1024 * 1024
export const ALLOWED_BANNER_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp'])
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** @returns {string|null} an error message, or null when the file can be uploaded */
export function validateBannerFile(file) {
  if (!file) return 'No file selected'
  if (!ALLOWED_BANNER_TYPES.includes(file.type)) return 'Only JPG, PNG or WebP images are allowed'
  if (file.size > MAX_BANNER_BYTES) return 'Image is larger than 5 MB'
  return null
}

// A new object name per upload keeps CDN/browser caches from serving the old image.
export function buildBannerPath({ userId, mimeType, version = Date.now() }) {
  return `${userId}/banner-${version}.${EXTENSIONS[mimeType] || 'jpg'}`
}

/** Only images from the rider's own folder of the banners bucket are shown. */
export function isOwnBannerUrl(url, riderId) {
  if (typeof url !== 'string' || !riderId) return false
  const re = new RegExp(`^https://[^/?#@]+/storage/v1/object/public/${BANNER_BUCKET}/${riderId}/banner-[0-9]+\\.(jpg|png|webp)$`)
  return re.test(url)
}

async function removeBannerObjects(client, userId, keepPath = null) {
  const bucket = client.storage.from(BANNER_BUCKET)
  const { data } = await bucket.list(userId)
  const stale = (data || []).map((o) => `${userId}/${o.name}`).filter((p) => p !== keepPath)
  if (stale.length) await bucket.remove(stale)
}

/** Uploads the file, stores its URL on the profile and removes the previous images. */
export async function uploadBannerImage(client, { userId, file }) {
  const invalid = validateBannerFile(file)
  if (invalid) return { url: null, error: new Error(invalid) }
  if (!userId) return { url: null, error: new Error('Not signed in') }
  const upload = await downscaleImage(file, BANNER_MAX_DIMENSION)
  const mimeType = upload.type || file.type
  const path = buildBannerPath({ userId, mimeType })
  const bucket = client.storage.from(BANNER_BUCKET)
  const { error: uploadError } = await bucket.upload(path, upload, { contentType: mimeType, cacheControl: '3600' })
  if (uploadError) return { url: null, error: uploadError }
  const url = bucket.getPublicUrl(path).data?.publicUrl
  const { error } = await client.from('profiles').update({ banner_url: url }).eq('id', userId)
  if (error) {
    await bucket.remove([path])
    return { url: null, error }
  }
  await removeBannerObjects(client, userId, path)
  return { url, error: null }
}

/** Clears profiles.banner_url and deletes the rider's stored banner images. */
export async function removeBannerImage(client, { userId }) {
  if (!userId) return { error: new Error('Not signed in') }
  const { error } = await client.from('profiles').update({ banner_url: null }).eq('id', userId)
  if (error) return { error }
  await removeBannerObjects(client, userId)
  return { error: null }
}

/** Saves a built-in banner choice ('track-2' …) or null for automatic. Saved immediately. */
export async function saveBannerChoice(client, { userId, banner }) {
  if (!userId) return { error: new Error('Not signed in') }
  const value = isValidBanner(banner) ? banner : null
  const { error } = await client.from('profiles').update({ banner: value }).eq('id', userId)
  return { error: error || null }
}
