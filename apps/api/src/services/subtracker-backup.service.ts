import crypto from 'node:crypto'
import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import AdmZip from 'adm-zip'
import type { Prisma } from '@prisma/client'
import type {
  AppLocale,
  NotificationWebhookSettingsInput,
  PaymentRecordDto,
  SettingsInput,
  SubtrackerBackupAssetLogoDto,
  SubtrackerBackupCommitInput,
  SubtrackerBackupCommitResultDto,
  SubtrackerBackupInspectConflictsDto,
  SubtrackerBackupInspectInput,
  SubtrackerBackupInspectResultDto,
  SubtrackerBackupSubscriptionDto,
  SubtrackerBackupTagDto
} from '@subtracker/shared'
import { DEFAULT_APP_LOCALE, SettingsSchema, getMessage } from '@subtracker/shared'
import { prisma } from '../db'
import { formatDateInTimezone, formatDateTimeInTimezone, parseDateInTimezone } from '../utils/timezone'
import { getLocalLogoLibrary, getLogoStorageDir, saveImportedLogoBuffer } from './logo.service'
import { getAppSettings, setSetting } from './settings.service'
import { buildIdleAppriseSyncState, withAppriseSyncState } from './apprise-config.service'
import { getSubscriptionOrder, setSubscriptionOrder } from './subscription-order.service'
import { normalizeTagIds } from './tag.service'
import { getPrimaryWebhookEndpoint } from './webhook.service'
import { manifestSchema } from './subtracker-manifest'
import { logoStorage } from './logo-storage'

const IMPORT_TOKEN_TTL_MS = 15 * 60 * 1000
const BACKUP_SCHEMA_VERSION = 1
const BACKUP_APP_NAME = 'SubTracker'
const BACKUP_SCOPE = 'business-complete' as const
const MANIFEST_ENTRY = 'manifest.json'
const LOGO_ENTRY_PREFIX = 'logos/'
const EXCLUDED_SETTING_KEYS = new Set([
  'authCredentials',
  'authSessionSecret',
  'appLocale',
  'systemDefaultLocale'
])

type BackupManifest = {
  schemaVersion: number
  exportedAt: string
  app: typeof BACKUP_APP_NAME
  scope: typeof BACKUP_SCOPE
  data: {
    settings: SettingsInput
    notificationWebhook: NotificationWebhookSettingsInput
    tags: SubtrackerBackupTagDto[]
    subscriptions: SubtrackerBackupSubscriptionDto[]
    paymentRecords: PaymentRecordDto[]
    subscriptionOrder: string[]
  }
  assets: {
    logos: SubtrackerBackupAssetLogoDto[]
  }
}

type CachedImportEntry = {
  expiresAt: number
  manifest: BackupManifest
  logoAssets: Map<string, { buffer: Buffer; contentType: string }>
  preview: SubtrackerBackupInspectResultDto
}

type ExistingIdRow = { id: string }
type BackupTagRow = { id: string; name: string; color: string; icon: string; sortOrder: number }
type BackupSubscriptionTagRow = { tagId: string }
type BackupSubscriptionRow = {
  id: string
  name: string
  description: string
  websiteUrl: string | null
  logoUrl: string | null
  logoSource: string | null
  logoFetchedAt: Date | null
  status: SubtrackerBackupSubscriptionDto['status']
  amount: number
  currency: string
  billingIntervalCount: number
  billingIntervalUnit: SubtrackerBackupSubscriptionDto['billingIntervalUnit']
  autoRenew: boolean
  startDate: Date
  nextRenewalDate: Date
  notifyDaysBefore: number
  advanceReminderRules: string | null
  overdueReminderRules: string | null
  webhookEnabled: boolean
  notes: string
  createdAt: Date
  updatedAt: Date
  tags: BackupSubscriptionTagRow[]
  notificationPlans: Array<{
    id: string
    name: string
    amount: number
    currency: string
    intervalCount: number
    intervalUnit: SubtrackerBackupSubscriptionDto['billingIntervalUnit']
    nextDate: Date
    enabled: boolean
    autoAdvance: boolean
    notifyTime: string
    titleTemplate: string
    bodyTemplate: string
    notes: string
  }>
}
type BackupPaymentRecordRow = {
  id: string
  subscriptionId: string
  amount: number
  currency: string
  baseCurrency: string
  convertedAmount: number
  exchangeRate: number
  paidAt: Date
  periodStart: Date
  periodEnd: Date
  createdAt: Date
}

