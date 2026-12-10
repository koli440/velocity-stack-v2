'use client'

import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  BANNER_STYLES,
  ALLOWED_BANNER_TYPES,
  resolveBanner,
  saveBannerChoice,
  uploadBannerImage,
  removeBannerImage,
  isOwnBannerUrl,
} from '../lib/riderBanner'
import RiderBanner from './RiderBanner'

// Settings > Profile: the banner shown on the rider's card (Find riders) and profile page.
// Choices are saved immediately, like the profile image.
export default function BannerPicker({ userId, banner: initialBanner, bannerUrl: initialUrl }) {
  const [banner, setBanner] = useState(initialBanner || null)
  const [bannerUrl, setBannerUrl] = useState(initialUrl || null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  // /settings#banner (the "Change banner" link on the own profile page) opens the picker.
  useEffect(() => {
    if (window.location.hash === '#banner') setOpen(true)
  }, [])

  useEffect(() => setBanner(initialBanner || null), [initialBanner])
  useEffect(() => setBannerUrl(initialUrl || null), [initialUrl])

  const ownImage = !!bannerUrl && isOwnBannerUrl(bannerUrl, userId)
  const auto = resolveBanner(userId, null)
  const labelOf = (r) => `${BANNER_STYLES.find((st) => st.key === r.style)?.label} ${r.variant + 1}`
  const currentLabel = ownImage
    ? 'Your own image'
    : banner
      ? labelOf(resolveBanner(userId, banner))
      : `Automatic (${labelOf(auto)})`

  const run = async (fn) => {
    setBusy(true)
    setError('')
    const res = await fn()
    setBusy(false)
    if (res?.error) setError(res.error.message || 'Could not save the banner')
    return res
  }

  const choose = (id) =>
    run(async () => {
      if (ownImage) {
        const removed = await removeBannerImage(supabase, { userId })
        if (removed.error) return removed
        setBannerUrl(null)
      }
      const res = await saveBannerChoice(supabase, { userId, banner: id })
      if (!res.error) setBanner(id)
      return res
    })

  const upload = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    run(async () => {
      const res = await uploadBannerImage(supabase, { userId, file })
      if (!res.error) setBannerUrl(res.url)
      return res
    })
  }

  const removeImage = () =>
    run(async () => {
      const res = await removeBannerImage(supabase, { userId })
      if (!res.error) setBannerUrl(null)
      return res
    })

  const tile = (selected) =>
    `relative h-12 overflow-hidden rounded-lg border-2 transition disabled:opacity-50 ${
      selected ? 'border-orange-500' : 'border-transparent hover:border-slate-400'
    }`

  return (
    <div id="banner" className="space-y-3 scroll-mt-24">
      <div className="flex items-center gap-3">
        <div className="relative h-12 w-32 sm:w-40 shrink-0 overflow-hidden rounded-lg bg-slate-950">
          <RiderBanner riderId={userId} banner={banner} bannerUrl={ownImage ? bannerUrl : null} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Card banner</p>
          <p className="text-[11px] text-slate-500 truncate">{currentLabel}</p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="banner-picker"
          onClick={() => setOpen(!open)}
          className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-orange-500"
        >
          {open ? 'Done' : 'Change banner'}
        </button>
      </div>
      {error && <p className="text-[11px] text-rose-500">{error}</p>}
      {open && (
      <div id="banner-picker" className="space-y-3 rounded-xl border border-slate-200 dark:border-surface-darkBorder p-3">
      <p className="text-[11px] text-slate-500">Shown on your rider card and profile page. Pick one, upload your own, or leave it on automatic. Changes save right away.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 ${busy ? 'opacity-50' : 'cursor-pointer hover:text-orange-500'}`}>
          {busy ? 'Working…' : ownImage ? 'Replace own image' : 'Upload own image'}
          <input type="file" accept={ALLOWED_BANNER_TYPES.join(',')} onChange={upload} disabled={busy || !userId} className="sr-only" />
        </label>
        {ownImage && (
          <button type="button" onClick={removeImage} disabled={busy} className="px-3 py-1.5 rounded-lg text-xs font-bold text-rose-500 hover:bg-rose-500/10 disabled:opacity-50">
            Remove own image
          </button>
        )}
        <button
          type="button"
          aria-pressed={!ownImage && !banner}
          onClick={() => choose(null)}
          disabled={busy}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition disabled:opacity-50 ${
            !ownImage && !banner ? 'border-orange-500 text-orange-500' : 'border-slate-300 dark:border-slate-700 text-slate-500'
          }`}
        >
          Automatic
        </button>
      </div>
      <p className="text-[10px] text-slate-400">Own image: JPG, PNG or WebP, max 5 MB. A wide picture (about 3:1) works best.</p>
      <div className="space-y-2">
        {BANNER_STYLES.map((style) => (
          <div key={style.key}>
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500 mb-1">{style.label}</p>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {Array.from({ length: style.variants }, (_, i) => {
                const id = `${style.key}-${i}`
                const selected = !ownImage && banner === id
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${style.label} ${i + 1}`}
                    title={`${style.label} ${i + 1}`}
                    onClick={() => choose(id)}
                    disabled={busy}
                    className={tile(selected)}
                  >
                    <RiderBanner riderId={userId} banner={id} />
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      </div>
      )}
    </div>
  )
}
