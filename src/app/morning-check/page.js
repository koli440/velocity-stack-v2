'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '../../lib/supabase'
import MorningCheckView from '../../components/MorningCheckView'

// Own morning check (docs/morning-check.md): /morning-check, or /morning-check?date=YYYY-MM-DD for a past day.
// A plain page so it works as a home-screen shortcut of the installed app.
export default function MorningCheckPage() {
  const router = useRouter()
  const [userId, setUserId] = useState(null)
  const [day, setDay] = useState(undefined)

  useEffect(() => {
    setDay(new URLSearchParams(window.location.search).get('date'))
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) setUserId(session.user.id)
      else router.push('/login')
    })
  }, [router])

  if (!userId || day === undefined) return <p className="text-xs text-slate-400">Loading…</p>
  return <MorningCheckView riderId={userId} initialDay={day} />
}
