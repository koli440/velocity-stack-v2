// src/lib/shrinkOwnImages.js
//
// One-time self-heal for avatars / banners uploaded before uploads were downscaled (3-4 MB originals served to
// every viewer). When the owner opens the app, an oversized image of theirs is downloaded once, downscaled in
// the browser and uploaded again through the normal upload path (their own token, same bucket rules).
// Best effort and silent: any failure leaves the current image as it is.

import { uploadAvatar } from './avatars.js'
import { uploadBannerImage, isOwnBannerUrl } from './riderBanner.js'

export const OVERSIZED_BYTES = 600 * 1024
const DONE_KEY = 'vs-images-shrunk-v1'

async function sizeOf(url) {
  const res = await fetch(url, { method: 'HEAD' })
  return res.ok ? Number(res.headers.get('content-length')) || 0 : 0
}

async function refetchAsFile(url, name) {
  const res = await fetch(url)
  if (!res.ok) return null
  const blob = await res.blob()
  return new File([blob], name, { type: blob.type || 'image/jpeg' })
}

// The profile loads several times at start-up (session, auth event, profile refresh). Overlapping runs each
// uploaded a copy and then deleted the other's, which left the profile pointing at a deleted image.
let running = null

/** @returns {Promise<{ avatar_url?: string, banner_url?: string }>} the new URLs of images it replaced */
export function shrinkOwnImagesOnce(client, profile) {
  if (typeof window === 'undefined' || !profile?.id) return Promise.resolve({})
  if (running) return running.then(() => ({}))
  running = shrinkOnce(client, profile).finally(() => {
    running = null
  })
  return running
}

async function shrinkOnce(client, profile) {
  const changed = {}
  try {
    if (window.localStorage.getItem(DONE_KEY) === profile.id) return changed
    if (profile.avatar_url && (await sizeOf(profile.avatar_url)) > OVERSIZED_BYTES) {
      const file = await refetchAsFile(profile.avatar_url, 'avatar')
      const { url } = file ? await uploadAvatar(client, { userId: profile.id, file }) : {}
      if (url) changed.avatar_url = url
    }
    if (isOwnBannerUrl(profile.banner_url, profile.id) && (await sizeOf(profile.banner_url)) > OVERSIZED_BYTES) {
      const file = await refetchAsFile(profile.banner_url, 'banner')
      const { url } = file ? await uploadBannerImage(client, { userId: profile.id, file }) : {}
      if (url) changed.banner_url = url
    }
    window.localStorage.setItem(DONE_KEY, profile.id)
  } catch {
    // try again next visit
  }
  return changed
}
