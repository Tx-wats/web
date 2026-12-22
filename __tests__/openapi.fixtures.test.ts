// @vitest-environment node
//
// CI guard for the tx-watch-core contract (#481). Parses docs/openapi.yaml,
// compiles the schemas the client depends on, and validates the example
// fixtures in docs/fixtures/ against them. If the contract drifts from what the
// client expects (or a fixture is edited to something the schema forbids), this
// test fails in CI via `npm run test:openapi`.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import Ajv, { type ValidateFunction } from 'ajv'
import type { ApiSchemas } from '@/lib/api-types'

// Compile-time guard: the generated types must stay in sync with the schemas
// this test reads from the spec. Indexing ApiSchemas with each schema name (as
// a type, via `keyof`) also keeps every generated type referenced so knip does
// not report them as unused.
type SchemaName = keyof ApiSchemas
const REQUIRED_SCHEMAS: readonly SchemaName[] = [
  'Network',
  'AlertRule',
  'WatchedContract',
  'AlertPayload',
  'AlertEnvelope',
  'ErrorBody',
  'AuthMe',
]

const root = resolve(__dirname, '..')
const spec = parse(readFileSync(resolve(root, 'docs/openapi.yaml'), 'utf8'))
const schemas = spec.components.schemas as Record<string, unknown>

function fixture<T = unknown>(name: string): T {
  return JSON.parse(
    readFileSync(resolve(root, 'docs/fixtures', name), 'utf8')
  ) as T
}

/** Compile a schema, resolving local `#/components/schemas/...` refs. */
function compile(schema: unknown): ValidateFunction {
  // ajv only needs the schema objects; OpenAPI is a JSON-Schema dialect for the
  // subset used here (type/properties/required/items/enum/oneOf), so we compile
  // directly with unknown-format keywords disabled.
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    validateFormats: false,
  })
  return ajv.compile(schema as object)
}

describe('OpenAPI contract', () => {
  it('exposes the schemas the client relies on', () => {
    for (const name of REQUIRED_SCHEMAS) {
      expect(schemas).toHaveProperty(name)
    }
  })

  it('declares the routes the client calls', () => {
    const paths = Object.keys(spec.paths)
    expect(paths).toEqual(
      expect.arrayContaining([
        '/contracts',
        '/contracts/{id}',
        '/alerts',
        '/auth/me',
      ])
    )
    expect(Object.keys(spec.paths['/contracts'])).toEqual(
      expect.arrayContaining(['get', 'post'])
    )
    expect(Object.keys(spec.paths['/contracts/{id}'])).toEqual(
      expect.arrayContaining(['put', 'delete'])
    )
    expect(Object.keys(spec.paths['/alerts'])).toEqual(
      expect.arrayContaining(['get'])
    )
    expect(Object.keys(spec.paths['/auth/me'])).toEqual(
      expect.arrayContaining(['get'])
    )
  })

  it('documents pagination parameters on list endpoints', () => {
    const paramNames = (path: string, method: string): string[] => {
      const op = spec.paths[path][method]
      const params = [
        ...(op.parameters ?? []),
        ...(spec.paths[path].parameters ?? []),
      ]
      return params.map((p: { name?: string; $ref?: string }) => {
        if (p.$ref) {
          const refName = p.$ref.split('/').pop() as string
          return (spec.components.parameters[refName] as { name: string }).name
        }
        return p.name as string
      })
    }
    for (const [path, method] of [
      ['/contracts', 'get'],
      ['/alerts', 'get'],
    ] as const) {
      expect(paramNames(path, method)).toEqual(
        expect.arrayContaining(['limit', 'offset'])
      )
    }
  })

  it('documents the new fields on rules, contracts and alerts', () => {
    const ruleProps = Object.keys(schemas.AlertRule.properties)
    expect(ruleProps).toEqual(expect.arrayContaining(['asset', 'decimals']))

    const contractProps = Object.keys(schemas.WatchedContract.properties)
    expect(contractProps).toEqual(
      expect.arrayContaining([
        'webhook_format',
        'webhook_headers',
        'previous_secret',
        'previous_secret_expires_at',
      ])
    )

    const alertProps = Object.keys(schemas.AlertPayload.properties)
    expect(alertProps).toEqual(expect.arrayContaining(['delivery_status']))
  })

  it('keeps the generated types in sync with the spec', () => {
    // `npm run gen:api-types` writes lib/api-types.ts from docs/openapi.yaml.
    // Regenerating in-memory and comparing against the committed file fails CI
    // whenever the spec is edited without regenerating the types.
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
    const generatedPath = resolve(root, 'lib/api-types.ts')
    const before = readFileSync(generatedPath, 'utf8')
    execFileSync('npm', ['run', 'gen:api-types'], {
      cwd: root,
      stdio: 'pipe',
    })
    const after = readFileSync(generatedPath, 'utf8')
    expect(after, 'lib/api-types.ts is out of date; run npm run gen:api-types').toBe(
      before
    )
  })
})

describe('contract fixtures validate against the schema', () => {
  it('accepts a list of WatchedContract', () => {
    const validate = compile({ type: 'array', items: schemas.WatchedContract })
    const data = fixture('contracts.list.json')
    const ok = validate(data)
    if (!ok) console.error(validate.errors)
    expect(ok).toBe(true)
  })

  it('accepts a bare array of AlertPayload', () => {
    const validate = compile({ type: 'array', items: schemas.AlertPayload })
    const data = fixture('alerts.list.json')
    const ok = validate(data)
    if (!ok) console.error(validate.errors)
    expect(ok).toBe(true)
  })

  it('accepts an AlertEnvelope wrapping AlertPayload', () => {
    const validate = compile(schemas.AlertEnvelope)
    const data = fixture('alerts.envelope.json')
    const ok = validate(data)
    if (!ok) console.error(validate.errors)
    expect(ok).toBe(true)
  })

  it('accepts every documented ErrorBody example', () => {
    const validate = compile(schemas.ErrorBody)
    const errors = fixture<Record<string, unknown>>('errors.json')
    for (const [status, body] of Object.entries(errors)) {
      const ok = validate(body)
      if (!ok) console.error(status, validate.errors)
      expect(ok, `error ${status} should be a valid ErrorBody`).toBe(true)
    }
  })

  it('accepts an AuthMe response', () => {
    const validate = compile(schemas.AuthMe)
    const data = fixture('auth.me.json')
    const ok = validate(data)
    if (!ok) console.error(validate.errors)
    expect(ok).toBe(true)
  })

  it('accepts rules with asset and decimals', () => {
    const validate = compile({ type: 'array', items: schemas.AlertRule })
    const data = fixture('rules.list.json')
    const ok = validate(data)
    if (!ok) console.error(validate.errors)
    expect(ok).toBe(true)
  })

  it('rejects a contract missing required fields', () => {
    const validate = compile(schemas.WatchedContract)
    const ok = validate({ id: 'x', label: 'y' })
    expect(ok).toBe(false)
  })

  it('rejects an alert with an unknown rule_triggered', () => {
    const validate = compile(schemas.AlertPayload)
    const ok = validate({
      label: 'x',
      contract_id: 'c',
      network: 'testnet',
      rule_triggered: 'NotARealRule',
      transaction_hash: 'h',
      timestamp: 0,
      horizon_link: 'https://horizon.example/tx',
    })
    expect(ok).toBe(false)
  })
})
