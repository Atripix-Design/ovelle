/** Drive the visible Ovelle controls, not component state or a hidden field. */
export async function fillOvelleDateTime(page, label, value) {
  const [date, time] = value.split('T')
  const dateButton = page.getByRole('button', { name: new RegExp(`^${label} date(?: |$)`) })
  await dateButton.click()
  const picker = page.getByRole('dialog', { name: `${label} date: choose a date`, exact: true })
  const toMonth = text => Number(text.slice(0, 4)) * 12 + Number(text.slice(5, 7))
  const current = picker.locator('button[data-date][tabindex="0"]')
  const targetMonth = toMonth(date)
  for (let moves = 0; moves < 240; moves++) {
    const shown = toMonth(await current.getAttribute('data-date'))
    if (shown === targetMonth) break
    await picker.getByRole('button', { name: shown > targetMonth ? 'Previous month' : 'Next month' }).click()
  }
  await picker.locator(`button[data-date="${date}"]`).click()
  const clock = page.getByLabel(`${label} time`, { exact: true })
  const twelveHour = await clock.evaluate(node => node.closest('[data-hour-cycle]')?.getAttribute('data-hour-cycle') === 'h12')
  const hours = Number(time.slice(0, 2))
  await clock.fill(twelveHour ? `${hours % 12 || 12}:${time.slice(3)} ${hours < 12 ? 'AM' : 'PM'}` : time)
}
