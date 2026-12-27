import { createRequire } from 'node:module'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/db', () => ({
  prisma: {
    tag: { findMany: vi.fn(), createMany: vi.fn() },
    subscription: { createMany: vi.fn() },
    subscriptionTag: { createMany: vi.fn() }
  }
}))

vi.mock('../../src/services/settings.service', () => ({
  getAppSettings: vi.fn(async () => ({
    defaultNotifyDays: 3,
    baseCurrency: 'CNY',
    timezone: 'Asia/Shanghai'
  })),
  getAppTimezone: vi.fn(async () => 'Asia/Shanghai')
}))

vi.mock('../../src/services/subscription-order.service', () => ({
  appendSubscriptionOrders: vi.fn(async () => undefined)
}))

vi.mock('../../src/services/logo.service', () => ({
  saveImportedLogoBuffer: vi.fn()
}))

import {
  mapWallosBillingInterval,
  resolveWallosEffectiveNextPayment,
  mapWallosSubscriptionStatus,
  previewWallosImportFromBase64ForTest,
  resolveWallosNotifyDays
} from '../../src/services/wallos-import.service'

const require = createRequire(import.meta.url)

async function createWallosFixtureBase64(extraSql?: string) {
  const SQL = await initSqlJs({
    locateFile: (file: string) => path.resolve(path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm')), file)
  })

  const db = new SQL.Database()
  db.run(`
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, "order" INTEGER DEFAULT 0, user_id INTEGER DEFAULT 1);
    CREATE TABLE currencies (id INTEGER PRIMARY KEY, name TEXT NOT NULL, symbol TEXT NOT NULL, code TEXT NOT NULL, rate TEXT NOT NULL, user_id INTEGER DEFAULT 1);
    CREATE TABLE cycles (id INTEGER PRIMARY KEY, days INTEGER NOT NULL, name TEXT NOT NULL);
    CREATE TABLE frequencies (id INTEGER PRIMARY KEY, name INTEGER NOT NULL);
    CREATE TABLE notification_settings (days INTEGER DEFAULT 0, user_id INTEGER DEFAULT 1);
    CREATE TABLE subscriptions (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      logo TEXT,
      price REAL NOT NULL,
      currency_id INTEGER,
      next_payment DATE,
      cycle INTEGER,
      frequency INTEGER,
      notes TEXT,
      payment_method_id INTEGER,
      payer_user_id INTEGER,
      category_id INTEGER,
      notify BOOLEAN DEFAULT false,
      url VARCHAR(255),
      inactive BOOLEAN DEFAULT false,
      notify_days_before INTEGER DEFAULT 0,
      user_id INTEGER DEFAULT 1,
      cancellation_date DATE,
      replacement_subscription_id INTEGER DEFAULT NULL,
      start_date INTEGER DEFAULT NULL,
      auto_renew INTEGER DEFAULT 1
    );
  `)

  db.run(`
    INSERT INTO categories (id, name, "order") VALUES
    (1, 'No category', 1),
    (2, 'VPS', 2),
    (3, 'UnusedTag', 3);

    INSERT INTO currencies (id, name, symbol, code, rate) VALUES
    (1, '人民币', '¥', 'CNY', '1'),
    (2, 'US Dollar', '$', 'USD', '7');

    INSERT INTO cycles (id, days, name) VALUES
    (1, 30, 'Monthly'),
    (2, 365, 'Yearly');

    INSERT INTO frequencies (id, name) VALUES
    (1, 1),
    (2, 2);

    INSERT INTO notification_settings (days) VALUES (3);

    INSERT INTO subscriptions
    (id, name, logo, price, currency_id, next_payment, cycle, frequency, notes, category_id, notify, url, inactive, notify_days_before, start_date, auto_renew)
    VALUES
    (10, 'Test VPS', 'abc.png', 10, 2, '2026-06-01', 1, 1, 'note', 2, 1, 'https://example.com/a', 0, -1, NULL, 1),
    (11, 'No category sub', NULL, 5, 1, '2026-07-01', 2, 1, '', 1, 0, NULL, 0, NULL, NULL, 0);
  `)

  if (extraSql) db.run(extraSql)
  const buffer = Buffer.from(db.export())
  db.close()
  return buffer.toString('base64')
}

function jsonPreview(rows: unknown[], sourceTimezone = 'America/New_York') {
  return previewWallosImportFromBase64ForTest({
    filename: 'wallos.json', contentType: 'application/json',
    base64: Buffer.from(JSON.stringify(rows)).toString('base64')
  }, { defaultNotifyDays: 3, baseCurrency: 'HKD', sourceTimezone })
}

describe('wallos import helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-25T00:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['day', 1, '2026-03-07', '2026-03-09', '2026-03-09'],
    ['day', 1, '1990-01-01', '2026-04-25', '2026-04-25'],
    ['week', 2, '2026-10-28', '2026-11-02', '2026-11-11'],
    ['month', 1, '2025-01-31', '2025-03-27', '2025-03-28'],
    ['year', 1, '2024-02-29', '2026-02-28', '2026-02-28']
  ] as const)('catches up %s charges from %s intervals across calendar boundaries', (
    billingIntervalUnit, billingIntervalCount, nextPayment, today, expected
  ) => {
    expect(resolveWallosEffectiveNextPayment({
      billingIntervalUnit, billingIntervalCount, nextPayment, today, autoRenew: true,
      sourceTimezone: 'America/New_York'
    })).toBe(expected)
  }, 20000)

  it('preserves civil dates, converts instants and rejects impossible dates', async () => {
    const dates = ['2026-04-25', '2026-04-25 03:04:05', '2026-04-25T02:00:00Z',
      '2026-04-25T08:00:00+08:00', Date.parse('2026-04-25T00:00:00Z') / 1000,
      '2026-02-29', '2025-02-30T20:00:00Z', '2026-04-31', '2026-13-01', '2026-04-25T25:00:00Z']
    const preview = await jsonPreview(dates.map(date => ({
      Name: 'One', Price: 'USD 1', 'Next Payment': date, 'Payment Cycle': 'Monthly'
    })))
    expect(preview.subscriptionsPreview.map(row => row.nextRenewalDate)).toEqual([
      '2026-04-25', '2026-04-25', '2026-04-24', '2026-04-24', '2026-04-24'
    ])
    expect(preview.summary.skippedSubscriptions).toBe(5)
  })

  it('keeps valid JSON rows next to malformed rows and warns on unusable cycles', async () => {
    const badCycles = ['Every 0 days', 'Every 2147483648 years', 'constructor']
    const preview = await jsonPreview([null, [], ...badCycles.map(cycle => ({
      Name: 'One', Price: 'EUR 1', 'Next Payment': '2026-04-25', 'Payment Cycle': cycle
    }))])
    expect(preview.summary.skippedSubscriptions).toBe(2)
    expect(preview.subscriptionsPreview).toHaveLength(3)
    for (const item of preview.subscriptionsPreview) {
      expect(item).toMatchObject({ billingIntervalCount: 1, billingIntervalUnit: 'month' })
      expect(item.warnings.join(' ')).toContain('Payment Cycle')
    }
  })

  it('skips overflowing future cycles in JSON and SQLite even for inactive rows', async () => {
    const json = await jsonPreview(['Every 10000 years', 'Every 10000 days'].map(cycle => ({
      Name: cycle, Active: 'No', Price: 'USD 1', 'Next Payment': '2026-12-31', 'Payment Cycle': cycle
    })))
    expect(json.summary.skippedSubscriptions).toBe(1)
    expect(json.subscriptionsPreview).toMatchObject([{ billingIntervalCount: 10000, billingIntervalUnit: 'day' }])
    expect(json.warnings.join(' ')).toContain('json#1')
    const sqlite = await previewWallosImportFromBase64ForTest({
      filename: 'wallos.db', contentType: 'application/octet-stream',
      base64: await createWallosFixtureBase64('UPDATE frequencies SET name=10000 WHERE id=1;')
    }, { defaultNotifyDays: 3, baseCurrency: 'EUR', sourceTimezone: 'UTC' })
    expect(sqlite.summary.skippedSubscriptions).toBe(1)
    expect(sqlite.subscriptionsPreview).toMatchObject([{ billingIntervalCount: 10000, billingIntervalUnit: 'month' }])
  })

  it('skips invalid SQLite payment dates and uses local epoch days for the start', async () => {
    const preview = await previewWallosImportFromBase64ForTest({
      filename: 'wallos.db', contentType: 'application/octet-stream',
      base64: await createWallosFixtureBase64(`
        UPDATE subscriptions SET next_payment = '2026-02-30' WHERE id = 10;
        UPDATE subscriptions SET start_date = strftime('%s','2026-04-25T02:00:00Z') WHERE id = 11;
        UPDATE frequencies SET name = 1.5 WHERE id = 1;
      `)
    }, { defaultNotifyDays: 3, baseCurrency: 'EUR', sourceTimezone: 'America/New_York' })
    expect(preview.summary.skippedSubscriptions).toBe(1)
    expect(preview.usedTags).toEqual([])
    expect(preview.subscriptionsPreview[0]).toMatchObject({
      startDate: '2026-04-24', nextRenewalDate: '2026-07-01', billingIntervalCount: 1
    })
  })

  it('accepts year-first Wallos dates, Unix seconds stored as text, and text cycle columns', async () => {
    const preview = await jsonPreview(['2026/04/25', '2026-4-5', '86400'].map(date => ({
      Name: 'One', Price: 'USD 1', 'Next Payment': date, 'Payment Cycle': 'Monthly'
    })), 'UTC')
    expect(preview.subscriptionsPreview.map(row => row.startDate)).toEqual(['2026-04-25', '2026-04-05', '1970-01-02'])
    const sqlite = await previewWallosImportFromBase64ForTest({
      filename: 'wallos.db', contentType: 'application/octet-stream',
      base64: await createWallosFixtureBase64(`
        DROP TABLE cycles;
        CREATE TABLE cycles (id INTEGER PRIMARY KEY, days TEXT NOT NULL);
        INSERT INTO cycles VALUES (1,'7'),(2,'365');
        UPDATE subscriptions SET frequency = 2 WHERE id = 10;
      `)
    })
    expect(sqlite.subscriptionsPreview[0]).toMatchObject({ billingIntervalCount: 2, billingIntervalUnit: 'week' })
  })

  it('preserves explicit currency codes, decimal commas and valid digit groups', async () => {
    const entries = [
      ['12,99 €', 12.99, 'EUR'], ['1.234,56 EUR', 1234.56, 'EUR'], ['USD 1,234.56', 1234.56, 'USD'],
      ['JPY ¥1,000', 1000, 'JPY'], ['49.90 HKD', 49.9, 'HKD'], ['HK$99', 99, 'HKD'],
      ['CAD $9.95', 9.95, 'CAD'], ['1 234,56 GBP', 1234.56, 'GBP'], ['1,234,567', 1234567, 'HKD'],
      ['CNY 0,125', 0.125, 'CNY'], [12.5, 12.5, 'HKD'], [null, 0, 'HKD']
    ]
    const preview = await jsonPreview(entries.map(([Price]) => ({
      Name: 'One', Price, 'Next Payment': '2027-01-01', 'Payment Cycle': 'Monthly'
    })))
    expect(preview.subscriptionsPreview.map(row => [row.amount, row.currency])).toEqual(entries.map(e => e.slice(1)))
    expect(preview.subscriptionsPreview.at(-1)?.warnings.join(' ')).toContain('HKD')
    expect(preview.subscriptionsPreview.at(-2)?.warnings.join(' ')).toContain('HKD')
  })

  it('warns and skips malformed amounts or conflicting and unsupported codes without creating tags', async () => {
    const bad = ['USD 12oops34', '€ 1.2.3', '-3', '10 USD EUR', '10 USDT', 'GBP $20', '1,2,3', 'N/A', ['USD 5']]
    const preview = await jsonPreview(bad.map(Price => ({
      Name: 'Bad', Price, Category: 'Bad', 'Next Payment': '2027-01-01'
    })))
    expect(preview.summary.skippedSubscriptions).toBe(bad.length)
    expect(preview.usedTags).toEqual([])
    expect(preview.warnings).toHaveLength(bad.length)
    expect(preview.warnings.join(' ')).toContain('USDT')
  })

  it('never imports a broken SQLite price, negative amount or unsupported currency', async () => {
    const preview = await previewWallosImportFromBase64ForTest({
      filename: 'wallos.db', contentType: 'application/octet-stream',
      base64: await createWallosFixtureBase64(`
        UPDATE subscriptions SET price = 'broken' WHERE id = 10;
        UPDATE currencies SET code = 'USDT' WHERE id = 1;
        INSERT INTO subscriptions (name, price, currency_id, next_payment) VALUES ('Bad',-2,2,'2027-01-01');
      `)
    })
    expect(preview.summary.skippedSubscriptions).toBe(3)
    expect(preview.subscriptionsPreview).toEqual([])
    expect(preview.warnings.join(' ')).toContain('USDT')
  })

  it('isolates invalid field types and unrepresentable decimal strings from good rows', async () => {
    const valid = { Name: 'OK', 'Next Payment': '2028-05-01', Price: 'EUR 12.34' }
    const invalid = { toString: null }
    const preview = await jsonPreview([
      { ...valid, Price: invalid }, { ...valid, URL: invalid },
      { ...valid, Price: '100000000000000.01 USD' }, valid
    ])
    expect(preview.summary.skippedSubscriptions).toBe(3)
    expect(preview.subscriptionsPreview).toMatchObject([{ amount: 12.34, currency: 'EUR' }])
  })

  it('isolates a non-text SQLite currency from the other subscriptions', async () => {
    const preview = await previewWallosImportFromBase64ForTest({
      filename: 'wallos.db', contentType: 'application/octet-stream',
      base64: await createWallosFixtureBase64("UPDATE currencies SET code = X'555344' WHERE id = 1")
    })
    expect(preview.summary.skippedSubscriptions).toBe(1)
    expect(preview.subscriptionsPreview).toMatchObject([{ currency: 'USD' }])
  })

  it('maps standard billing intervals', () => {
    expect(mapWallosBillingInterval(30, 2)).toMatchObject({
      billingIntervalCount: 2,
      billingIntervalUnit: 'month',
      warning: null
    })

    expect(mapWallosBillingInterval(45, 1)).toMatchObject({
      billingIntervalCount: 45,
      billingIntervalUnit: 'day'
    })
  })

  it('maps status and notify config', () => {
    expect(mapWallosSubscriptionStatus({ inactive: 1, cancellationDate: null, nextPayment: '2026-06-01' })).toBe('paused')
    expect(mapWallosSubscriptionStatus({ inactive: 0, cancellationDate: '2026-04-01', nextPayment: '2026-06-01' })).toBe(
      'cancelled'
    )
    expect(
      resolveWallosEffectiveNextPayment({
        nextPayment: '2025-01-10',
        autoRenew: true,
        billingIntervalCount: 1,
        billingIntervalUnit: 'year',
        today: '2026-04-25T00:00:00.000Z'
      })
    ).toBe('2027-01-10')
    expect(
      mapWallosSubscriptionStatus({
        inactive: 0,
        cancellationDate: null,
        nextPayment: '2025-01-10',
        autoRenew: true,
        billingIntervalCount: 1,
        billingIntervalUnit: 'year',
        today: '2026-04-25T00:00:00.000Z'
      })
    ).toBe('active')
    expect(resolveWallosNotifyDays({ notify: 1, notifyDaysBefore: -1, globalNotifyDays: 3 })).toEqual({
      webhookEnabled: true,
      notifyDaysBefore: 3
    })
    expect(resolveWallosNotifyDays({ notify: 1, notifyDaysBefore: 0, globalNotifyDays: 3 })).toEqual({
      webhookEnabled: true,
      notifyDaysBefore: 3
    })
  })

  it('resolves wallos overdue status against the provided source timezone day boundary', () => {
    expect(
      mapWallosSubscriptionStatus({
        inactive: 0,
        cancellationDate: null,
        nextPayment: '2026-04-24',
        autoRenew: false,
        today: '2026-04-25T06:00:00.000Z',
        sourceTimezone: 'America/Los_Angeles'
      })
    ).toBe('active')

    expect(
      mapWallosSubscriptionStatus({
        inactive: 0,
        cancellationDate: null,
        nextPayment: '2026-04-24',
        autoRenew: false,
        today: '2026-04-25T06:00:00.000Z',
        sourceTimezone: 'Asia/Shanghai'
      })
    ).toBe('expired')
  })

  it('only includes used tags and maps each Wallos category to at most one tag', async () => {
    const preview = await previewWallosImportFromBase64ForTest(
      {
        filename: 'wallos.db',
        contentType: 'application/octet-stream',
        base64: await createWallosFixtureBase64()
      },
      {
        defaultNotifyDays: 3,
        baseCurrency: 'CNY'
      }
    )

    expect(preview.isWallos).toBe(true)
    expect(preview.summary.fileType).toBe('db')
    expect(preview.usedTags.map((item) => item.name)).toEqual(['VPS'])
    expect(preview.usedTags[0]?.sourceId).toBe(2)
    expect(preview.summary.usedTagsTotal).toBe(1)

    const uncategorized = preview.subscriptionsPreview.find((item) => item.name === 'No category sub')
    expect(uncategorized?.tagNames).toEqual([])

    const categorized = preview.subscriptionsPreview.find((item) => item.name === 'Test VPS')
    expect(categorized?.tagNames).toEqual(['VPS'])
    expect(categorized?.tagNames).toHaveLength(1)
    expect(categorized?.autoRenew).toBe(true)
  })

  it('normalizes wallos json preview with wallos semantics and warnings', async () => {
    const preview = await previewWallosImportFromBase64ForTest(
      {
        filename: 'wallos.json',
        contentType: 'application/json',
        base64: Buffer.from(
          JSON.stringify([
            {
              Name: 'Legacy Auto Renew',
              Price: '$10',
              Category: 'Video',
              'Payment Cycle': 'Yearly',
              'Next Payment': '2025-01-10',
              Renewal: 'Automatic',
              URL: 'netflix.com',
              Notes: ''
            }
          ])
        ).toString('base64')
      },
      {
        defaultNotifyDays: 3,
        baseCurrency: 'CNY'
      }
    )

    const item = preview.subscriptionsPreview[0]
    expect(item).toBeDefined()
    expect(item?.nextRenewalDate).toBe('2027-01-10')
    expect(item?.status).toBe('active')
    expect(item?.websiteUrl).toBe('https://netflix.com/')
    expect(item?.warnings).toEqual(
      expect.arrayContaining([
        '价格 "$10" 的币种符号存在歧义，已默认按 USD 导入',
        'Wallos JSON 不包含 start_date，已使用 Next Payment 代填开始日期'
      ])
    )
    expect(preview.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('网址 "netflix.com" 缺少协议')
      ])
    )
  })

  it('uses the provided wallos source timezone when building json preview status', async () => {
    const payload = {
      filename: 'wallos.json',
      contentType: 'application/json',
      base64: Buffer.from(
        JSON.stringify([
          {
            Name: 'Timezone Sensitive',
            Price: '$10',
            Category: 'Video',
            'Payment Cycle': 'Yearly',
            'Next Payment': '2026-04-24',
            Renewal: 'Manual',
            URL: 'example.com',
            Notes: ''
          }
        ])
      ).toString('base64')
    } as const

    const losAngelesPreview = await previewWallosImportFromBase64ForTest(payload, {
      defaultNotifyDays: 3,
      baseCurrency: 'CNY',
      sourceTimezone: 'America/Los_Angeles'
    })
    const shanghaiPreview = await previewWallosImportFromBase64ForTest(payload, {
      defaultNotifyDays: 3,
      baseCurrency: 'CNY',
      sourceTimezone: 'Asia/Shanghai'
    })

    expect(losAngelesPreview.subscriptionsPreview[0]?.status).toBe('active')
    expect(shanghaiPreview.subscriptionsPreview[0]?.status).toBe('expired')
  })
})