const previewCache = new Map<string, CachedImportEntry>()

function cleanupExpiredImports() {
  const now = Date.now()
  for (const [token, entry] of previewCache.entries()) {
    if (entry.expiresAt <= now) {
      previewCache.delete(token)
    }
  }
}

function fileTypeFromName(filename: string) {
  const ext = path.extname(filename).toLowerCase()
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.svg':
      return 'image/svg+xml'
    default:
      return 'application/octet-stream'
  }
}

function normalizeZipLogoPath(value: string) {
  return value.replaceAll('\\', '/').replace(/^\/+/, '')
}

function createImportToken() {
  return crypto.randomBytes(24).toString('hex')
}

function buildBackupFileName(timezone: string, now = new Date()) {
  const stamp = formatDateTimeInTimezone(now, timezone).replace(' ', 'T').replaceAll(':', '-')
  return `subtracker-backup-${stamp}.zip`
}

async function readLocalLogoAssets(logoUrls: string[]) {
  const logoDir = getLogoStorageDir()
  const assets: SubtrackerBackupAssetLogoDto[] = []
  const fileBuffers = new Map<string, Buffer>()
  const libraryItems = await getLocalLogoLibrary()
  const candidateLogoUrls = new Set([
    ...logoUrls.filter((item) => item.startsWith('/static/logos/')),
    ...libraryItems.map((item) => item.logoUrl).filter((item): item is string => Boolean(item?.startsWith('/static/logos/')))
  ])

  for (const logoUrl of candidateLogoUrls) {
    const filename = path.basename(logoUrl)
    if (!filename) continue
    const absolutePath = path.join(logoDir, filename)
    const buffer = await readFile(absolutePath)
    const zipPath = `${LOGO_ENTRY_PREFIX}${filename}`
    assets.push({
      path: zipPath,
      filename,
      sourceLogoUrl: logoUrl,
      contentType: fileTypeFromName(filename),
      referencedBySubscriptionIds: []
    })
    fileBuffers.set(zipPath, buffer)
  }

  return {
    assets,
    fileBuffers
  }
}

