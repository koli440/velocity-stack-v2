'use client'

import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// The athlete's switch (profiles.coach_ai_access, default on): may their coach use an AI assistant such as Claude
// with their data through the Velocity Stack connector? Enforced in SQL (mcp_resolve_rider); see docs/mcp.md.
export default function CoachAiAccessPanel({ userId }) {
  const [allowed, setAllowed] = useState(null)
  const [status, setStatus] = useState(null)

  useEffect(() => {
    if (!userId) return
    supabase.from('profiles').select('coach_ai_access').eq('id', userId).maybeSingle()
      .then(({ data }) => setAllowed(data?.coach_ai_access !== false))
  }, [userId])

  const toggle = async () => {
    const previous = allowed
    const next = !allowed
    setAllowed(next)
    setStatus(null)
    const { error } = await supabase.from('profiles').update({ coach_ai_access: next }).eq('id', userId)
    if (error) {
      setAllowed(previous)
      return setStatus({ error: 'Could not save the setting.' })
    }
    setStatus({ ok: next ? 'Your coach may use an AI assistant with your data.' : 'Your coach\'s AI assistant can no longer read or change your data.' })
  }

  return (
    <div id="coach-ai" className="glass-dense p-5 md:p-6 rounded-2xl border bg-white dark:bg-surface-darkCard border-slate-200 dark:border-surface-darkBorder space-y-3 scroll-mt-20">
      <div>
        <h3 className="text-sm font-black uppercase tracking-tight text-slate-900 dark:text-white">Coach AI access</h3>
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Coaches can connect their own AI assistant (such as Claude) to Velocity Stack to review your training and plan your
          calendar. When this is on, your data is sent to their assistant&apos;s provider while they work with it, and changes
          they make this way are labelled as your coach&apos;s. When it is off, their assistant cannot read or change anything of
          yours; your coach keeps full access in the app.
        </p>
      </div>
      {allowed === null ? (
        <p className="text-xs text-slate-600 dark:text-slate-300">Loading…</p>
      ) : (
        <label className="flex items-center gap-3 min-h-[44px] cursor-pointer">
          <input type="checkbox" className="h-5 w-5 accent-orange-500" checked={allowed} onChange={toggle} data-testid="coach-ai-access" />
          <span className="text-sm font-semibold text-slate-900 dark:text-white">Let my coach use an AI assistant with my data</span>
        </label>
      )}
      {status?.ok && <p role="status" className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{status.ok}</p>}
      {status?.error && <p role="alert" className="text-xs font-semibold text-red-700 dark:text-red-300">{status.error}</p>}
    </div>
  )
}
