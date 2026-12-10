import Link from 'next/link'
import { riderName, formatJoined, formatLastRideShort } from '../lib/riders'
import BotBadge from './BotBadge'
import Avatar from './Avatar'
import RiderFollowButton from './RiderFollowButton'

// Velodrome-oval banner art (decorative).
function TrackBanner() {
  return (
    <svg aria-hidden="true" viewBox="0 0 320 96" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
      <rect x="24" y="14" width="272" height="68" rx="34" fill="none" stroke="#00F5A0" strokeOpacity="0.22" strokeWidth="1.5" />
      <rect x="40" y="24" width="240" height="48" rx="24" fill="none" stroke="#38BDF8" strokeOpacity="0.18" strokeWidth="1.5" />
      <rect x="56" y="34" width="208" height="28" rx="14" fill="none" stroke="#f97316" strokeOpacity="0.22" strokeWidth="1.5" />
      <line x1="160" y1="8" x2="160" y2="30" stroke="#fff" strokeOpacity="0.35" strokeWidth="2" />
    </svg>
  )
}

function Stat({ value, label }) {
  return (
    <div className="bg-slate-50 dark:bg-slate-900 px-2.5 py-2 min-w-0">
      <div className="text-base font-black text-slate-900 dark:text-white truncate">{value}</div>
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">{label}</div>
    </div>
  )
}

// Hero card for one of the newest riders on the Find riders page.
export default function NewRiderCard({ rider, userId, onStatusChange, now }) {
  const name = riderName(rider)
  const href = `/riders/${rider.id}`
  return (
    <li className="glass-card flex flex-col overflow-hidden rounded-2xl border bg-white dark:bg-surface-darkCard border-slate-200 dark:border-surface-darkBorder shadow-sm">
      <div className="relative h-24 bg-slate-950 overflow-hidden">
        <TrackBanner />
        <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-brand-neon/40 bg-brand-neon/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-brand-neon">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-brand-neon" />
          {formatJoined(rider.joined_at, now)}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-3.5 px-4 pb-4">
        <Link href={href} className="relative z-10 -mt-8 self-start rounded-full" tabIndex={-1} aria-hidden="true">
          <Avatar
            url={rider.avatar_url}
            name={name}
            size="w-[72px] h-[72px]"
            textSize="text-2xl"
            className="ring-4 ring-white dark:ring-surface-darkCard"
          />
        </Link>
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 min-w-0">
            <Link href={href} className="text-base font-black text-slate-900 dark:text-white hover:text-orange-500 truncate">
              {name}
            </Link>
            {rider.is_bot && <BotBadge />}
          </div>
          <p className="text-xs text-slate-500 truncate">{rider.home_track_name || 'No home track yet'}</p>
        </div>
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-slate-200 dark:border-surface-darkBorder bg-slate-200 dark:bg-surface-darkBorder">
          <Stat value={rider.ride_count ?? 0} label="Rides" />
          <Stat value={rider.follower_count ?? 0} label="Followers" />
          <Stat value={formatLastRideShort(rider.last_activity_date, now)} label="Last ride" />
        </div>
        <div className="mt-auto flex items-center justify-between gap-2">
          <Link
            href={href}
            className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-orange-500"
          >
            Profile
          </Link>
          <RiderFollowButton
            userId={userId}
            rider={rider}
            status={rider.follow_status}
            onStatusChange={(s) => onStatusChange(rider.id, s)}
          />
        </div>
      </div>
    </li>
  )
}
