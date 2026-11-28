'use client'

import { useEffect, useState } from 'react'
import MorningCheckView from '../../../../components/MorningCheckView'
import { useAthlete } from '../../../../components/AthleteContext'

// The athlete's morning checks, read-only (RLS: the active coach may read, never write).
export default function AthleteMorningCheckPage() {
  const { riderId } = useAthlete()
  const [day, setDay] = useState(undefined)
  useEffect(() => setDay(new URLSearchParams(window.location.search).get('date')), [])
  if (!riderId || day === undefined) return null
  return <MorningCheckView riderId={riderId} readOnly initialDay={day} />
}
