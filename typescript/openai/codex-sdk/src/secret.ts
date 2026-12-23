/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Daytona } from '@daytona/sdk'
import { ForbiddenError, NotFoundError, SecretAlreadyExistsError } from '@daytona/sdk/v2'

// The Daytona Secret that holds the OpenAI key, and the only host its value may be sent to
export const SECRET_NAME = 'openai-api-key'
export const ALLOWED_DOMAINS = ['api.openai.com']

/**
 * Makes sure the project has the OpenAI Secret before a sandbox attaches it.
 *
 * With `value`, a missing Secret is created from it (needs `write:secrets`); an existing one is
 * never overwritten. An existing Secret is attached only if its allowed domains are exactly
 * ALLOWED_DOMAINS, so the real key can never be sent to a host the sandbox controls.
 */
export async function ensureSecret(daytona: Daytona, value: string | undefined): Promise<void> {
  if (value) {
    try {
      await daytona.v2.secrets.set(SECRET_NAME, value, {
        allowedDomains: ALLOWED_DOMAINS,
        description: 'OpenAI API key for the Codex guide',
        ifNotExists: true,
      })
      console.log(`Created Daytona Secret '${SECRET_NAME}' for ${ALLOWED_DOMAINS.join(', ')}`)
      return
    } catch (error) {
      // Already there, or this API key may not write Secrets: check the existing one instead
      if (!(error instanceof SecretAlreadyExistsError || error instanceof ForbiddenError)) throw error
    }
  }

  let allowedDomains: readonly string[]
  try {
    allowedDomains = (await daytona.v2.secrets.get(SECRET_NAME)).allowedDomains
  } catch (error) {
    if (!(error instanceof NotFoundError || error instanceof ForbiddenError)) throw error
    throw new Error(
      `Daytona Secret '${SECRET_NAME}' is missing or cannot be read. Set OPENAI_API_KEY in .env with a ` +
        `DAYTONA_API_KEY that has write:secrets and read:secrets, or create the Secret in the Daytona ` +
        `Dashboard with allowed domains exactly ${ALLOWED_DOMAINS.join(', ')}.`,
    )
  }

  const expected = [...ALLOWED_DOMAINS].sort()
  const actual = [...allowedDomains].sort()
  if (actual.length !== expected.length || actual.some((domain, i) => domain !== expected[i])) {
    throw new Error(
      `Refusing to attach Daytona Secret '${SECRET_NAME}': its allowed domains are [${actual.join(', ')}], ` +
        `but this guide sends the key only to [${expected.join(', ')}].`,
    )
  }
  console.log(
    `Using existing Daytona Secret '${SECRET_NAME}'. If OpenAI rejects the key, update the Secret's value ` +
      `in the Daytona Dashboard, or delete the Secret and run again with OPENAI_API_KEY in .env.`,
  )
}
