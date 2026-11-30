/** Canonical icon assets for the workspace rail and its read-only depiction. */
export const workspaceIcons = {
  today: new URL('../assets/workspace/today.svg', import.meta.url).href,
  volunteers: new URL('../assets/workspace/roster.svg', import.meta.url).href,
  schedule: new URL('../assets/workspace/schedule.svg', import.meta.url).href,
  hours: new URL('../assets/workspace/hours.svg', import.meta.url).href,
  giving: new URL('../assets/workspace/giving.svg', import.meta.url).href,
  administration: new URL('../assets/workspace/administration.svg', import.meta.url).href,
} as const;
