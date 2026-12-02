import { SITE_URL, PUBLIC_PATHS } from '../lib/seo'
import { isIndexableTrack } from '../lib/trackSlug'
import { loadPublicTracks } from '../lib/server/publicTracks'
import { loadNews } from '../lib/server/newsContent'
import { loadPublishedPosts } from '../lib/server/blogContent'
import { postUrl, instantMs } from '../lib/blog'

export const revalidate = 3600

// lastmod only where we know when the content really changed. A deploy-time or "now" date on every
// page tells crawlers the whole site changed on each deploy/revalidation and burns crawl budget.
const lastmod = (d) => (d ? { lastModified: new Date(d) } : {})

export default async function sitemap() {
  const news = loadNews()
  const posts = loadPublishedPosts()
  const tracks = (await loadPublicTracks()).filter(isIndexableTrack)

  const pages = PUBLIC_PATHS.map((p) => ({
    url: p === '/' ? SITE_URL : `${SITE_URL}${p}`,
    ...(p === '/whats-new' ? lastmod(news[0]?.date) : p === '/blog' && posts[0] ? lastmod(instantMs(posts[0].updated)) : {}),
    changeFrequency: p === '/whats-new' || p === '/blog' ? 'weekly' : 'monthly',
    priority: p === '/' ? 1 : 0.6,
  }))
  const trackPages = tracks.map((t) => ({
    url: `${SITE_URL}/velodromes/${t.slug}`,
    ...lastmod(t.created_at),
    changeFrequency: 'monthly',
    priority: 0.5,
  }))
  const postPages = posts.map((p) => ({
    url: postUrl(p),
    lastModified: new Date(instantMs(p.updated)),
    changeFrequency: 'monthly',
    priority: 0.7,
  }))
  return [...pages, ...postPages, ...trackPages]
}
