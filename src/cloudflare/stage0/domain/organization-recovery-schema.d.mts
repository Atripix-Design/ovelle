export interface OrganizationRecoveryTable {
  readonly name: string
  readonly key: readonly string[]
  readonly columns: readonly string[]
  readonly where: string
  readonly order: string
  readonly targetWhere?: string
}

export const format: 'ovelle-organization-recovery-v2'
export const recoveryPdfMinimumBytes: number
export const recoveryPdfMaximumBytes: number
export const historyTables: readonly OrganizationRecoveryTable[]
export const schemas: ReadonlyMap<string, readonly OrganizationRecoveryTable[]>
