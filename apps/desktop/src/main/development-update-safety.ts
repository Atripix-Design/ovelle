/** Evaluated in the bundled renderer immediately before a development restart.
 * A pristine first setup screen is safe; entered values or focused editors are not. */
export const developmentRestartSafetyScript = `(() => {
  const app = document.querySelector('.workflow-app');
  if (app?.getAttribute('data-dev-update-safe') !== 'true' || document.querySelector('[role="dialog"], dialog[open], [contenteditable]:not([contenteditable="false"])')) return false;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
  const setup = app.querySelector('.organization-setup');
  if (!setup) return !document.querySelector('form, input, textarea');
  if (setup.getAttribute('data-dev-update-pristine') !== 'true') return false;
  if (document.querySelectorAll('form').length !== 1 || !setup.querySelector('form') || document.querySelector('select')) return false;
  if ([...document.querySelectorAll('input, textarea')].some(input => !setup.contains(input))) return false;
  return [...setup.querySelectorAll('input, textarea')].every(input => input.value === '' && !input.checked);
})()`
