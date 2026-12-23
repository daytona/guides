/*
 * Copyright Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Daytona } from '@daytona/sdk'
import { ForbiddenError, NotFoundError, SecretAlreadyExistsError } from '@daytona/sdk/v2'

// The Daytona Secret that holds the GitHub token, and the only hosts its value may be sent to:
// api.github.com for gh API calls, github.com for git over HTTPS
export const SECRET_NAME = 'github-token'
export const ALLOWED_DOMAINS = ['api.github.com', 'github.com']

/**
 * Makes sure the project has the GitHub Secret before a sandbox attaches it.
 *
 * An existing Secret is used as it is, never overwritten, and only if its allowed domains are
 * exactly ALLOWED_DOMAINS, so the real token can never be sent to a host the sandbox controls.
 * Only a missing Secret is created, from `value` (needs `write:secrets`); the token is sent to
 * Daytona only then.
 */
export async function ensureSecret(daytona: Daytona, value: string | undefined): Promise<void> {
  let allowedDomains = await readAllowedDomains(daytona)
  if (allowedDomains === undefined) {
    if (!value) {
      throw new Error(
        `Daytona Secret '${SECRET_NAME}' does not exist. Set GITHUB_TOKEN in .env so the agent can create it, ` +
          `or create it in the Daytona Dashboard with allowed domains exactly ${ALLOWED_DOMAINS.join(', ')}.`,
      )
    }
    try {
      await daytona.v2.secrets.set(SECRET_NAME, value, {
        allowedDomains: ALLOWED_DOMAINS,
        description: 'GitHub token for the Flue bug-fix guide',
        ifNotExists: true,
      })
      console.log(`[bug-fix] Created Daytona Secret '${SECRET_NAME}' for ${ALLOWED_DOMAINS.join(', ')}`)
      return
    } catch (error) {
      if (error instanceof ForbiddenError) {
        throw new Error(
          `Cannot create Daytona Secret '${SECRET_NAME}': DAYTONA_API_KEY lacks write:secrets. Create the Secret ` +
            `in the Daytona Dashboard with allowed domains exactly ${ALLOWED_DOMAINS.join(', ')}.`,
        )
      }
      // Created concurrently by another run: check that one instead
      if (!(error instanceof SecretAlreadyExistsError)) throw error
      allowedDomains = (await readAllowedDomains(daytona)) ?? []
    }
  }

  const expected = [...ALLOWED_DOMAINS].sort()
  const actual = [...allowedDomains].sort()
  if (actual.length !== expected.length || actual.some((domain, i) => domain !== expected[i])) {
    throw new Error(
      `Refusing to attach Daytona Secret '${SECRET_NAME}': its allowed domains are [${actual.join(', ')}], ` +
        `but this guide sends the token only to [${expected.join(', ')}].`,
    )
  }
  console.log(
    `[bug-fix] Using existing Daytona Secret '${SECRET_NAME}'. If GitHub rejects the token, update the Secret's ` +
      `value in the Daytona Dashboard.`,
  )
}

// The Secret's allowed domains, or undefined when it does not exist
async function readAllowedDomains(daytona: Daytona): Promise<readonly string[] | undefined> {
  try {
    return (await daytona.v2.secrets.get(SECRET_NAME)).allowedDomains
  } catch (error) {
    if (error instanceof NotFoundError) return undefined
    if (error instanceof ForbiddenError) {
      throw new Error(
        `Cannot read Daytona Secret '${SECRET_NAME}': DAYTONA_API_KEY lacks read:secrets, which attaching the ` +
          `Secret also needs. Key permissions cannot change after creation, so create a new key in the Daytona Dashboard.`,
      )
    }
    throw error
  }
}
