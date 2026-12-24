import { test, expect } from '@playwright/test'

const pages = [
  '/',
  '/dashboard',
  '/contracts',
  '/contracts/new',
  '/contracts/csp-test',
  '/settings',
]

test('production pages load without Content Security Policy violations', async ({
  page,
}) => {
  const cspConsoleErrors: string[] = []

  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /content security policy|refused to (load|execute|apply|connect)/i.test(
        message.text()
      )
    ) {
      cspConsoleErrors.push(message.text())
    }
  })

  for (const path of pages) {
    const response = await page.goto(path)
    expect(response, `${path} should return a document`).not.toBeNull()

    const policy = response!.headers()['content-security-policy']
    expect(policy, `${path} should include a CSP header`).toBeDefined()

    const directives = new Map<string, string>()
    for (const part of policy!.split(';')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const [name, ...values] = trimmed.split(/\s+/)
      directives.set(name.toLowerCase(), values.join(' '))
    }

    // default-src must be 'self' only
    expect(directives.get('default-src'), `${path} default-src`).toBe("'self'")

    // script-src must be 'self' plus a nonce, with no API/Horizon/RPC origins
    const scriptSrc = directives.get('script-src')
    expect(scriptSrc, `${path} should define script-src`).toBeDefined()
    const scriptTokens = scriptSrc!.split(/\s+/)
    expect(scriptTokens, `${path} script-src should include 'self'`).toContain(
      "'self'"
    )
    expect(
      scriptTokens.some((token) => /^'nonce-[^']+'$/.test(token)),
      `${path} script-src should include a nonce`
    ).toBe(true)
    expect(
      scriptTokens.filter((token) => token !== "'self'" && !/^'nonce-[^']+'$/.test(token)),
      `${path} script-src should not allow other sources`
    ).toEqual([])

    // connect-src keeps network origins but must not allow wss:
    const connectSrc = directives.get('connect-src')
    expect(connectSrc, `${path} should define connect-src`).toBeDefined()
    expect(connectSrc, `${path} connect-src should include 'self'`).toContain(
      "'self'"
    )
    expect(connectSrc, `${path} connect-src should not allow wss:`).not.toMatch(
      /(^|\s)wss:(\s|$)/
    )

    // explicit style-src, img-src and font-src directives
    expect(directives.get('style-src'), `${path} style-src`).toBe(
      "'self' 'unsafe-inline'"
    )
    expect(directives.get('img-src'), `${path} img-src`).toBe("'self' data:")
    expect(directives.get('font-src'), `${path} font-src`).toBe("'self'")

    // other hardening directives
    expect(directives.get('base-uri'), `${path} base-uri`).toBe("'self'")
    expect(directives.get('object-src'), `${path} object-src`).toBe("'none'")
    expect(directives.get('form-action'), `${path} form-action`).toBe("'self'")
    expect(directives.get('frame-ancestors'), `${path} frame-ancestors`).toBe(
      "'none'"
    )
  }

  expect(cspConsoleErrors).toEqual([])
})