async function buildBackupManifest(): Promise<{ manifest: BackupManifest; logoBuffers: Map<string, Buffer> }> {
  const [settings, webhookSettings, tags, subscriptions, paymentRecords, subscriptionOrder] = await Promise.all([
    getAppSettings(),
    getPrimaryWebhookEndpoint(),
    prisma.tag.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }]
    }),
    prisma.subscription.findMany({
      include: {
        tags: true,
        notificationPlans: true
      },
      orderBy: [{ createdAt: 'asc' }]
    }),
    prisma.paymentRecord.findMany({
      orderBy: [{ createdAt: 'asc' }]
    }),
    getSubscriptionOrder()
  ])

  const serializedSubscriptions: SubtrackerBackupSubscriptionDto[] = subscriptions.map((subscription: BackupSubscriptionRow) => ({
    id: subscription.id,
    name: subscription.name,
    description: subscription.description,
    websiteUrl: subscription.websiteUrl ?? null,
    logoUrl: subscription.logoUrl ?? null,
    logoSource: subscription.logoSource ?? null,
    logoFetchedAt: subscription.logoFetchedAt ? subscription.logoFetchedAt.toISOString() : null,
    status: subscription.status,
    amount: subscription.amount,
    currency: subscription.currency,
    billingIntervalCount: subscription.billingIntervalCount,
    billingIntervalUnit: subscription.billingIntervalUnit,
    autoRenew: subscription.autoRenew,
    startDate: formatDateInTimezone(subscription.startDate, settings.timezone),
    nextRenewalDate: formatDateInTimezone(subscription.nextRenewalDate, settings.timezone),
    notifyDaysBefore: subscription.notifyDaysBefore,
    advanceReminderRules: subscription.advanceReminderRules ?? null,
    overdueReminderRules: subscription.overdueReminderRules ?? null,
    notificationPlans: (subscription.notificationPlans ?? []).map((plan) => ({
      id: plan.id,
      name: plan.name,
      amount: plan.amount,
      currency: plan.currency,
      intervalCount: plan.intervalCount,
      intervalUnit: plan.intervalUnit,
      nextDate: formatDateInTimezone(plan.nextDate, settings.timezone),
      enabled: plan.enabled,
      autoAdvance: plan.autoAdvance,
      notifyTime: plan.notifyTime,
      titleTemplate: plan.titleTemplate,
      bodyTemplate: plan.bodyTemplate,
      notes: plan.notes
    })),
    webhookEnabled: subscription.webhookEnabled,
    notes: subscription.notes,
    tagIds: subscription.tags.map((item: BackupSubscriptionTagRow) => item.tagId),
    createdAt: subscription.createdAt.toISOString(),
    updatedAt: subscription.updatedAt.toISOString()
  }))

  const serializedTags: SubtrackerBackupTagDto[] = tags.map((tag: BackupTagRow) => ({
    id: tag.id,
    name: tag.name,
    color: tag.color,
    icon: tag.icon,
    sortOrder: tag.sortOrder
  }))

  const serializedPaymentRecords: PaymentRecordDto[] = paymentRecords.map((record: BackupPaymentRecordRow) => ({
    id: record.id,
    subscriptionId: record.subscriptionId,
    amount: record.amount,
    currency: record.currency,
    baseCurrency: record.baseCurrency,
    convertedAmount: record.convertedAmount,
    exchangeRate: record.exchangeRate,
    paidAt: record.paidAt.toISOString(),
    periodStart: record.periodStart.toISOString(),
    periodEnd: record.periodEnd.toISOString(),
    createdAt: record.createdAt.toISOString()
  }))

  const { assets, fileBuffers } = await readLocalLogoAssets(
    serializedSubscriptions.map((item) => item.logoUrl ?? '').filter(Boolean)
  )

  for (const asset of assets) {
    asset.referencedBySubscriptionIds = serializedSubscriptions
      .filter((subscription) => subscription.logoUrl === asset.sourceLogoUrl)
      .map((subscription) => subscription.id)
  }

  const manifest: BackupManifest = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    app: BACKUP_APP_NAME,
    scope: BACKUP_SCOPE,
    data: {
      settings: SettingsSchema.parse(settings),
      notificationWebhook: webhookSettings,
      tags: serializedTags,
      subscriptions: serializedSubscriptions,
      paymentRecords: serializedPaymentRecords,
      subscriptionOrder
    },
    assets: {
      logos: assets
    }
  }

  return {
    manifest,
    logoBuffers: fileBuffers
  }
}

export async function createSubtrackerBackupArchive() {
  const { manifest, logoBuffers } = await buildBackupManifest()
  const zip = new AdmZip()
  zip.addFile(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))

  for (const [entryName, buffer] of logoBuffers.entries()) {
    zip.addFile(entryName, buffer)
  }

  return {
    filename: buildBackupFileName(manifest.data.settings.timezone),
    contentType: 'application/zip',
    buffer: zip.toBuffer()
  }
}

function parseBackupManifest(raw: unknown, locale: AppLocale = DEFAULT_APP_LOCALE): BackupManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupManifestInvalid'))
  }

  const manifest = raw as BackupManifest
  if (manifest.app !== BACKUP_APP_NAME) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupInvalidFile'))
  }
  if (manifest.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupUnsupportedVersion', { version: manifest.schemaVersion }))
  }
  if (manifest.scope !== BACKUP_SCOPE) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupUnsupportedScope', { scope: manifest.scope }))
  }
  if (!manifest.data || !manifest.assets) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupManifestMissingData'))
  }

  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) {
    const invalidCycle = parsed.error.issues.find(({ path }) => path[1] === 'subscriptions' && path[3] === 'billingIntervalCount')
    if (invalidCycle && typeof invalidCycle.path[2] === 'number') {
      throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupInvalidCycle', { index: invalidCycle.path[2] + 1 }))
    }
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupManifestInvalid'))
  }
  return parsed.data
}

