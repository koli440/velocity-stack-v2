'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '../lib/supabase'
import {
  RIDERS_PAGE_SIZE,
  RIDER_SEARCH_DEBOUNCE_MS,
  fetchRidersPage,
  fetchNewestRiders,
  normalizeRiderTerm,
  mergeRiderPages,
  riderName,
  formatLastActive,
  formatRideCount,
} from '../lib/riders'
import BotBadge from './BotBadge'
import Avatar from './Avatar'
import RiderFollowButton from './RiderFollowButton'
import NewRiderCard from './NewRiderCard'

// Shared hook: debounced search + "bots only" filter + offset pagination.
// With `listAll: false` nothing is loaded until there is a search term or the bots filter
// is on (the Find riders page shows the newest riders instead of a full list).
export function useRiderDiscovery({ listAll = true } = {}) {
  const [term, setTerm] = useState('')
  const [botsOnly, setBotsOnly] = useState(false)
  const [riders, setRiders] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const requestId = useRef(0)
  const loadingRef = useRef(false)
  const state = useRef({ riders: [], hasMore: false })

  const load = useCallback(async (reset, currentTerm, currentBotsOnly) => {
    if (loadingRef.current && !reset) return
    const id = ++requestId.current
    loadingRef.current = true
    setLoading(true)
    const offset = reset ? 0 : state.current.riders.length
    const res = await fetchRidersPage(supabase, { term: currentTerm, botsOnly: currentBotsOnly, offset })
    if (id !== requestId.current) return // a newer request superseded this one
    loadingRef.current = false
    setLoading(false)
    if (res.error) {
      setError('Could not load riders')
      return
    }
    setError(null)
    const next = reset ? res.riders : mergeRiderPages(state.current.riders, res.riders)
    state.current = { riders: next, hasMore: res.hasMore }
    setRiders(next)
    setHasMore(res.hasMore)
  }, [])

  const active = listAll || botsOnly || normalizeRiderTerm(term) !== ''

  useEffect(() => {
    if (!active) {
      requestId.current += 1 // drop any in-flight search
      loadingRef.current = false
      state.current = { riders: [], hasMore: false }
      setRiders([])
      setHasMore(false)
      setLoading(false)
      setError(null)
      return undefined
    }
    const handle = setTimeout(() => load(true, term, botsOnly), term ? RIDER_SEARCH_DEBOUNCE_MS : 0)
    return () => clearTimeout(handle)
  }, [term, botsOnly, load, active])

  const loadMore = useCallback(() => {
    if (state.current.hasMore) load(false, term, botsOnly)
  }, [load, term, botsOnly])

  const setStatus = useCallback((riderId, status) => {
    const next = state.current.riders.map((r) => (r.id === riderId ? { ...r, follow_status: status } : r))
    state.current = { ...state.current, riders: next }
    setRiders(next)
  }, [])

  return { term, setTerm, botsOnly, setBotsOnly, riders, hasMore, loading, error, loadMore, setStatus, active }
}

