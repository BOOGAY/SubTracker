import type { PrismaClient } from '@prisma/client'
import { DEFAULT_ADVANCE_REMINDER_RULES, DEFAULT_OVERDUE_REMINDER_RULES } from '@subtracker/shared'

export function seedEmptyDatabase(prisma: PrismaClient) {
  return prisma.$transaction(async tx => {
    // Adding new reminder rules to an old database can also override legacy
    // preferences, even when no single row gets overwritten.
    if (await tx.setting.findFirst({ select: { key: true } }) ||
        await tx.tag.findFirst({ select: { id: true } }) ||
        await tx.subscription.findFirst({ select: { id: true } }) ||
        await tx.exchangeRateSnapshot.findFirst({ select: { id: true } }) ||
        await tx.webhookDelivery.findFirst({ select: { id: true } })) return false

    await tx.setting.createMany({ data: [
      { key: 'baseCurrency', valueJson: 'CNY' },
      { key: 'defaultNotifyDays', valueJson: 3 },
      { key: 'defaultAdvanceReminderRules', valueJson: DEFAULT_ADVANCE_REMINDER_RULES },
      { key: 'notifyOnDueDay', valueJson: true },
      { key: 'overdueReminderDays', valueJson: [1, 2, 3] },
      { key: 'defaultOverdueReminderRules', valueJson: DEFAULT_OVERDUE_REMINDER_RULES }
    ] })
    await tx.tag.createMany({ data: [
      { name: '开发工具', color: '#4f46e5', icon: 'code-slash-outline', sortOrder: 1 },
      { name: '影音娱乐', color: '#ef4444', icon: 'film-outline', sortOrder: 2 },
      { name: '效率办公', color: '#10b981', icon: 'briefcase-outline', sortOrder: 3 }
    ] })
    return true
  })
}
