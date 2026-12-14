// src/lib/profileImageCleanup.js
//
// Deletes a rider's old avatar / banner objects after an upload or removal. Two uploads can run at the same
// time (two tabs, or the image self-heal firing on overlapping profile loads), and each one used to delete
// every object except its own, so the loser could delete the image the profile ended up pointing at.
// The image the profile shows right now is therefore never deleted, and nothing is deleted when that
// cannot be read.

/** Storage path (`<user>/<file>`) of a public URL in the given bucket, or null. */
export function storagePathFromUrl(url, bucket) {
  if (typeof url !== 'string') return null
  const marker = `/storage/v1/object/public/${bucket}/`
  const at = url.indexOf(marker)
  return at === -1 ? null : decodeURIComponent(url.slice(at + marker.length).split(/[?#]/)[0]) || null
}

// Best effort: a failed cleanup only leaves an orphaned file behind.
export async function removeStaleProfileImages(client, { bucket, column, userId, keepPath = null }) {
  const { data: row, error } = await client.from('profiles').select(column).eq('id', userId).maybeSingle()
  if (error) return
  const keep = new Set([keepPath, storagePathFromUrl(row?.[column], bucket)].filter(Boolean))
  const store = client.storage.from(bucket)
  const { data } = await store.list(userId)
  const stale = (data || []).map((o) => `${userId}/${o.name}`).filter((p) => !keep.has(p))
  if (stale.length) await store.remove(stale)
}
