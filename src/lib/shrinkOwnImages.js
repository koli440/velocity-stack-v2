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

/** @returns {Promise<{ avatar_url?: string, banner_url?: string }>} the new URLs of images it replaced */
export async function shrinkOwnImagesOnce(client, profile) {
  const changed = {}
  if (typeof window === 'undefined' || !profile?.id) return changed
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
