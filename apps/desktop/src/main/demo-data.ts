import { randomUUID } from 'node:crypto'
import type { DemoWorkspace } from '../contracts/workflow.js'

type Request = (input: unknown) => Promise<unknown>
type Scope = { programId: string; locationId: string }
type Organization = { id: string; initialScope: Scope }
const demoShiftNames = ['Donation Intake', 'Fresh Produce Sort', 'Pantry Packing', 'Neighborhood Delivery',
  'Community Pantry Distribution', 'Inventory Count', 'Volunteer Orientation']
const volunteers = [
  'Amara Brooks', 'Mateo Rivera', 'Priya Shah', 'Jordan Ellis', 'Sofia Nguyen', 'Noah Williams',
  'Aaliyah Carter', 'Ethan Kim', 'Isabella Flores', 'Caleb Johnson', 'Maya Patel', 'Lucas Brown',
  'Zoe Thompson', 'Oliver Garcia', 'Nia Robinson', 'Henry Wilson', 'Layla Martinez', 'Daniel Lee',
  'Grace Anderson', 'Elijah Davis', 'Ava Hernandez', 'Samuel Moore', 'Chloe Jackson', 'Isaac Taylor',
  'Leila Adams', 'Benjamin Clark', 'Aria Lewis', 'Julian Walker', 'Nora Hall', 'Gabriel Young',
  'Mila King', 'Owen Wright', 'Elena Scott', 'Sebastian Green', 'Hannah Baker', 'David Nelson',
  'Camila Hill', 'Nathan Perez', 'Naomi Mitchell', 'Aaron Roberts', 'Lily Turner', 'Adrian Phillips',
  'Ivy Campbell', 'Christopher Parker', 'Ruby Evans', 'Miles Edwards', 'Alice Collins', 'Leo Stewart',
  'Miriam Morris', 'Evan Reed',
]

/** Replay ordinary workflow commands against the demo's private in-memory SQLite.
 * A failed seed is discarded before any workspace becomes available to the renderer. */
