import { randomUUID } from 'node:crypto'

type Request = (input: unknown) => Promise<unknown>
type Scope = { programId: string; locationId: string }
type Organization = { id: string; initialScope: Scope }
const volunteers = ['Amara Brooks', 'Mateo Rivera', 'Priya Shah', 'Jordan Ellis', 'Sofia Nguyen', 'Noah Williams']

/** Replay ordinary workflow commands against the demo's private in-memory SQLite.
 * A failed seed is discarded before any workspace becomes available to the renderer. */
export async function seedDemoWorkspace(request: Request, details: Record<string, unknown>) {
  const write = <T,>(operation: string, fields: Record<string, unknown>) =>
    request({ ...fields, operation, idempotencyKey: randomUUID() }) as Promise<T>
  const organization = await write<Organization>('createOrganization', details)
  const scope = { organizationId: organization.id, ...organization.initialScope }
  const { events } = await request({ operation: 'eventDrafts', ...scope }) as { events: { id: string; title: string }[] }
  const event = events[0]
  const people = []
  for (const displayName of volunteers) {
    people.push(await write<{ id: string }>('createVolunteer', { ...scope, displayName }))
  }

  const hour = 3_600_000
  const day = 24 * hour
  const now = Date.now()
  const nextStart = Math.ceil(now / hour) * hour
  const shifts = [
    { title: event.title, startsAt: nextStart, capacity: 8, onboardingEventId: event.id, team: people.slice(0, 3) },
    { title: 'Fresh Produce Sort', startsAt: nextStart + day, capacity: 6, team: people.slice(3, 5) },
    { title: 'Neighborhood Delivery', startsAt: nextStart + 2 * day, capacity: 4, team: people.slice(4) },
    { title: 'Pantry Packing', startsAt: nextStart - 2 * day, capacity: 6, team: people.slice(0, 3) },
  ]
  for (const { team, ...shift } of shifts) {
    const endsAt = shift.startsAt + 3 * hour
    const { id: occurrenceId } = await write<{ id: string }>('createOccurrence', { ...scope, ...shift, endsAt })
    const occurrence = { ...scope, occurrenceId }
    const { id: roleId } = await write<{ id: string }>('createRole', { ...occurrence, name: 'Pantry volunteer', capacity: shift.capacity })
    await write('publishOccurrence', occurrence)
    for (const [index, person] of team.entries()) {
      const identity = { ...occurrence, roleId, personId: person.id }
      await write('openReadiness', identity)
      await write('decideReadiness', { ...identity, state: 'ready', evidenceNote: 'Volunteer orientation completed.' })
      const { id: assignmentId } = await write<{ id: string }>('assign', identity)
      if (endsAt < now) {
        const assignment = { ...scope, assignmentId }
        await write('checkIn', assignment)
        await write('checkOut', assignment)
        const { id: submissionId } = await write<{ id: string }>('submitHours', { ...assignment, startAt: shift.startsAt, endAt: endsAt, breakMinutes: 15 })
        if (index === 0) await write('reviewHours', { ...scope, submissionId, decision: 'approve', approvedMinutes: 165, reason: null })
      }
    }
    if (shift.onboardingEventId) {
      await write('joinWaitlist', { ...occurrence, roleId, personId: people[5].id })
    }
  }
  return scope
}
