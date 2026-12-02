import { SITE_URL, PRIVATE_PATHS, DISALLOWED_PATTERNS, CRAWLABLE_ASSETS } from '../lib/seo'

export default function robots() {
  return {
    rules: [{ userAgent: '*', allow: ['/', ...CRAWLABLE_ASSETS], disallow: [...PRIVATE_PATHS, ...DISALLOWED_PATTERNS] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  }
}
