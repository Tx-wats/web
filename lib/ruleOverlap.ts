import type { AlertRule } from '@/types'

function functionNames(rule: AlertRule): string[] {
  switch (rule.type) {
    case 'FunctionCalled':
      return [rule.function_name.trim()]
    case 'AdminFunctionCalled':
      return rule.function_names.map((n) => n.trim())
    default:
      return []
  }
}

function largeTransferAsset(rule: AlertRule): string | null {
  if (rule.type !== 'LargeTransfer') return null
  return (rule.asset?.trim() || 'XLM').toUpperCase()
}

/**
 * Finds an existing enabled rule that would fire for the same transactions as
 * `newRule` (#446): `AnyTransaction` overlaps with every rule,
 * `FunctionCalled` / `AdminFunctionCalled` overlap when they share a function
 * name, and `LargeTransfer` rules overlap when they watch the same asset.
 * Exact duplicates are handled separately by the caller.
 * `ignoreIndex` skips the rule currently being edited.
 */
export function findOverlappingRule(
  newRule: AlertRule,
  existing: AlertRule[],
  ignoreIndex: number | null = null
): AlertRule | undefined {
  const newNames = functionNames(newRule)
  const newAsset = largeTransferAsset(newRule)
  return existing.find((rule, index) => {
    if (index === ignoreIndex || rule.enabled === false) return false
    if (rule.type === 'AnyTransaction' || newRule.type === 'AnyTransaction')
      return true
    if (newAsset !== null && largeTransferAsset(rule) === newAsset) return true
    const names = functionNames(rule)
    return newNames.some((n) => names.includes(n))
  })
}
