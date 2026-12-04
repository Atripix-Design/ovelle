const key = 'ovelle:volunteer-sign-in'
const lifetime = 30 * 60_000

export const volunteerSignInHref = '/account/sign-in?return=volunteer'

export function rememberVolunteerSignIn() {
  try { window.sessionStorage.setItem(key, String(Date.now())) }
  catch { /* The ordinary account landing remains available. */ }
}

export function takeVolunteerSignIn() {
  try {
    const started = Number(window.sessionStorage.getItem(key))
    window.sessionStorage.removeItem(key)
    return started > 0 && started <= Date.now() && Date.now() - started < lifetime
  } catch { return false }
}