export async function seedDemoWorkspace(request: Request, details: Record<string, unknown>): Promise<DemoWorkspace> {
  const write = <T,>(operation: string, fields: Record<string, unknown>) =>
    request({ ...fields, operation, idempotencyKey: randomUUID() }) as Promise<T>
  const organization = await write<Organization>('createOrganization', details)
  const scope = { organizationId: organization.id, ...organization.initialScope }
  const { events } = await request({ operation: 'eventDrafts', ...scope }) as { events: { id: string; title: string }[] }
  const event = events[0]
  const people: { id: string }[] = []
  for (const displayName of volunteers) {
    people.push(await write<{ id: string }>('createVolunteer', { ...scope, displayName }))
  }

  const hour = 3_600_000
  const day = 24 * hour
  const now = Date.now()
  const today = new Date(now)
  const localDay = (offset: number, hours: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, hours).getTime()
  const nextStart = Math.max(localDay(0, 9), Math.ceil(now / hour) * hour)
  const shifts = [
    { title: event.title, startsAt: nextStart, capacity: 8, onboardingEventId: event.id, team: people.slice(0, 3) },
    { title: 'Fresh Produce Sort', startsAt: localDay(1, 12), capacity: 6, team: people.slice(3, 5) },
    { title: 'Neighborhood Delivery', startsAt: localDay(2, 13), capacity: 4, team: people.slice(4, 6) },
    { title: 'Pantry Packing', startsAt: localDay(-2, 10), capacity: 6, team: people.slice(0, 3) },
  ]
  // Give every person approved history, plus separate examples in the review queues.
  // These are real assignments and decisions in the demo's isolated database.
  const roles = ['Food sorting', 'Pantry packing', 'Delivery support', 'Guest welcome', 'Inventory support']
  const history = Array.from({ length: 10 }, (_, index) => ({
    title: demoShiftNames[index % demoShiftNames.length], startsAt: localDay(-7 - index * 3, 9 + index % 4),
    capacity: 6, team: people.slice(index * 5, index * 5 + 5), role: roles[index % roles.length], outcome: 'approve' as const,
  }))
  const reviewExamples = (['pending', 'clarify', 'reject', 'adjust'] as const).map((outcome, index) => ({
    title: demoShiftNames[(index + 2) % demoShiftNames.length], startsAt: localDay(-3 - index, 10 + index),
    capacity: 6, team: people.slice(6 + index * 5, 11 + index * 5), role: roles[(index + 1) % roles.length], outcome,
  }))
  const gridMonth = today.getMonth()
  const inMonth = (value: number) => new Date(value).getMonth() === gridMonth
  const dayNumber = (value: number) => new Date(value).getDate()
  const scheduledDays = new Set(shifts.map(s => s.startsAt).filter(inMonth).map(dayNumber))
  const daysInMonth = new Date(today.getFullYear(), gridMonth + 1, 0).getDate()
  // Fill alternating days first so the demo illustrates the whole month, even
  // when opened near its end. Teams taper as the month progresses.
  const dayOrder = Array.from({ length: daysInMonth }, (_, index) => index + 1)
    .sort((a, b) => (b % 2) - (a % 2) || a - b)
  for (const number of dayOrder) {
    if (scheduledDays.size >= Math.ceil(daysInMonth / 2) + 1) break
    if (scheduledDays.has(number)) continue
    const start = new Date(today.getFullYear(), gridMonth, number, 9 + number % 5).getTime()
    const teamSize = Math.max(1, 5 - Math.floor((number - 1) / 7))
    const team = Array.from({ length: teamSize }, (_, index) => people[(number * 3 + index) % people.length])
    shifts.push({ title: demoShiftNames[number % demoShiftNames.length], startsAt: start, capacity: 6 + number % 5, team })
    scheduledDays.add(number)
  }
  for (const [shiftIndex, { team, role, outcome, ...shift }] of [...shifts.map(item => ({ ...item, role: 'Pantry volunteer', outcome: undefined })), ...history, ...reviewExamples].entries()) {
    const endsAt = shift.startsAt + 3 * hour
    const { id: occurrenceId } = await write<{ id: string }>('createOccurrence', { ...scope, ...shift, endsAt })
    const occurrence = { ...scope, occurrenceId }
    const { id: roleId } = await write<{ id: string }>('createRole', { ...occurrence, name: role, capacity: shift.capacity })
    await write('publishOccurrence', occurrence)
    for (const [index, person] of team.entries()) {
      const identity = { ...occurrence, roleId, personId: person.id }
      await write('openReadiness', identity)
      await write('decideReadiness', { ...identity, state: 'ready', evidenceNote: 'Volunteer orientation completed.' })
      const { id: assignmentId } = await write<{ id: string }>('assign', identity)
      if (endsAt < now && (shiftIndex < 4 || outcome)) {
        const assignment = { ...scope, assignmentId }
        await write('checkIn', assignment)
        await write('checkOut', assignment)
        const { id: submissionId } = await write<{ id: string }>('submitHours', { ...assignment, startAt: shift.startsAt, endAt: endsAt, breakMinutes: 15 })
        const decision = outcome ?? (index === 0 ? 'approve' : 'pending')
        if (decision !== 'pending') await write('reviewHours', {
          ...scope, submissionId, decision, approvedMinutes: decision === 'approve' ? 165 : decision === 'adjust' ? 150 : null,
          reason: decision === 'clarify' ? 'Please confirm the break taken during this shift.'
            : decision === 'reject' ? 'This submission duplicates another record.'
              : decision === 'adjust' ? 'Adjusted for an additional break.' : null,
        })
      }
    }
    if ('onboardingEventId' in shift && shift.onboardingEventId) {
      await write('joinWaitlist', { ...occurrence, roleId, personId: people[5].id })
    }
  }
  const isoDate = (offset: number) => new Date(now + offset * day).toISOString().slice(0, 10)
  for (const [supporter, fund, amountCents, offset, status] of [
    ['Avery Morgan', 'Community Pantry', 7500, -1, 'received'],
    ['Riverbend Book Club', 'Neighborhood Delivery', 15000, -2, 'pledged'],
    ['Jordan Park', 'Community Pantry', 5000, -3, 'received'],
    ['Anonymous', 'Neighborhood Delivery', 10000, -5, 'received'],
  ] as const) {
    await write('createGiving', { organizationId: scope.organizationId, supporter, fund, amountCents, date:isoDate(offset), status, intervalCount:null, intervalUnit:null })
  }
  return scope
}
