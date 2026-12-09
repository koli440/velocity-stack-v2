// MCP prompts (prompts/list, prompts/get): ready-made coach workflows the client can offer as shortcuts
// (docs/mcp.md "Prompts"). Static text only; the tools still enforce every permission.

export const PROMPTS = Object.freeze({
  coach_weekly_review: {
    title: 'Weekly review of my athletes',
    description: 'Coaches: review every athlete you coach, flag who needs attention and suggest changes for next week.',
    arguments: [],
    text: () => [
      'Run a weekly review of the athletes I coach on Velocity Stack.',
      '1. Call get_roster and list the athletes with warnings first.',
      '2. For each athlete with a warning, call get_compliance for the last 14 days, list_morning_checks for the last 7 days and list_coach_notes (my private notes: goals, context), and look at the key sessions with get_activity.',
      '3. Summarise per athlete in two or three sentences: what went well, what worries you, and one concrete change for next week.',
      'Do not change any calendar or send any message until I confirm.',
    ].join('\n'),
  },
  coach_plan_block: {
    title: 'Plan the next training block for an athlete',
    description: 'Coaches: propose the next 1-4 weeks for one athlete from their fitness, recent training and races.',
    arguments: [
      { name: 'athlete', description: 'Athlete name or id (see get_athlete -> coached_athletes)', required: true },
      { name: 'weeks', description: 'Number of weeks to plan (1-4), default 2', required: false },
    ],
    text: ({ athlete, weeks }) => [
      `Plan the next ${clampWeeks(weeks)} week(s) of training for my athlete ${athlete || '(ask me which athlete)'} on Velocity Stack.`,
      '1. Find the athlete id with get_athlete (coached_athletes), then read get_athlete with athlete_id, get_fitness, get_compliance for the last 4 weeks, list_races, list_notes (availability, sickness, travel) and list_coach_notes (my private notes on goals and context).',
      '2. Propose the block as a table: day, workout title, interval structure in the Velocity Stack interval DSL and the estimated load, with the weekly load next to the current fitness.',
      '3. Only after I approve, create the workouts with create_planned_workout (athlete_id) and leave a short note with create_note if useful.',
    ].join('\n'),
  },
  coach_review_activity: {
    title: 'Review an athlete\'s latest key session',
    description: 'Coaches: compare an athlete\'s latest hard session with what was planned and draft feedback.',
    arguments: [{ name: 'athlete', description: 'Athlete name or id', required: true }],
    text: ({ athlete }) => [
      `Review the latest key session of my athlete ${athlete || '(ask me which athlete)'} on Velocity Stack.`,
      '1. Use list_activities (athlete_id, last 10 days) to find the latest hard session, then get_activity for it, including the linked planned workout. Check list_coach_notes for the athlete\'s goals and context.',
      '2. Run a fitting analysis template with list_templates / run_template if it helps to find the intervals.',
      '3. Compare planned and done (power, duration, heart rate) and draft feedback for the athlete with draft_athlete_message. Show me the draft; send it only after I confirm.',
    ].join('\n'),
  },
})

function clampWeeks(v) {
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? Math.min(4, Math.max(1, n)) : 2
}

export function listPrompts() {
  return Object.entries(PROMPTS).map(([name, p]) => ({ name, title: p.title, description: p.description, arguments: p.arguments }))
}

/** prompts/get result, or null for an unknown prompt. Missing required arguments are left to the text ("ask me"). */
export function getPrompt(name, args = {}) {
  const p = Object.prototype.hasOwnProperty.call(PROMPTS, name) ? PROMPTS[name] : null
  if (!p) return null
  const clean = {}
  for (const a of p.arguments) if (typeof args?.[a.name] === 'string') clean[a.name] = args[a.name].slice(0, 200)
  return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(clean) } }] }
}
