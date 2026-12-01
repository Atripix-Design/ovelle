/** Evaluated in the bundled renderer immediately before a development restart.
 * Allow a pristine setup, idle Today, or a passive view in the background.
 * Check for editors independently of the renderer's route classification. */
export const developmentRestartSafetyScript = `(() => {
  const app = document.querySelector('.workflow-app');
  const eligibility = app?.getAttribute('data-dev-update-safe');
  const idle = eligibility === 'true' || (eligibility === 'background' && !document.hasFocus());
  if (!idle || document.querySelector('[role="dialog"], dialog[open], [contenteditable]:not([contenteditable="false"])')) return false;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
  const setup = app.querySelector('.organization-setup');
  if (!setup) return !document.querySelector('form, input, textarea');
  if (setup.getAttribute('data-dev-update-pristine') !== 'true') return false;
  if (document.querySelectorAll('form').length !== 1 || !setup.querySelector('form') || document.querySelector('select')) return false;
  if ([...document.querySelectorAll('input, textarea')].some(input => !setup.contains(input))) return false;
  return [...setup.querySelectorAll('input, textarea')].every(input => input.value === '' && !input.checked);
})()`
