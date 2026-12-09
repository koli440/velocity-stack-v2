'use client'

import { useCallback, useEffect, useRef } from 'react'

// Textarea that grows with its content up to a cap, then scrolls (touch browsers have no resize handle).
// The cap is maxPx, or maxVh percent of the viewport height when given (re-measured on resize, e.g. when a
// mobile keyboard opens).
export default function AutoTextarea({ value, className = '', maxPx = 360, maxVh = null, onInput, style, ...rest }) {
  const ref = useRef(null)
  const cap = useCallback(() => (
    maxVh && typeof window !== 'undefined' ? Math.max(120, Math.round((window.innerHeight * maxVh) / 100)) : maxPx
  ), [maxPx, maxVh])
  const fit = useCallback(() => {
    const el = ref.current
    if (!el) return
    const max = cap()
    el.style.maxHeight = `${max}px`
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`
  }, [cap])
  useEffect(fit, [fit, value])
  useEffect(() => {
    if (!maxVh) return undefined
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [fit, maxVh])
  return (
    <textarea
      ref={ref}
      value={value}
      onInput={(e) => { fit(); onInput?.(e) }}
      className={`${className} resize-y overflow-y-auto break-words whitespace-pre-wrap`}
      style={{ maxHeight: maxVh ? `${maxVh}vh` : maxPx, ...style }}
      {...rest}
    />
  )
}
