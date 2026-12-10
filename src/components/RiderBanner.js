'use client'

import { useState } from 'react'
import { bannerShapes, isOwnBannerUrl, BANNER_W, BANNER_H } from '../lib/riderBanner'

function Shape({ s }) {
  if (s.type === 'polygon') return <polygon points={s.points} fill={s.fill} fillOpacity={s.opacity ?? 1} />
  if (s.stroke) {
    return (
      <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={s.rx} fill="none" stroke={s.stroke} strokeOpacity={s.opacity} strokeWidth={2} />
    )
  }
  return <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={s.rx} fill={s.fill} fillOpacity={s.opacity ?? 1} />
}

// Decorative rider banner (see lib/riderBanner): the rider's own image when they uploaded one,
// else their chosen or automatic built-in banner. Fills its positioned parent.
export default function RiderBanner({ riderId, banner, bannerUrl, className = 'absolute inset-0 h-full w-full' }) {
  const [failedUrl, setFailedUrl] = useState(null)
  if (bannerUrl && failedUrl !== bannerUrl && isOwnBannerUrl(bannerUrl, riderId)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={bannerUrl} alt="" aria-hidden="true" loading="lazy" onError={() => setFailedUrl(bannerUrl)} className={`${className} object-cover`} />
    )
  }
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${BANNER_W} ${BANNER_H}`} preserveAspectRatio="xMidYMid slice" className={className}>
      {bannerShapes(riderId, banner).map((s, i) => (
        <Shape key={i} s={s} />
      ))}
    </svg>
  )
}
