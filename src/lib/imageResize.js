// src/lib/imageResize.js
//
// Browser-side downscale before upload (activity photos, avatars, banners): stored files and everything served
// from Storage stay small. Re-encoding also strips EXIF/GPS metadata. PNG stays PNG (transparency), the rest
// becomes JPEG. Outside a browser (or if decoding fails) the original file is returned unchanged.

import { fitWithin } from './activityPhotos.js'

/** Already small enough: keep the original bytes (no needless re-encode). */
const SMALL_ENOUGH_BYTES = 300 * 1024

export async function downscaleImage(file, maxDimension, { quality = 0.85, keepSmall = true } = {}) {
  if (!file || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = fitWithin(bitmap.width, bitmap.height, maxDimension)
    if (keepSmall && width === bitmap.width && file.size <= SMALL_ENOUGH_BYTES) {
      bitmap.close?.()
      return file
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process image'))), type, quality)
    )
  } catch {
    return file
  }
}
