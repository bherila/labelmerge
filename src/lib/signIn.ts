export function signInHref(returnTo: string = window.location.pathname + window.location.search): string {
  return `/auth/login?return=${encodeURIComponent(returnTo)}`
}