async function decodeBackupArchive(input: SubtrackerBackupInspectInput, locale: AppLocale = DEFAULT_APP_LOCALE) {
  const buffer = Buffer.from(input.base64, 'base64')
  if (!buffer.length) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupFileEmpty'))
  }

  const zip = new AdmZip(buffer)
  const entries = new Map<string, ReturnType<AdmZip['getEntries']>[number]>()
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue
    const name = normalizeZipLogoPath(entry.entryName)
    if (entries.has(name)) throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupManifestInvalid'))
    entries.set(name, entry)
  }
  const manifestEntry = entries.get(MANIFEST_ENTRY)
  if (!manifestEntry) {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupMissingManifest'))
  }

  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestEntry.getData()))
  } catch {
    throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupManifestInvalid'))
  }
  const manifest = parseBackupManifest(raw, locale)
  const logoAssets = new Map<string, { buffer: Buffer; contentType: string }>()

  for (const asset of manifest.assets.logos) {
    const normalizedPath = normalizeZipLogoPath(asset.path)
    const entry = entries.get(normalizedPath)
    if (!entry) {
      throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupMissingLogo', { path: asset.path }))
    }

    const data = entry.getData()
    if (!data.length) throw new Error(getMessage(locale, 'api.errors.imports.subtrackerBackupMissingLogo', { path: asset.path }))
    logoAssets.set(normalizedPath, {
      buffer: data,
      contentType: asset.contentType
    })
  }

  return {
    manifest,
    logoAssets
  }
}

async function buildInspectConflicts(manifest: BackupManifest): Promise<SubtrackerBackupInspectConflictsDto> {
  const [existingTags, existingSubscriptions, existingPaymentRecords] = await Promise.all([
    manifest.data.tags.length
      ? prisma.tag.findMany({
          where: {
            name: {
              in: manifest.data.tags.map((item) => item.name)
            }
          },
          select: {
            name: true
          }
        })
      : Promise.resolve([]),
    manifest.data.subscriptions.length
      ? prisma.subscription.findMany({
          where: {
            id: {
              in: manifest.data.subscriptions.map((item) => item.id)
            }
          },
          select: {
            id: true
          }
        })
      : Promise.resolve([]),
    manifest.data.paymentRecords.length
      ? prisma.paymentRecord.findMany({
          where: {
            id: {
              in: manifest.data.paymentRecords.map((item) => item.id)
            }
          },
          select: {
            id: true
          }
        })
      : Promise.resolve([])
  ])

  return {
    existingTagNameCount: existingTags.length,
    existingSubscriptionIdCount: existingSubscriptions.length,
    existingPaymentRecordIdCount: existingPaymentRecords.length,
    canRestoreSettings: true
  }
}

function buildBackupWarnings(manifest: BackupManifest, locale: AppLocale = DEFAULT_APP_LOCALE) {
  const warnings: string[] = []

  if (manifest.assets.logos.length === 0) {
    warnings.push(getMessage(locale, 'api.errors.subtrackerBackupWarnings.noLocalLogos'))
  }

  if (manifest.data.paymentRecords.length === 0) {
    warnings.push(getMessage(locale, 'api.errors.subtrackerBackupWarnings.noPaymentRecords'))
  }

  warnings.push(getMessage(locale, 'api.errors.subtrackerBackupWarnings.excludedSecretsAndHistory'))
  warnings.push(getMessage(locale, 'api.errors.subtrackerBackupWarnings.appendModeDedup'))

  return warnings
}

export async function inspectSubtrackerBackupFile(
  input: SubtrackerBackupInspectInput,
  locale: AppLocale = DEFAULT_APP_LOCALE
): Promise<SubtrackerBackupInspectResultDto> {
  cleanupExpiredImports()

  const { manifest, logoAssets } = await decodeBackupArchive(input, locale)
  const conflicts = await buildInspectConflicts(manifest)
  const preview: SubtrackerBackupInspectResultDto = {
    isSubtrackerBackup: true,
    summary: {
      scope: BACKUP_SCOPE,
      subscriptionsTotal: manifest.data.subscriptions.length,
      tagsTotal: manifest.data.tags.length,
      paymentRecordsTotal: manifest.data.paymentRecords.length,
      logosTotal: manifest.assets.logos.length,
      includesSettings: true
    },
    warnings: buildBackupWarnings(manifest, locale),
    importToken: createImportToken(),
    availableModes: ['replace', 'append'],
    conflicts
  }

  previewCache.set(preview.importToken, {
    expiresAt: Date.now() + IMPORT_TOKEN_TTL_MS,
    manifest,
    logoAssets,
    preview
  })

  return preview
}

