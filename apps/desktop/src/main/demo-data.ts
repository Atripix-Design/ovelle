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
  'Miriam Morris', 'Evan Reed', 'Talia Foster', 'Jonah Bennett', 'Riley Cooper', 'Amir Hassan',
  'Clara Mitchell', 'Nolan Hayes', 'Serena Bell', 'Theo Price', 'Maya Ross', 'Isaiah Ward',
  'Lena Murphy', 'Carter James', 'Farah Ali', 'Jasper Collins', 'Alina Cruz', 'Micah Stewart',
  'Vivian Parker', 'Omar Reid', 'Sadie Coleman', 'Elliot Brooks', 'Kiara Long', 'Felix Rivera',
  'Hazel Morgan',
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
  // Assign names to calendar dates, so reopening tomorrow advances to tomorrow's
  // event instead of moving the onboarding event along with the clock.
  const dateIndex = (date: Date) => Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(2026, 11, 1)) / day)
  const nameForDate = (date: Date) => demoShiftNames[((dateIndex(date) + 4) % demoShiftNames.length + demoShiftNames.length) % demoShiftNames.length]
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
  const onboardingDay = Array.from({ length: daysInMonth }, (_, index) => index + 1)
    .find(number => nameForDate(new Date(today.getFullYear(), today.getMonth(), number)) === 'Community Pantry Distribution')!
  const previousMonthDays = new Date(today.getFullYear(), today.getMonth(), 0).getDate()
  const nextMonthDays = new Date(today.getFullYear(), today.getMonth() + 2, 0).getDate()
  const todayIndex = dateIndex(today)
  const shifts = Array.from({ length: previousMonthDays + daysInMonth + nextMonthDays }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), index + 1 - previousMonthDays, 9)
    const number = date.getDate()
    date.setHours(9 + number % 5)
    const dayIndex = dateIndex(date)
    const isOnboarding = date.getMonth() === today.getMonth() && number === onboardingDay
    const teamSize = Math.max(1, 5 - Math.floor((number - 1) / 7))
    return {
      title: isOnboarding ? event.title : nameForDate(date),
      startsAt: dayIndex === todayIndex ? Math.max(date.getTime(), Math.min(Math.ceil((now + 1) / hour) * hour, localDay(1, 0) - 1_000)) : date.getTime(),
      capacity: 6 + number % 5,
      team: Array.from({ length: teamSize }, (_, member) => people[((dayIndex * 3 + member) % people.length + people.length) % people.length]),
      ...(isOnboarding ? { onboardingEventId: event.id } : {}),
      dayIndex,
    }
  }).filter(shift => new Date(shift.startsAt).getDate() % 2 === 1 || (shift.dayIndex >= todayIndex && shift.dayIndex <= todayIndex + 2) || 'onboardingEventId' in shift)
    .map(({ dayIndex: _dayIndex, ...shift }) => shift)
  // Give every person approved history, plus separate examples in the review queues.
  // These are real assignments and decisions in the demo's isolated database.
  const roles = ['Food sorting', 'Pantry packing', 'Delivery support', 'Guest welcome', 'Inventory support']
  const history = Array.from({ length: Math.ceil(people.length / 5) }, (_, index) => ({
    title: demoShiftNames[index % demoShiftNames.length], startsAt: localDay(-7 - index * 3, 9 + index % 4),
    capacity: 6, team: people.slice(index * 5, index * 5 + 5), role: roles[index % roles.length], outcome: 'approve' as const,
  }))
  const reviewExamples = (['pending', 'clarify', 'reject', 'adjust'] as const).map((outcome, index) => ({
    title: demoShiftNames[(index + 2) % demoShiftNames.length], startsAt: localDay(-3 - index, 10 + index),
    capacity: 6, team: people.slice(6 + index * 5, 11 + index * 5), role: roles[(index + 1) % roles.length], outcome,
  }))
  // History and review examples can share a calendar day with a displayed
  // schedule shift. Keep the displayed team size while avoiding overlapping
  // commitments, which the real assignment transaction correctly rejects.
  const reserved = [...history, ...reviewExamples]
  for (const shift of shifts) {
    const unavailable = new Set(reserved.filter(item => item.startsAt < shift.startsAt + 3 * hour && shift.startsAt < item.startsAt + 3 * hour)
      .flatMap(item => item.team.map(person => person.id)))
    const selected = new Set<string>()
    shift.team = shift.team.map(person => {
      const replacement = !unavailable.has(person.id) && !selected.has(person.id) ? person
        : people.find(candidate => !unavailable.has(candidate.id) && !selected.has(candidate.id))
      if (!replacement) throw new Error('Insufficient sample volunteers for a non-overlapping schedule')
      selected.add(replacement.id)
      return replacement
    })
  }
  for (const { team, role, outcome, ...shift } of [...shifts.map(item => ({ ...item, role: 'Pantry volunteer', outcome: undefined })), ...history, ...reviewExamples]) {
    const endsAt = shift.startsAt + 3 * hour
    const { id: occurrenceId } = await write<{ id: string }>('createOccurrence', { ...scope, ...shift, endsAt })
    const occurrence = { ...scope, occurrenceId }
    const { id: roleId } = await write<{ id: string }>('createRole', { ...occurrence, name: role, capacity: shift.capacity })
    await write('publishOccurrence', occurrence)
    for (const person of team) {
      const identity = { ...occurrence, roleId, personId: person.id }
      await write('openReadiness', identity)
      await write('decideReadiness', { ...identity, state: 'ready', evidenceNote: 'Volunteer orientation completed.' })
      const { id: assignmentId } = await write<{ id: string }>('assign', identity)
      if (endsAt < now && outcome) {
        const assignment = { ...scope, assignmentId }
        await write('checkIn', assignment)
        await write('checkOut', assignment)
        // Check-in and check-out record the live clock. Apply the historical
        // interval through the attendance correction workflow before review.
        const { id: correctionId } = await write<{ id: string }>('requestCorrection', {
          ...assignment, reason: 'Enter historical attendance for the sample shift.',
        })
        await write('resolveCorrection', {
          ...scope, correctionId, expectedDecisionId: null, checkedInAt: shift.startsAt, checkedOutAt: endsAt,
          approvedMinutes: null, reason: 'Recorded the actual interval for the sample shift.',
        })
        const { id: submissionId } = await write<{ id: string }>('submitHours', { ...assignment, startAt: shift.startsAt, endAt: endsAt, breakMinutes: 15 })
        if (outcome !== 'pending') await write('reviewHours', {
          ...scope, submissionId, decision: outcome, approvedMinutes: outcome === 'approve' ? 165 : outcome === 'adjust' ? 150 : null,
          reason: outcome === 'clarify' ? 'Please confirm the break taken during this shift.'
            : outcome === 'reject' ? 'This submission duplicates another record.'
              : outcome === 'adjust' ? 'Adjusted for an additional break.' : null,
        })
      }
    }
    if ('onboardingEventId' in shift && shift.onboardingEventId) {
      await write('joinWaitlist', { ...occurrence, roleId, personId: people.find(person => !team.includes(person))!.id })
    }
  }
  const isoDate = (offset: number) => new Date(now + offset * day).toISOString().slice(0, 10)
  const stripeTestGiftIds: string[] = []
  for (const [supporter, fund, amountCents, offset, status] of [
    ['Avery Morgan', 'Community Pantry', 7500, -1, 'received'],
    ['Riverbend Book Club', 'Neighborhood Delivery', 15000, -2, 'pledged'],
    ['Jordan Park', 'Community Pantry', 5000, -3, 'received'],
    ['Anonymous', 'Neighborhood Delivery', 10000, -5, 'received'],
  ] as const) {
    const gift = await write<{id:string}>('createGiving', { organizationId: scope.organizationId, supporter, fund, amountCents, date:isoDate(offset), status, intervalCount:null, intervalUnit:null })
    if (supporter === 'Avery Morgan' || supporter === 'Jordan Park') stripeTestGiftIds.push(gift.id)
  }
  return {...scope, stripeTestGiftIds}
}
