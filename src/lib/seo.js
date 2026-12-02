// Shared SEO constants/helpers. Canonical host has no "www".
export const SITE_URL = 'https://velocity-stack.app'
export const SITE_NAME = 'VelocityStack'
export const SITE_DESCRIPTION =
  'Pure speed, cadence & power durational analysis for track cyclists: velodrome telemetry, power profiles, interval templates and coaching.'

export const TITLE_SUFFIX = ` | ${SITE_NAME}`
export const MAX_TITLE = 60
export const MAX_DESCRIPTION = 155

// Truncate at a word boundary with an ellipsis so `text` fits in `max` chars.
export function truncateWords(text, max) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1)
  const sp = cut.lastIndexOf(' ')
  const base = (sp >= Math.floor(max / 3) ? cut.slice(0, sp) : cut).replace(/[\s,;:(\-–]+$/, '')
  return `${base}…`
}

// Page title (before the layout's ' | VelocityStack' template) so the final title is <= 60 chars.
export const fitTitle = (title) => truncateWords(title, MAX_TITLE - TITLE_SUFFIX.length)

export function trackTitle(name, country) {
  const budget = MAX_TITLE - TITLE_SUFFIX.length
  let tail = ` velodrome${country ? `, ${country}` : ''}`
  // Very long country names: drop the country rather than crush the track name.
  if (budget - tail.length < 16) tail = ' velodrome'
  return `${truncateWords(name, budget - tail.length)}${tail}`
}

export const fitDescription = (d) => truncateWords(d, MAX_DESCRIPTION)

// Private/authenticated pages: keep out of search results.
export const noindex = (title, description) => ({
  title,
  ...(description ? { description } : {}),
  alternates: { canonical: null },
  robots: { index: false, follow: false },
})

// Public pages: unique title/description plus a canonical URL.
export const publicPage = (path, title, description) => ({
  title,
  description,
  alternates: { canonical: path },
  openGraph: { type: 'website', siteName: SITE_NAME, title, description, url: path },
})

// Signed-in app areas, auth flows and APIs: kept out of crawlers' way so the crawl budget goes to public pages.
// A trailing `$` matches that exact path only (e.g. /coach but not /coaching).
export const PRIVATE_PATHS = [
  '/api/',
  '/admin/',
  '/settings',
  '/connections',
  '/auth/',
  '/oauth/',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/activities',
  '/aero-lab',
  '/calendar',
  '/chat',
  '/coach$',
  '/coach/',
  '/c/',
  '/developers$',
  '/gym/',
  '/lab',
  '/morning-check',
  '/coaches',
  '/feedback',
  '/fitness',
  '/payments',
  '/pb-vault',
  '/recap/',
  '/report-bug',
  '/riders',
  '/templates',
  '/training-plan',
]

// No public page takes query parameters, so every `?…` URL (Next.js `_rsc` prefetches, `?scope=`, `?next=`,
// utm/ref tags) is a duplicate of a page crawlers already know.
export const DISALLOWED_PATTERNS = ['/*?']

// Exceptions to DISALLOWED_PATTERNS (longer rules win): page assets crawlers need to render pages and
// Next.js social-card images, whose URLs carry a cache-busting `?<hash>`.
export const CRAWLABLE_ASSETS = ['/_next/static/', '/_next/image', '/*opengraph-image', '/*twitter-image']

export const PUBLIC_PATHS = ['/', '/how-it-works', '/about', '/dsl-guide', '/whats-new', '/blog', '/velodromes', '/import-help', '/import', '/import/strava', '/import/garmin', '/import/fit', '/gears', '/pursuit', '/track', '/coaching', '/analysis-templates', '/claude', '/privacy', '/terms']