async function clearBusinessData(tx: Prisma.TransactionClient) {
  await tx.paymentRecord.deleteMany()
  await tx.subscriptionTag.deleteMany()
  await tx.subscription.deleteMany()
  await tx.tag.deleteMany()
  await tx.setting.deleteMany({
    where: {
      key: {
        notIn: Array.from(EXCLUDED_SETTING_KEYS)
      }
    }
  })
}

async function buildTagRestoreMap(tx: Prisma.TransactionClient, manifest: BackupManifest) {
  const existingTags = await tx.tag.findMany({
    where: {
      OR: [
        { name: { in: manifest.data.tags.map(tag => tag.name) } },
        { id: { in: manifest.data.tags.map(tag => tag.id) } }
      ]
    },
    select: { id: true, name: true }
  })
  const existingByName = new Map(existingTags.map(tag => [tag.name, tag.id]))
  const occupiedIds = new Set(existingTags.map(tag => tag.id))

  const idMap = new Map<string, string>()
  let importedTags = 0
  let reusedTags = 0

  for (const tag of manifest.data.tags) {
    const existingId = existingByName.get(tag.name)
    if (existingId !== undefined) {
      idMap.set(tag.id, existingId)
      reusedTags += 1
      continue
    }

    // A rename since export can leave the original ID in use locally.
    // Keep the local tag intact and remap both links and budgets together.
    const created = await tx.tag.create({
      data: {
        id: occupiedIds.has(tag.id) ? undefined : tag.id,
        name: tag.name,
        color: tag.color,
        icon: tag.icon,
        sortOrder: tag.sortOrder
      }
    })
    idMap.set(tag.id, created.id)
    importedTags += 1
  }

  return {
    tagIdMap: idMap,
    importedTags,
    reusedTags
  }
}

type RestoredLogo = Awaited<ReturnType<typeof saveImportedLogoBuffer>>
let restoring: 'items' | 'settings' | undefined

export function isRestoringSettings() {
  return restoring === 'settings'
}

async function removeLogoFiles(filenames: string[]) {
  const results = await Promise.allSettled(filenames.map(filename =>
    rm(path.join(getLogoStorageDir(), filename), { force: true })
  ))
  return results.some(result => result.status === 'rejected')
}

function toPaymentRecordCreateManyInput(records: PaymentRecordDto[]) {
  return records.map((record) => ({
    id: record.id,
    subscriptionId: record.subscriptionId,
    amount: record.amount,
    currency: record.currency,
    baseCurrency: record.baseCurrency,
    convertedAmount: record.convertedAmount,
    exchangeRate: record.exchangeRate,
    paidAt: new Date(record.paidAt),
    periodStart: new Date(record.periodStart),
    periodEnd: new Date(record.periodEnd),
    createdAt: new Date(record.createdAt)
  }))
}