// The newest riders on the platform (hero cards on the Find riders page).
function useNewestRiders() {
  const [riders, setRiders] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchNewestRiders(supabase).then((res) => {
      if (cancelled) return
      setLoading(false)
      if (res.error) setError('Could not load new riders')
      else setRiders(res.riders)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const setStatus = useCallback((riderId, status) => {
    setRiders((list) => list.map((r) => (r.id === riderId ? { ...r, follow_status: status } : r)))
  }, [])

  return { riders, loading, error, setStatus }
}

function NewestRiders({ userId, onStatusChange }) {
  const { riders, loading, error, setStatus } = useNewestRiders()
  const handle = (id, status) => {
    setStatus(id, status)
    onStatusChange?.(id, status)
  }
  return (
    <section aria-labelledby="newest-riders-heading" className="space-y-3 pt-2">
      <div>
        <h2 id="newest-riders-heading" className="text-xs font-black uppercase tracking-widest text-slate-900 dark:text-white">
          New on Velocity Stack
        </h2>
        <p className="text-xs text-slate-500">The riders who joined most recently. Say hello with a follow.</p>
      </div>
      {error && <p className="text-xs text-rose-500">{error}</p>}
      {loading && <p className="text-xs text-slate-400">Loading…</p>}
      {!loading && !error && riders.length === 0 && <p className="text-sm text-slate-500">No new riders yet.</p>}
      {riders.length > 0 && (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {riders.map((r) => (
            <NewRiderCard key={r.id} rider={r} userId={userId} onStatusChange={handle} />
          ))}
        </ul>
      )}
      <p className="text-center text-xs text-slate-500">Looking for someone specific? Search above.</p>
    </section>
  )
}

export function RiderCard({ rider, userId, onStatusChange }) {
  return (
    <li className="glass-card flex items-center gap-3 p-3 rounded-2xl border bg-white dark:bg-surface-darkCard border-slate-200 dark:border-surface-darkBorder">
      <Avatar url={rider.avatar_url} name={riderName(rider)} size="w-10 h-10" textSize="text-sm" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2">
          <Link
            href={`/riders/${rider.id}`}
            className="text-sm font-black text-slate-900 dark:text-white hover:text-orange-500 truncate"
          >
            {riderName(rider)}
          </Link>
          {rider.is_bot && <BotBadge />}
        </div>
        <p className="text-[11px] text-slate-500 truncate">
          {rider.home_track_name ? `${rider.home_track_name} · ` : ''}
          {formatLastActive(rider.last_activity_date)} · {formatRideCount(rider.ride_count)}
        </p>
      </div>
      <RiderFollowButton
        userId={userId}
        rider={rider}
        status={rider.follow_status}
        onStatusChange={(s) => onStatusChange(rider.id, s)}
      />
    </li>
  )
}

// "Find riders" tab of the /riders page: the newest riders as hero cards, replaced by a
// searchable, infinitely scrolling rider list while searching or filtering bots.
export default function RidersExplorer({ userId, onFollowChanged }) {
  const { term, setTerm, botsOnly, setBotsOnly, riders, hasMore, loading, error, loadMore, setStatus, active } =
    useRiderDiscovery({ listAll: false })
  const sentinel = useRef(null)

  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) loadMore()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, loadMore, riders.length])

  const handleStatus = (id, status) => {
    setStatus(id, status)
    onFollowChanged?.()
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search by nickname, name or exact e-mail…"
          aria-label="Search riders"
          className="flex-1 min-w-[12rem] px-3 py-2 rounded-xl text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
        />
        <button
          type="button"
          aria-pressed={botsOnly}
          onClick={() => setBotsOnly(!botsOnly)}
          className={`px-3 py-2 rounded-xl text-xs font-bold border transition ${
            botsOnly ? 'bg-orange-500 text-white border-orange-500' : 'border-slate-200 dark:border-slate-800 text-slate-500'
          }`}
        >
          Bots
        </button>
      </div>
      {!active ? (
        <NewestRiders userId={userId} onStatusChange={() => onFollowChanged?.()} />
      ) : (
      <>
      {error && <p className="text-xs text-rose-500">{error}</p>}
      <ul className="space-y-2">
        {riders.map((r) => (
          <RiderCard key={r.id} rider={r} userId={userId} onStatusChange={handleStatus} />
        ))}
      </ul>
      {!loading && !error && riders.length === 0 && (
        <p className="text-sm text-slate-500">No riders found.</p>
      )}
      {loading && <p className="text-xs text-slate-400">Loading…</p>}
      {hasMore && !loading && (
        <>
          <div ref={sentinel} aria-hidden="true" className="h-1" />
          <button
            type="button"
            onClick={loadMore}
            className="w-full py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-orange-500"
          >
            Load more
          </button>
        </>
      )}
      </>
      )}
    </div>
  )
}
