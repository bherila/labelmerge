/// <reference path="../worker/worker-configuration.d.ts" />
import { expect, test } from '@playwright/test'
import { logout } from '../worker/auth'
import type { Env } from '../worker/env'
import { withSecurityHeaders } from '../worker/http'

test('the sign-out form can reach the identity provider under form-action self', async ({ page }) => {
  const app = 'https://labels.example.test'
  const issuer = 'https://identity.example.test'
  const env = {
    APP_URL: app, OAUTH_ISSUER: issuer, OAUTH_CLIENT_ID: 'local', OAUTH_CLIENT_SECRET: 'fixture',
    SESSION_SECRET: 'synthetic-test-session-secret-long-enough',
  } as Env
  const visits: { url: string, method: string, referer?: string }[] = []
  await page.route('**/*', async route => {
    const request = route.request()
    const url = request.url()
    if (url === app + '/private') {
      return route.fulfill({
        contentType: 'text/html', headers: { 'Content-Security-Policy': "default-src 'self'; form-action 'self'" },
        body: '<form method="post" action="/auth/logout"><button>Sign out</button></form>',
      })
    }
    if (url === app + '/auth/logout') {
      const response = withSecurityHeaders(logout(new Request(url, { headers: request.headers(), method: request.method() }), env))
      const headers = Object.fromEntries(response.headers)
      delete headers['set-cookie'] // Worker tests check the separate cookie headers.
      return route.fulfill({ status: response.status, headers, body: await response.text() })
    }
    if (new URL(url).origin === issuer) {
      visits.push({ url, method: request.method(), referer: request.headers().referer })
      return route.fulfill({ contentType: 'text/html', body: 'Provider signed out' })
    }
    return route.abort()
  })
  await page.goto(app + '/private')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByText('Provider signed out')).toBeVisible({ timeout: 3000 })
  expect(visits).toEqual([{
    url: issuer + '/oauth/end-session?client_id=local&post_logout_redirect_uri=' + encodeURIComponent(app + '/'),
    method: 'GET', referer: undefined,
  }])
})