export async function commitSubtrackerBackup(
  input: SubtrackerBackupCommitInput,
  locale: AppLocale = DEFAULT_APP_LOCALE
): Promise<SubtrackerBackupCommitResultDto> {
  cleanupExpiredImports()

  const cached = previewCache.get(input.importToken)
  if (!cached || cached.expiresAt <= Date.now()) {
    previewCache.delete(input.importToken)
    throw new Error(getMessage(locale, 'api.errors.imports.importTokenInvalid'))
  }
  if (restoring) throw new Error(getMessage(locale, 'api.errors.imports.subtrackerRestoreBusy'))
  previewCache.delete(input.importToken)
  restoring = input.mode === 'replace' || input.restoreSettings ? 'settings' : 'items'
  const batch = Symbol('backup')
  const staged = new Map<string, RestoredLogo>()
  const retained = new Set<string>()
  let committed = false
  try {
    // New logo names are unique. Keep the original files intact until the
    // database commits, including for failures during the last settings write.
    let obsolete: string[] = []
    if (input.mode === 'replace') {
      const dir = getLogoStorageDir()
      await mkdir(dir, { recursive: true })
      obsolete = (await readdir(dir, { withFileTypes: true }))
        .filter(entry => entry.isFile() && !logoStorage.isPending(entry.name) && fileTypeFromName(entry.name) !== 'application/octet-stream')
        .map(entry => entry.name)
    }
    for (const asset of cached.manifest.assets.logos) {
      if (input.mode === 'append' && !asset.referencedBySubscriptionIds.length) continue
      const entry = cached.logoAssets.get(normalizeZipLogoPath(asset.path))!
      staged.set(asset.sourceLogoUrl, await saveImportedLogoBuffer(entry.buffer, entry.contentType, 'backup-zip', locale, batch))
    }
    const result = await prisma.$transaction(
      tx => restoreBusinessData(tx, input, cached, staged, retained),
      { timeout: 60000 }
    )
    committed = true
    if (input.mode === 'append') {
      for (const [source, file] of staged) {
        if (!retained.has(source)) obsolete.push(path.basename(file.logoUrl))
      }
    }
    if (await removeLogoFiles(obsolete)) {
      result.warnings.push(getMessage(locale, 'api.errors.subtrackerBackupWarnings.logoCleanup'))
    }
    return result
  } finally {
    try {
      if (!committed) await logoStorage.discard(batch)
    } finally {
      logoStorage.release(batch)
      restoring = undefined
    }
  }
}

