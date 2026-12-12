/** Preserve print options across sign-in. Fragments can contain private quick labels. */
export function signInReturnPath(location: { pathname: string, search: string }): string {
  return location.pathname + location.search
}