async function restoreBusinessData(
  tx: Prisma.TransactionClient,
  input: SubtrackerBackupCommitInput,
  cached: CachedImportEntry,
  staged: Map<string, RestoredLogo>,
  retained: Set<string>
): Promise<SubtrackerBackupCommitResultDto> {
  const { manifest } = cached
  const restoreSettings = input.mode === 'replace' || input.restoreSettings
  const appTimezone = restoreSettings ? manifest.data.settings.timezone : (await getAppSettings(tx)).timezone

  if (input.mode === 'replace') {
    await clearBusinessData(tx)
  }

  const { tagIdMap, importedTags, reusedTags } = await buildTagRestoreMap(tx, manifest)
  const existingSubscriptionIds = new Set(
    (
      await tx.subscription.findMany({
        where: {
          id: {
            in: manifest.data.subscriptions.map((item) => item.id)
          }
        },
        select: {
          id: true
        }
      })
    ).map((item: ExistingIdRow) => item.id)
  )
  const incomingPaymentIds = manifest.data.paymentRecords.map(item => item.id)
  const existingPaymentRecordRows: ExistingIdRow[] =
    input.mode === 'append' && incomingPaymentIds.length
      ? await tx.paymentRecord.findMany({
          where: {
            id: { in: incomingPaymentIds }
          },
          select: {
            id: true
          }
        })
      : []
  const existingPaymentRecordIds = new Set(existingPaymentRecordRows.map((item) => item.id))

  let importedSubscriptions = 0
  let skippedSubscriptions = 0
  let importedPaymentRecords = 0
  let skippedPaymentRecords = 0
  const importedSubscriptionIds = new Set<string>()
  const subscriptionTagRows: Array<{ subscriptionId: string; tagId: string }> = []
  const paymentRecordRows: PaymentRecordDto[] = []

  for (const subscription of manifest.data.subscriptions) {
    if (input.mode === 'append' && existingSubscriptionIds.has(subscription.id)) {
      skippedSubscriptions += 1
      continue
    }

    const importedLogo = subscription.logoUrl ? staged.get(subscription.logoUrl) : undefined
    if (importedLogo && subscription.logoUrl) retained.add(subscription.logoUrl)

    await tx.subscription.create({
      data: {
        id: subscription.id,
        name: subscription.name,
        description: subscription.description,
        websiteUrl: subscription.websiteUrl,
        logoUrl: importedLogo?.logoUrl ?? subscription.logoUrl,
        logoSource: importedLogo?.logoSource ?? subscription.logoSource,
        logoFetchedAt: importedLogo ? new Date() : subscription.logoFetchedAt ? new Date(subscription.logoFetchedAt) : null,
        status: subscription.status,
        amount: subscription.amount,
        currency: subscription.currency,
        billingIntervalCount: subscription.billingIntervalCount,
        billingIntervalUnit: subscription.billingIntervalUnit,
        autoRenew: subscription.autoRenew,
        startDate: parseDateInTimezone(subscription.startDate, appTimezone),
        nextRenewalDate: parseDateInTimezone(subscription.nextRenewalDate, appTimezone),
        notifyDaysBefore: subscription.notifyDaysBefore,
        advanceReminderRules: subscription.advanceReminderRules,
        overdueReminderRules: subscription.overdueReminderRules,
        webhookEnabled: subscription.webhookEnabled,
        notes: subscription.notes,
        createdAt: new Date(subscription.createdAt),
        updatedAt: new Date(subscription.updatedAt),
        notificationPlans: {
          create: (subscription.notificationPlans ?? []).map((plan) => ({
            id: plan.id,
            name: plan.name,
            amount: plan.amount,
            currency: plan.currency,
            intervalCount: plan.intervalCount,
            intervalUnit: plan.intervalUnit,
            nextDate: parseDateInTimezone(plan.nextDate, appTimezone),
            enabled: plan.enabled,
            autoAdvance: plan.autoAdvance,
            notifyTime: plan.notifyTime,
            titleTemplate: plan.titleTemplate,
            bodyTemplate: plan.bodyTemplate,
            notes: plan.notes
          }))
        }
      }
    })

    for (const tagId of normalizeTagIds(subscription.tagIds.map((tagId) => tagIdMap.get(tagId)).filter((value): value is string => Boolean(value)))) {
      subscriptionTagRows.push({
        subscriptionId: subscription.id,
        tagId
      })
    }

    importedSubscriptionIds.add(subscription.id)
    importedSubscriptions += 1
  }

  if (subscriptionTagRows.length > 0) {
    await tx.subscriptionTag.createMany({
      data: subscriptionTagRows
    })
  }

  for (const record of manifest.data.paymentRecords) {
    if (input.mode === 'append' && existingPaymentRecordIds.has(record.id)) {
      skippedPaymentRecords += 1
      continue
    }

    paymentRecordRows.push(record)
    importedPaymentRecords += 1
  }

  if (paymentRecordRows.length > 0) {
    await tx.paymentRecord.createMany({
      data: toPaymentRecordCreateManyInput(paymentRecordRows)
    })
  }

  if (input.mode === 'replace' || importedSubscriptionIds.size > 0) {
    const order = input.mode === 'append' ? await getSubscriptionOrder(tx) : []
    await setSubscriptionOrder([...order, ...manifest.data.subscriptionOrder.filter(id => importedSubscriptionIds.has(id))], tx)
  }
  if (restoreSettings) {
    const tagBudgets = Object.fromEntries(Object.entries(manifest.data.settings.tagBudgets)
      .filter(([id]) => tagIdMap.has(id))
      .map(([id, budget]) => [tagIdMap.get(id)!, budget]))
    // The server-side key may still point at recipients configured after
    // the export. Force synchronization before the next actual delivery.
    const appriseConfig = withAppriseSyncState(manifest.data.settings.appriseConfig, buildIdleAppriseSyncState())
    for (const [key, value] of Object.entries({ ...manifest.data.settings, tagBudgets, appriseConfig })) {
      if (!EXCLUDED_SETTING_KEYS.has(key)) await setSetting(key, value, tx)
    }
    await setSetting('notificationWebhook', manifest.data.notificationWebhook, tx)
  }

  return {
    mode: input.mode,
    clearedExistingData: input.mode === 'replace',
    restoredSettings: restoreSettings,
    importedTags,
    reusedTags,
    importedSubscriptions,
    skippedSubscriptions,
    importedPaymentRecords,
    skippedPaymentRecords,
    importedLogos: input.mode === 'replace' ? staged.size : retained.size,
    warnings: [...cached.preview.warnings]
  }
}
