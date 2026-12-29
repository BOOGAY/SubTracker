<template>
  <n-modal
    :show="show"
    preset="card"
    :title="model ? t('subscriptions.form.titleEdit') : t('subscriptions.form.titleCreate')"
    style="width: min(920px, calc(100vw - 24px))"
    @mask-click="close"
    @update:show="handleUpdateShow"
  >
    <n-spin :show="saving" :description="t('subscriptions.form.savingDescription')">
    <n-form :model="form" label-placement="top">
      <div class="name-logo-row">
        <n-form-item :label="t('common.labels.name')" class="name-logo-row__name" :validation-status="validationStatusOf('name')" :feedback="formErrors.name">
          <n-input v-model:value="form.name" :placeholder="t('subscriptions.form.namePlaceholder')" />
        </n-form-item>

        <div class="logo-dock">
          <div class="logo-dock__row">
            <div class="logo-dock__preview-wrap">
              <button type="button" class="logo-dock__preview" @click="pickLogoFile">
                <img v-if="resolvedLogoUrl" :src="resolvedLogoUrl" alt="logo" class="logo-dock__image" />
                <div v-else class="logo-dock__placeholder">
                  <span>{{ form.name.trim() ? t('subscriptions.form.logo.upload') : t('subscriptions.form.logo.placeholder') }}</span>
                </div>
              </button>

              <button v-if="form.logoUrl" type="button" class="logo-dock__clear" @click.stop="clearLogo">
                <n-icon :component="CloseOutline" />
              </button>
            </div>

            <n-button circle tertiary type="primary" @click.stop="openLogoPanel">
              <template #icon>
                <n-icon :component="SearchOutline" />
              </template>
            </n-button>
          </div>

          <input ref="logoFileInputRef" type="file" accept="image/*" class="hidden-input" @change="handleLogoFileChange" />

          <div v-if="showLogoPanel" class="logo-panel">
            <div class="logo-panel__header">
              <span>{{ t('subscriptions.form.logo.panelTitle') }}</span>
              <button type="button" class="logo-panel__close" @click="closeLogoPanel">
                <n-icon :component="CloseOutline" />
              </button>
            </div>

            <n-tabs v-model:value="logoPanelTab" type="segment" animated class="logo-panel__tabs">
              <n-tab-pane :name="LOGO_TAB_WEB" :tab="t('subscriptions.form.logo.webTab', { count: logoCandidates.length })">
                <div v-if="searchingLogoCandidates" class="logo-panel__state">
                  <n-spin size="small" />
                  <span>{{ t('subscriptions.form.logo.searching') }}</span>
                </div>

                <div v-else-if="logoCandidates.length" class="logo-panel__list">
                  <button
                    v-for="item in logoCandidates"
                    :key="`${item.source}-${item.logoUrl}`"
                    type="button"
                    class="logo-panel__item"
                    @click="applyLogo(item)"
                  >
                    <img :src="item.logoUrl" :alt="item.label" class="logo-panel__item-image" />
                    <span class="logo-panel__item-label">{{ item.label }}</span>
                    <span class="logo-panel__item-meta">
                      {{ formatLogoSource(item.source) }}
                      <template v-if="item.width && item.height"> · {{ item.width }}×{{ item.height }}</template>
                    </span>
                  </button>
                </div>

                <n-empty v-else :description="t('subscriptions.form.logo.noSearchResults')" size="small" class="logo-panel__empty" />
              </n-tab-pane>

              <n-tab-pane :name="LOGO_TAB_LIBRARY" :tab="t('subscriptions.form.logo.libraryTab', { count: filteredLocalLogoLibrary.length })">
                <n-input
                  v-model:value="localLogoSearchQuery"
                  clearable
                  class="logo-panel__search"
                  :placeholder="t('subscriptions.form.logo.localSearchPlaceholder')"
                />

                <div v-if="loadingLocalLogoLibrary" class="logo-panel__state">
                  <n-spin size="small" />
                  <span>{{ t('subscriptions.form.logo.loadingLocal') }}</span>
                </div>

                <div v-else-if="localLogoLibrary.length && filteredLocalLogoLibrary.length" class="logo-panel__list">
                  <div v-for="item in filteredLocalLogoLibrary" :key="item.logoUrl" class="logo-panel__item-wrap">
                    <button
                      v-if="(item.usageCount ?? 0) === 0 && item.filename"
                      type="button"
                      class="logo-panel__delete"
                      @click.stop="deleteLocalLogo(item)"
                    >
                      <n-icon :component="CloseOutline" />
                    </button>

                    <button type="button" class="logo-panel__item" @click="applyLocalLogoCandidate(item)">
                      <img :src="resolveLogoUrl(item.logoUrl)" :alt="item.label" class="logo-panel__item-image" />
                      <span class="logo-panel__item-label">{{ item.label }}</span>
                      <span class="logo-panel__item-meta">
                        {{ formatLogoSource(item.source) }}
                        <template v-if="item.usageCount !== undefined"> · {{ t('subscriptions.form.logo.usedCount', { count: item.usageCount }) }}</template>
                      </span>
                      <span v-if="item.relatedSubscriptionNames?.length" class="logo-panel__item-related">
                        {{ item.relatedSubscriptionNames.join(' / ') }}
                      </span>
                    </button>
                  </div>
                </div>

                <n-empty
                  v-else
                  :description="localLogoLibrary.length ? t('subscriptions.form.logo.noLocalMatches') : t('subscriptions.form.logo.noLocalResults')"
                  size="small"
                  class="logo-panel__empty"
                />
              </n-tab-pane>
            </n-tabs>
          </div>
        </div>
      </div>

      <n-grid :cols="layoutCols" :x-gap="16" :y-gap="8">
        <n-grid-item>
          <n-form-item :label="t('common.labels.tags')">
            <n-select v-model:value="form.tagIds" :options="tagOptions" multiple filterable clearable :placeholder="t('subscriptions.form.tagPlaceholder')" />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item :label="t('subscriptions.form.websiteLabel')" :validation-status="validationStatusOf('websiteUrl')" :feedback="formErrors.websiteUrl">
            <n-input v-model:value="form.websiteUrl" placeholder="https://example.com" @blur="handleWebsiteUrlBlur" />
          </n-form-item>
        </n-grid-item>
      </n-grid>

      <n-form-item :label="t('common.labels.description')" :validation-status="validationStatusOf('description')" :feedback="formErrors.description">
        <n-input
          v-model:value="form.description"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :maxlength="500"
          :placeholder="t('subscriptions.form.descriptionPlaceholder')"
        />
      </n-form-item>

      <n-grid :cols="moneyCols" :x-gap="16" :y-gap="8">
        <n-grid-item>
          <n-form-item :label="t('common.labels.amount')" :validation-status="validationStatusOf('amount')" :feedback="formErrors.amount">
            <n-input-number v-model:value="form.amount" :min="0" :precision="2" style="width: 100%" :placeholder="t('subscriptions.form.amountPlaceholder')" />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item :label="t('common.labels.currency')" :validation-status="validationStatusOf('currency')" :feedback="formErrors.currency">
            <n-select v-model:value="form.currency" :options="currencyOptions" filterable :placeholder="t('subscriptions.form.currencyPlaceholder')" />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item :label="t('common.labels.frequency')" :validation-status="validationStatusOf('billingIntervalCount')" :feedback="formErrors.billingIntervalCount">
            <n-select
              v-model:value="form.billingIntervalCount"
              filterable
              tag
              :options="frequencyOptions"
              :placeholder="t('subscriptions.form.frequencyPlaceholder')"
              :on-create="handleCreateFrequencyOption"
            />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item :label="t('common.labels.unit')" :validation-status="validationStatusOf('billingIntervalUnit')" :feedback="formErrors.billingIntervalUnit">
            <n-select v-model:value="form.billingIntervalUnit" :options="intervalOptions" :placeholder="t('subscriptions.form.unitPlaceholder')" />
          </n-form-item>
        </n-grid-item>
      </n-grid>

      <n-grid :cols="dateCols" :x-gap="16" :y-gap="8">
        <n-grid-item>
          <n-form-item :label="t('common.labels.startDate')" :validation-status="validationStatusOf('startDateTs')" :feedback="formErrors.startDateTs">
            <n-date-picker
              v-model:value="form.startDateTs"
              type="date"
              style="width: 100%"
              clearable
              @update:value="handleStartDateUpdate"
            />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item :validation-status="validationStatusOf('nextRenewalDateTs')" :feedback="formErrors.nextRenewalDateTs">
            <template #label>
              <span class="label-with-action">
                <span>{{ t('subscriptions.form.nextRenewalLabel') }}</span>
                <n-tooltip trigger="hover">
                  <template #trigger>
                    <n-button
                      quaternary
                      circle
                      size="tiny"
                      type="primary"
                      :disabled="!canCalculateNextRenewal"
                      @click.stop="handleRecalculateNextRenewal"
                    >
                      <template #icon>
                        <n-icon :component="ColorWandOutline" />
                      </template>
                    </n-button>
                  </template>
                  <span>{{ t('subscriptions.form.recalculateNextRenewal') }}</span>
                </n-tooltip>
              </span>
            </template>
            <n-date-picker
              v-model:value="form.nextRenewalDateTs"
              type="date"
              style="width: 100%"
              clearable
              @update:value="handleNextRenewalDateUpdate"
            />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item>
            <template #label>
              <span class="label-with-tip">
                <span>{{ t('settings.labels.advanceReminderRules') }}</span>
                <n-tooltip trigger="hover">
                  <template #trigger>
                    <n-icon class="label-with-tip__icon" :component="helpCircleOutline" />
                  </template>
                  <span>{{ t('settings.helps.advanceReminderRules') }}</span>
                </n-tooltip>
              </span>
            </template>
            <n-input v-model:value="form.advanceReminderRules" :placeholder="t('subscriptions.form.advanceReminderRulesPlaceholder')" />
          </n-form-item>
        </n-grid-item>
        <n-grid-item>
          <n-form-item>
            <template #label>
              <span class="label-with-tip">
                <span>{{ t('settings.labels.overdueReminderRules') }}</span>
                <n-tooltip trigger="hover">
                  <template #trigger>
                    <n-icon class="label-with-tip__icon" :component="helpCircleOutline" />
                  </template>
                  <span>{{ t('settings.helps.overdueReminderRules') }}</span>
                </n-tooltip>
              </span>
            </template>
            <n-input v-model:value="form.overdueReminderRules" :placeholder="t('subscriptions.form.overdueReminderRulesPlaceholder')" />
          </n-form-item>
        </n-grid-item>
      </n-grid>

      <reminder-rules-preview
        ref="subscriptionReminderPreviewRef"
        class="subscription-reminder-preview"
        :advance-value="form.advanceReminderRules"
        :overdue-value="form.overdueReminderRules"
        :default-advance-value="props.defaultAdvanceReminderRules"
        :default-overdue-value="props.defaultOverdueReminderRules"
        :show-button="false"
        @visibility-change="subscriptionReminderPreviewVisible = $event"
      />

      <section ref="planSection" class="notification-plans">
        <div class="notification-plans__header">
          <div>
            <div class="notification-plans__title">
              {{ t('subscriptions.form.notificationPlansTitle') }}
              <span class="notification-plans__count">{{ form.notificationPlans.length }} / {{ limits.count }}</span>
            </div>
            <div class="notification-plans__hint">{{ t('subscriptions.form.notificationPlansHint') }}</div>
          </div>
          <n-button size="small" type="primary" secondary :disabled="form.notificationPlans.length >= limits.count" @click="addNotificationPlan">
            {{ t('subscriptions.form.addNotificationPlan') }}
          </n-button>
        </div>

        <div v-if="planError?.index === -1" role="alert" tabindex="-1">
          <n-text type="error">{{ planError.message }}</n-text>
        </div>
        <div v-if="form.notificationPlans.length" class="notification-plans__list">
          <div v-for="(plan, index) in form.notificationPlans" :key="plan.localId" class="notification-plan-card">
            <div class="notification-plan-card__header">
              <span>{{ t('subscriptions.form.notificationPlanNumber', { number: index + 1 }) }}</span>
              <n-button text type="error" size="small" @click="removeNotificationPlan(index)">
                {{ t('common.actions.delete') }}
              </n-button>
            </div>

            <div v-if="planError?.index === index" class="notification-plan-card__error" role="alert" tabindex="-1">
              <n-text type="error">{{ planError.message }}</n-text>
            </div>
            <n-grid :cols="layoutCols" :x-gap="16" :y-gap="8">
              <n-grid-item>
                <n-form-item :label="t('subscriptions.form.notificationPlanName')">
                  <n-input v-model:value="plan.name" :placeholder="t('subscriptions.form.notificationPlanNamePlaceholder')" />
                </n-form-item>
              </n-grid-item>
              <n-grid-item>
                <n-form-item :label="t('subscriptions.form.notificationPlanNextDate')">
                  <n-date-picker v-model:value="plan.nextDateTs" type="date" style="width: 100%" />
                </n-form-item>
              </n-grid-item>
            </n-grid>

            <n-grid :cols="moneyCols" :x-gap="16" :y-gap="8">
              <n-grid-item>
                <n-form-item :label="t('common.labels.amount')">
                  <n-input-number v-model:value="plan.amount" :min="0" :precision="2" style="width: 100%" />
                </n-form-item>
              </n-grid-item>
              <n-grid-item>
                <n-form-item :label="t('common.labels.currency')">
                  <n-select v-model:value="plan.currency" :options="currencyOptions" filterable />
                </n-form-item>
              </n-grid-item>
              <n-grid-item>
                <n-form-item :label="t('subscriptions.form.notificationPlanInterval')">
                  <n-input-number v-model:value="plan.intervalCount" :min="1" :precision="0" style="width: 100%" />
                </n-form-item>
              </n-grid-item>
              <n-grid-item>
                <n-form-item :label="t('common.labels.unit')">
                  <n-select v-model:value="plan.intervalUnit" :options="intervalOptions" />
                </n-form-item>
              </n-grid-item>
            </n-grid>

            <n-grid :cols="layoutCols" :x-gap="16" :y-gap="8">
              <n-grid-item>
                <n-form-item :label="t('subscriptions.form.notificationPlanTime')">
                  <n-input v-model:value="plan.notifyTime" placeholder="09:30" />
                </n-form-item>
              </n-grid-item>
              <n-grid-item>
                <n-space class="notification-plan-card__switches" align="center">
                  <n-switch v-model:value="plan.enabled" />
                  <span>{{ t('subscriptions.form.notificationPlanEnabled') }}</span>
                  <n-switch v-model:value="plan.autoAdvance" />
                  <span>{{ t('subscriptions.form.notificationPlanAutoAdvance') }}</span>
                </n-space>
              </n-grid-item>
            </n-grid>

            <n-form-item :label="t('subscriptions.form.notificationPlanTitleTemplate')">
              <n-input v-model:value="plan.titleTemplate" :placeholder="`${t('subscriptions.form.notificationPlanTitlePlaceholder')} ${notificationPlanTitleExample}`" />
            </n-form-item>
            <n-form-item :label="t('subscriptions.form.notificationPlanBodyTemplate')">
              <n-input
                v-model:value="plan.bodyTemplate"
                type="textarea"
                :autosize="{ minRows: 3, maxRows: 8 }"
                :placeholder="`${t('subscriptions.form.notificationPlanBodyPlaceholder')} ${notificationPlanBodyVariables}`"
              />
            </n-form-item>
            <n-input v-model:value="plan.notes" :placeholder="t('subscriptions.form.notificationPlanNotesPlaceholder')" />
            <div class="notification-plan-card__variables">
              {{ t('subscriptions.form.notificationPlanVariables') }} {{ notificationPlanVariables }}
            </div>
          </div>
        </div>
        <div v-else class="notification-plans__empty">{{ t('subscriptions.form.notificationPlansEmpty') }}</div>
      </section>

      <n-form-item :label="t('common.labels.notes')" :validation-status="validationStatusOf('notes')" :feedback="formErrors.notes">
        <n-input
          v-model:value="form.notes"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :maxlength="1000"
          :placeholder="t('subscriptions.form.notesPlaceholder')"
        />
      </n-form-item>

      <div class="form-footer">
        <n-space class="form-footer__toggles" wrap>
          <n-switch v-model:value="form.webhookEnabled" />
          <span>{{ t('subscriptions.form.notificationEnabledLabel') }}</span>
          <n-switch v-model:value="form.autoRenew" />
          <span>{{ t('common.labels.autoRenew') }}</span>
        </n-space>
        <n-space class="form-footer__actions" wrap justify="end">
          <n-button :disabled="saving" @click="showAiModal = true">{{ t('subscriptions.form.actions.aiRecognize') }}</n-button>
          <n-button
            :disabled="saving"
            :type="subscriptionReminderPreviewVisible ? 'primary' : 'default'"
            :secondary="subscriptionReminderPreviewVisible"
            @click="previewSubscriptionReminderRules"
          >
            {{ subscriptionReminderPreviewVisible ? t('subscriptions.form.actions.collapseReminderPreview') : t('subscriptions.form.actions.previewReminderRules') }}
          </n-button>
          <n-button v-if="applyingLogo" @click="cancelLogoSelection">{{ t('subscriptions.form.logo.cancelSelection') }}</n-button>
          <n-button :disabled="saving" @click="handleReset">{{ t('common.actions.reset') }}</n-button>
          <n-button :disabled="saving" @click="close">{{ t('common.actions.cancel') }}</n-button>
          <n-button type="primary" :loading="saving || applyingLogo" :disabled="saving || applyingLogo" @click="submit">{{ t('common.actions.save') }}</n-button>
        </n-space>
      </div>
    </n-form>
    </n-spin>

    <subscription-ai-modal :show="showAiModal" @close="showAiModal = false" @apply="applyAiResult" />
  </n-modal>
</template>

<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue'
import { NOTIFICATION_PLAN_LIMITS as limits } from '@subtracker/shared'
import { useWindowSize } from '@vueuse/core'
import {
  NButton,
  NDatePicker,
  NEmpty,
  NForm,
  NFormItem,
  NGrid,
  NGridItem,
  NIcon,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSpace,
  NSpin,
  NSwitch,
  NTabPane,
  NTabs,
  NText,
  NTooltip
} from 'naive-ui'
import { CloseOutline, ColorWandOutline, HelpCircleOutline, SearchOutline } from '@vicons/ionicons5'
import { t } from '@/locales'
import { api } from '@/composables/api'
import { useSettingsQuery } from '@/composables/settings-query'
import ReminderRulesPreview from '@/components/ReminderRulesPreview.vue'
import SubscriptionAiModal from '@/components/SubscriptionAiModal.vue'
import { buildCurrencyOptions } from '@/utils/currency'
import { resolveLogoUrl } from '@/utils/logo'
import { businessDateToPickerTs, currentBusinessDatePickerTs, pickerTsToDateString } from '@/utils/timezone'
import {
  buildFrequencyOptions,
  calculateNextRenewalDateTs,
  canRecalculateNextRenewal,
  parseFrequencyOptionCreateInput,
  type SubscriptionFormErrors,
  validateSubscriptionForm
} from '@/utils/subscription-form'
import { useLocalizedMessage } from '@/utils/localized-message'
import { filterLocalLogoLibrary } from '@/utils/logo-library'
import type { AiRecognitionResult, LogoSearchResult, Subscription, Tag } from '@/types/api'
import {
  editPlan, refreshPlanDates, validatePlans, snapshotPlans, type NotificationPlanForm
} from '@/utils/notification-plan-form'

const LOGO_TAB_WEB = 'web'
const LOGO_TAB_LIBRARY = 'library'
const notificationPlanTitleExample = '{{plan.name}}: {{subscription.name}}'
const notificationPlanBodyVariables = '{{subscription.name}}, {{plan.name}}, {{plan.amountWithCurrency}}, {{plan.nextDate}}, {{plan.notes}}'
const notificationPlanVariables = '{{subscription.name}} {{subscription.amountWithCurrency}} {{plan.name}} {{plan.amountWithCurrency}} {{plan.nextDate}} {{plan.intervalCount}} {{plan.intervalUnit}} {{plan.notes}}'

const props = defineProps<{
  show: boolean
  model?: Subscription | null
  saving?: boolean
  tags: Tag[]
  currencies?: string[]
  defaultAdvanceReminderRules?: string
  defaultOverdueReminderRules?: string
}>()

const emit = defineEmits<{
  close: []
  submit: [payload: Record<string, unknown>, editingId?: string]
}>()

const { width } = useWindowSize()
const { data: settings } = useSettingsQuery()
const message = useLocalizedMessage()
const helpCircleOutline = HelpCircleOutline
const subscriptionReminderPreviewRef = ref<InstanceType<typeof ReminderRulesPreview> | null>(null)
const subscriptionReminderPreviewVisible = ref(false)
const showAiModal = ref(false)
const showLogoPanel = ref(false)
const logoPanelTab = ref<string>(LOGO_TAB_WEB)
const searchingLogoCandidates = ref(false)
const loadingLocalLogoLibrary = ref(false)
const logoCandidates = ref<LogoSearchResult[]>([])
const localLogoLibrary = ref<LogoSearchResult[]>([])
const localLogoSearchQuery = ref('')
const logoFileInputRef = ref<HTMLInputElement | null>(null)
const applyingLogo = ref(false)
// A panel can close while its selected image is still being imported.
// The panel, selection and library therefore have independent lifetimes.
let draftVersion = 0
let panelVersion = 0
let selectionVersion = 0
let libraryVersion = 0
onScopeDispose(resetLogoPanel)
const formErrors = reactive<SubscriptionFormErrors>({})
const dateFieldMode = ref<'default' | 'model' | 'manual'>('default')

let expectedNotificationPlans: ReturnType<typeof snapshotPlans>

const layoutCols = computed(() => (width.value < 700 ? 1 : 2))
const moneyCols = computed(() => (width.value < 900 ? 2 : 4))
const dateCols = computed(() => (width.value < 900 ? 1 : 2))

const intervalOptions = computed(() => [
  { label: t('common.units.day'), value: 'day' },
  { label: t('common.units.week'), value: 'week' },
  { label: t('common.units.month'), value: 'month' },
  { label: t('common.units.quarter'), value: 'quarter' },
  { label: t('common.units.year'), value: 'year' }
])

const frequencyOptions = computed(() => buildFrequencyOptions(form.billingIntervalCount))

const tagOptions = computed(() =>
  props.tags.map((item) => ({
    label: item.name,
    value: item.id
  }))
)

const currencyOptions = computed(() =>
  buildCurrencyOptions(props.currencies?.length ? props.currencies : ['CNY', 'USD', 'EUR', 'GBP', 'JPY', 'HKD'])
)

const filteredLocalLogoLibrary = computed(() =>
  filterLocalLogoLibrary(localLogoLibrary.value, localLogoSearchQuery.value)
)

const form = reactive({
  name: '',
  tagIds: [] as string[],
  description: '',
  amount: null as number | null,
  currency: 'CNY',
  billingIntervalCount: 1,
  billingIntervalUnit: 'month' as Subscription['billingIntervalUnit'] | '',
  autoRenew: false,
  startDateTs: currentBusinessDatePickerTs(settings.value?.timezone) as number | null,
  nextRenewalDateTs: calculateNextRenewalDateTs(currentBusinessDatePickerTs(settings.value?.timezone), 1, 'month') as number | null,
  advanceReminderRules: '',
  overdueReminderRules: '',
  webhookEnabled: true,
  notes: '',
  websiteUrl: '',
  logoUrl: '',
  logoSource: '',
  notificationPlans: [] as NotificationPlanForm[]
})

const planSection = ref<HTMLElement | null>(null)
const showPlanErrors = ref(false)
const checkedPlans = computed(() => validatePlans(form.notificationPlans))
const planError = computed(() => {
  if (!showPlanErrors.value || checkedPlans.value.success) return null
  const issue = checkedPlans.value.error.issues[0]
  const [index, field] = issue.path
  if (typeof index !== 'number') {
    return { index: -1, message: t('subscriptions.form.notificationPlanLimit', { count: limits.count }) }
  }
  const labels: Record<string, string> = {
    name: 'subscriptions.form.notificationPlanName', amount: 'common.labels.amount', currency: 'common.labels.currency',
    intervalCount: 'subscriptions.form.notificationPlanInterval', intervalUnit: 'common.labels.unit',
    nextDate: 'subscriptions.form.notificationPlanNextDate', notifyTime: 'subscriptions.form.notificationPlanTimeFormat',
    titleTemplate: 'subscriptions.form.notificationPlanTitleTemplate', bodyTemplate: 'subscriptions.form.notificationPlanBodyTemplate',
    notes: 'common.labels.notes'
  }
  const label = t(labels[String(field)] ?? 'subscriptions.form.notificationPlansTitle')
  if (issue.code === 'too_big') {
    const key = issue.type === 'string' ? 'notificationPlanLengthError' : 'notificationPlanRangeError'
    return { index, message: t('subscriptions.form.' + key, { number: index + 1, field: label, limit: issue.maximum }) }
  }
  return { index, message: t('subscriptions.form.notificationPlanFieldError', { number: index + 1, field: label }) }
})

const canCalculateNextRenewal = computed(() =>
  canRecalculateNextRenewal({
    startDateTs: form.startDateTs,
    billingIntervalCount: Number(form.billingIntervalCount),
    billingIntervalUnit: form.billingIntervalUnit as Subscription['billingIntervalUnit'] | ''
  })
)

const resolvedLogoUrl = computed(() => (form.logoUrl ? resolveLogoUrl(form.logoUrl) : ''))

watch(
  () => props.model,
  (model) => {
    if (!model) {
      resetForm()
      return
    }
    hydrateFromModel(model)
  },
  { immediate: true }
)

watch(
  () => props.show,
  (value) => {
    if (!value) {
      if (props.model) resetLogoPanel()
      else resetForm()
      return
    }

    if (dateFieldMode.value === 'default') {
      applyDefaultDateValues()
    } else if (dateFieldMode.value === 'model' && props.model) {
      applyModelDateValues(props.model)
    }
  }
)

watch(
  () => settings.value?.timezone,
  (timezone, previousTimezone) => {
    if (!timezone || !props.show) return

    refreshPlanDates(form.notificationPlans, props.model?.notificationPlans ?? [], timezone, previousTimezone)

    if (dateFieldMode.value === 'default') {
      applyDefaultDateValues(timezone)
      return
    }

    if (dateFieldMode.value === 'model' && props.model) {
      applyModelDateValues(props.model, timezone)
      return
    }

    if (form.startDateTs !== null) {
      form.startDateTs = businessDateToPickerTs(pickerTsToDateString(form.startDateTs), timezone)
    }

    if (form.nextRenewalDateTs !== null) {
      form.nextRenewalDateTs = businessDateToPickerTs(pickerTsToDateString(form.nextRenewalDateTs), timezone)
    }
  }
)

function applyDefaultDateValues(timezone = settings.value?.timezone) {
  form.startDateTs = currentBusinessDatePickerTs(timezone)
  form.nextRenewalDateTs = calculateNextRenewalDateTs(form.startDateTs, 1, 'month')
}

function applyModelDateValues(model: Subscription, timezone = settings.value?.timezone) {
  form.startDateTs = businessDateToPickerTs(model.startDate, timezone)
  form.nextRenewalDateTs = businessDateToPickerTs(model.nextRenewalDate, timezone)
}

function resetForm() {
  expectedNotificationPlans = undefined
  form.name = ''
  form.tagIds = []
  form.description = ''
  form.amount = null
  form.currency = 'CNY'
  form.billingIntervalCount = 1
  form.billingIntervalUnit = 'month'
  form.autoRenew = false
  dateFieldMode.value = 'default'
  applyDefaultDateValues()
  form.advanceReminderRules = ''
  form.overdueReminderRules = ''
  form.webhookEnabled = true
  form.notes = ''
  form.websiteUrl = ''
  form.logoUrl = ''
  form.logoSource = ''
  form.notificationPlans = []
  resetLogoPanel()
  clearFormErrors()
}

function hydrateFromModel(model: Subscription) {
  form.name = model.name
  form.tagIds = model.tags?.map((item) => item.id) ?? []
  form.description = model.description
  form.amount = model.amount
  form.currency = model.currency
  form.billingIntervalCount = model.billingIntervalCount
  form.billingIntervalUnit = model.billingIntervalUnit
  form.autoRenew = model.autoRenew ?? false
  dateFieldMode.value = 'model'
  applyModelDateValues(model)
  form.advanceReminderRules = model.advanceReminderRules ?? ''
  form.overdueReminderRules = model.overdueReminderRules ?? ''
  form.webhookEnabled = model.webhookEnabled
  form.notes = model.notes
  form.websiteUrl = model.websiteUrl ?? ''
  form.logoUrl = model.logoUrl ?? ''
  form.logoSource = model.logoSource ?? ''
  const plans = model.notificationPlans ?? []
  expectedNotificationPlans = snapshotPlans(plans)
  form.notificationPlans = plans.map((plan, index) => editPlan(plan, index, settings.value?.timezone))
  resetLogoPanel()
  clearFormErrors()
}

function addNotificationPlan() {
  if (form.notificationPlans.length >= limits.count) return
  form.notificationPlans.push({
    localId: `plan-${Date.now()}-${form.notificationPlans.length}`,
    name: '',
    amount: Number(form.amount ?? 0),
    currency: form.currency,
    intervalCount: 1,
    intervalUnit: 'month',
    nextDateTs: form.nextRenewalDateTs ?? currentBusinessDatePickerTs(settings.value?.timezone),
    enabled: true,
    autoAdvance: true,
    notifyTime: '09:30',
    titleTemplate: '',
    bodyTemplate: '',
    notes: ''
  })
}

function removeNotificationPlan(index: number) {
  form.notificationPlans.splice(index, 1)
}

function handleReset() {
  if (props.model) {
    hydrateFromModel(props.model)
    message.success(t('subscriptions.messages.resetToCurrent'))
    return
  }

  resetForm()
  message.success(t('subscriptions.messages.resetForm'))
}

function resetLogoPanel() {
  draftVersion++
  libraryVersion++
  loadingLocalLogoLibrary.value = false
  localLogoLibrary.value = []
  localLogoSearchQuery.value = ''
  cancelLogoSelection()
  closeLogoPanel()
}

function closeLogoPanel() {
  panelVersion++
  showLogoPanel.value = false
  searchingLogoCandidates.value = false
  logoCandidates.value = []
}

function cancelLogoSelection() {
  selectionVersion++
  applyingLogo.value = false
}

async function openLogoPanel() {
  const panel = ++panelVersion
  searchingLogoCandidates.value = false
  showLogoPanel.value = true
  logoCandidates.value = []
  localLogoSearchQuery.value = ''
  await loadLocalLogoLibrary()
  if (panel !== panelVersion) return

  if (!form.name.trim() && !form.websiteUrl.trim()) {
    logoPanelTab.value = LOGO_TAB_LIBRARY
    message.info(t('subscriptions.messages.localLogoFirst'))
    return
  }

  logoPanelTab.value = LOGO_TAB_WEB
  searchingLogoCandidates.value = true
  try {
    const candidates = await api.searchSubscriptionLogos({
      name: form.name.trim() || 'subscription',
      websiteUrl: form.websiteUrl.trim() || undefined,
      tagName: props.tags.find((item) => item.id === form.tagIds[0])?.name
    })
    if (panel !== panelVersion) return
    logoCandidates.value = candidates
    if (!candidates.length) message.warning(t('subscriptions.messages.logoSearchEmpty'))
  } catch (error) {
    if (panel !== panelVersion) return
    message.error(error instanceof Error ? error.message : t('subscriptions.messages.logoSearchFailed'))
  } finally {
    if (panel === panelVersion) searchingLogoCandidates.value = false
  }
}

async function loadLocalLogoLibrary() {
  if (loadingLocalLogoLibrary.value || localLogoLibrary.value.length > 0) return
  const version = ++libraryVersion
  loadingLocalLogoLibrary.value = true
  try {
    const library = await api.getSubscriptionLogoLibrary()
    if (version === libraryVersion) localLogoLibrary.value = library
  } catch (error) {
    if (version !== libraryVersion || !showLogoPanel.value) return
    message.error(error instanceof Error ? error.message : t('subscriptions.messages.localLogoLoadFailed'))
  } finally {
    if (version === libraryVersion) loadingLocalLogoLibrary.value = false
  }
}

function pickLogoFile() {
  logoFileInputRef.value?.click()
}

async function applyLogo(choice: File | LogoSearchResult) {
  const version = ++selectionVersion
  const panel = panelVersion
  const name = form.name
  const website = form.websiteUrl
  const upload = choice instanceof File
  applyingLogo.value = true
  try {
    let result: { logoUrl: string; logoSource: string }
    if (upload) {
      const base64 = await readFileAsBase64(choice)
      if (version !== selectionVersion) return
      result = await api.uploadSubscriptionLogo({ filename: choice.name, contentType: choice.type, base64 })
    } else {
      result = await api.importSubscriptionLogo({ logoUrl: choice.logoUrl, source: choice.source })
    }
    if (version !== selectionVersion) return
    form.logoUrl = result.logoUrl
    form.logoSource = result.logoSource
    if (!upload && choice.websiteUrl && !website && !form.websiteUrl && name === form.name) {
      form.websiteUrl = choice.websiteUrl
    }
    if (panel === panelVersion) closeLogoPanel()
    // Reload usage counts on next open instead of blocking the selection.
    libraryVersion++
    loadingLocalLogoLibrary.value = false
    localLogoLibrary.value = []
    if (showLogoPanel.value) void loadLocalLogoLibrary()
    message.success(t(upload ? 'subscriptions.messages.logoUploadSuccess' : 'subscriptions.messages.logoSavedAndApplied'))
  } catch (error) {
    if (version !== selectionVersion) return
    message.error(error instanceof Error ? error.message :
      t(upload ? 'subscriptions.messages.logoUploadFailed' : 'subscriptions.messages.logoImportFailed'))
  } finally {
    if (version === selectionVersion) applyingLogo.value = false
  }
}

function applyLocalLogoCandidate(item: LogoSearchResult) {
  cancelLogoSelection()
  form.logoUrl = item.logoUrl
  form.logoSource = item.source
  closeLogoPanel()
  message.success(t('subscriptions.messages.logoReused'))
}

async function deleteLocalLogo(item: LogoSearchResult) {
  if (!item.filename) return
  const draft = draftVersion
  try {
    await api.deleteSubscriptionLogoFromLibrary(item.filename)
    if (draft !== draftVersion) return
    localLogoLibrary.value = localLogoLibrary.value.filter((entry) => entry.logoUrl !== item.logoUrl)
    if (form.logoUrl === item.logoUrl) {
      form.logoUrl = ''
      form.logoSource = ''
    }
    message.success(t('subscriptions.messages.localLogoDeleted'))
  } catch (error) {
    if (draft !== draftVersion) return
    message.error(error instanceof Error ? error.message : t('subscriptions.messages.logoDeleteFailed'))
  }
}

function handleLogoFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  void applyLogo(file)
}

function clearLogo() {
  cancelLogoSelection()
  form.logoUrl = ''
  form.logoSource = ''
}

function handleCreateFrequencyOption(input: string) {
  const created = parseFrequencyOptionCreateInput(input)
  if (!created) {
    message.warning(t('subscriptions.messages.invalidCustomFrequency'))
    return {
      label: `${Number(form.billingIntervalCount) || 1}`,
      value: Number(form.billingIntervalCount) || 1
    }
  }

  return created
}

function applyAiResult(result: AiRecognitionResult) {
  if (result.name) form.name = result.name
  if (result.description) form.description = result.description
  if (result.amount !== undefined) form.amount = result.amount
  if (result.currency) form.currency = result.currency
  if (result.billingIntervalCount) form.billingIntervalCount = result.billingIntervalCount
  if (result.billingIntervalUnit) form.billingIntervalUnit = result.billingIntervalUnit
  if (result.startDate) {
    form.startDateTs = businessDateToPickerTs(result.startDate, settings.value?.timezone)
    dateFieldMode.value = 'manual'
  }
  if (result.nextRenewalDate) {
    form.nextRenewalDateTs = businessDateToPickerTs(result.nextRenewalDate, settings.value?.timezone)
    dateFieldMode.value = 'manual'
  }
  if (result.websiteUrl) form.websiteUrl = result.websiteUrl
  if (result.notes) form.notes = result.notes
}

function clearFormErrors() {
  showPlanErrors.value = false
  Object.keys(formErrors).forEach((key) => {
    delete formErrors[key as keyof SubscriptionFormErrors]
  })
}

function setFieldError(field: keyof SubscriptionFormErrors, feedback: string | undefined) {
  if (feedback) {
    formErrors[field] = feedback
    return
  }

  delete formErrors[field]
}

function validationStatusOf(field: keyof SubscriptionFormErrors) {
  return formErrors[field] ? 'error' : undefined
}

function handleWebsiteUrlBlur() {
  const validation = validateSubscriptionForm({
    name: form.name,
    description: form.description,
    amount: form.amount,
    currency: form.currency,
    billingIntervalCount: Number(form.billingIntervalCount),
    billingIntervalUnit: form.billingIntervalUnit as Subscription['billingIntervalUnit'] | '',
    startDateTs: form.startDateTs,
    nextRenewalDateTs: form.nextRenewalDateTs,
    websiteUrl: form.websiteUrl,
    notes: form.notes
  })

  setFieldError('websiteUrl', validation.errors.websiteUrl)
  if (!validation.errors.websiteUrl) {
    form.websiteUrl = validation.normalizedWebsiteUrl ?? ''
  }
}

function handleRecalculateNextRenewal() {
  if (!canCalculateNextRenewal.value || form.startDateTs === null) return

  form.nextRenewalDateTs = calculateNextRenewalDateTs(
    form.startDateTs,
    Number(form.billingIntervalCount),
    form.billingIntervalUnit as Subscription['billingIntervalUnit']
  )
  dateFieldMode.value = 'manual'
  delete formErrors.nextRenewalDateTs
}

function handleStartDateUpdate(value: number | null) {
  form.startDateTs = value
  dateFieldMode.value = 'manual'
}

function handleNextRenewalDateUpdate(value: number | null) {
  form.nextRenewalDateTs = value
  dateFieldMode.value = 'manual'
}

function submit() {
  if (props.saving || applyingLogo.value) return
  const validation = validateSubscriptionForm({
    name: form.name,
    description: form.description,
    amount: form.amount,
    currency: form.currency,
    billingIntervalCount: Number(form.billingIntervalCount),
    billingIntervalUnit: form.billingIntervalUnit as Subscription['billingIntervalUnit'] | '',
    startDateTs: form.startDateTs,
    nextRenewalDateTs: form.nextRenewalDateTs,
    websiteUrl: form.websiteUrl,
    notes: form.notes
  })

  clearFormErrors()
  Object.entries(validation.errors).forEach(([field, feedback]) => {
    setFieldError(field as keyof SubscriptionFormErrors, feedback)
  })

  const firstError = Object.values(validation.errors)[0]
  if (firstError) {
    message.warning(firstError)
    return
  }

  form.websiteUrl = validation.normalizedWebsiteUrl ?? ''

  if (form.startDateTs === null || form.nextRenewalDateTs === null) {
    message.warning(t('subscriptions.messages.chooseRequiredDates'))
    return
  }

  if (props.model && !expectedNotificationPlans) {
    message.warning(t('subscriptions.form.notificationPlanVersionsMissing'))
    return
  }
  const plans = checkedPlans.value
  if (!plans.success) {
    showPlanErrors.value = true
    nextTick(() => {
      const alert = planSection.value?.querySelector<HTMLElement>('[role="alert"]')
      alert?.focus({ preventScroll: true })
      alert?.scrollIntoView({ block: 'center' })
    })
    return
  }

  emit(
    'submit',
    {
      name: form.name.trim(),
      tagIds: form.tagIds,
      description: form.description,
      amount: Number(form.amount ?? 0),
      currency: form.currency,
      billingIntervalCount: Number(form.billingIntervalCount),
      billingIntervalUnit: form.billingIntervalUnit,
      autoRenew: form.autoRenew,
      startDate: pickerTsToDateString(form.startDateTs!),
      nextRenewalDate: pickerTsToDateString(form.nextRenewalDateTs!),
      advanceReminderRules: form.advanceReminderRules.trim() || '',
      overdueReminderRules: form.overdueReminderRules.trim() || '',
      webhookEnabled: form.webhookEnabled,
      notes: form.notes,
      websiteUrl: validation.normalizedWebsiteUrl,
      logoUrl: form.logoUrl || null,
      logoSource: form.logoSource || null,
      ...(expectedNotificationPlans ? { expectedNotificationPlans } : {}),
      notificationPlans: plans.data
    },
    props.model?.id
  )
}

function close() {
  if (props.saving) return
  emit('close')
}

function previewSubscriptionReminderRules() {
  subscriptionReminderPreviewRef.value?.toggle()
}

function handleUpdateShow(value: boolean) {
  if (!value) {
    close()
  }
}

function readFileAsBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const raw = String(reader.result ?? '')
      resolve(raw.includes(',') ? raw.split(',')[1] : raw)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function formatLogoSource(source: string) {
  const map: Record<string, string> = {
    upload: t('subscriptions.form.logo.source.upload'),
    remote: t('subscriptions.form.logo.source.remote'),
    'wallos-zip': 'Wallos ZIP',
    local: t('subscriptions.form.logo.source.local')
  }
  return map[source] ?? source
}
</script>

<style scoped>
.hidden-input {
  display: none;
}

.name-logo-row {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}

.name-logo-row__name {
  flex: 1 1 auto;
  min-width: 0;
}

.logo-dock {
  position: relative;
  flex: 0 0 148px;
  padding-top: 30px;
}

.logo-dock__row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.logo-dock__preview-wrap {
  position: relative;
}

.logo-dock__preview {
  width: 104px;
  height: 42px;
  padding: 6px 8px;
  border: 1px solid var(--app-border-soft);
  border-radius: 12px;
  background: var(--app-gradient-soft);
  box-shadow: 0 6px 14px rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 0.2s ease, transform 0.2s ease;
}

.logo-dock__preview:hover {
  border-color: var(--app-border);
  transform: translateY(-1px);
}

.logo-dock__image {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.logo-dock__placeholder {
  width: 100%;
  height: 100%;
  border-radius: 8px;
  background: color-mix(in srgb, var(--app-accent) 16%, var(--app-surface) 84%);
  color: var(--app-accent);
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  letter-spacing: 0.02em;
}

.logo-dock__clear {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 20px;
  height: 20px;
  border: 1px solid var(--app-border-soft);
  border-radius: 999px;
  background: var(--app-surface);
  color: var(--app-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 10px rgba(15, 23, 42, 0.12);
}

.logo-panel {
  position: absolute;
  top: 78px;
  right: 0;
  width: min(320px, calc(100vw - 48px));
  max-height: 440px;
  padding: 10px;
  border: 1px solid var(--app-border-soft);
  border-radius: 16px;
  background: var(--app-surface);
  box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16);
  z-index: 20;
  overflow: hidden;
}

.logo-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 2px 10px;
  border-bottom: 1px solid var(--app-border-soft);
  font-size: 14px;
  font-weight: 600;
  color: var(--app-text-strong);
}

.logo-panel__close {
  border: none;
  background: transparent;
  color: var(--app-text-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
}

.logo-panel__tabs {
  margin-top: 10px;
}

.logo-panel__search {
  margin-bottom: 10px;
}

.logo-panel__state {
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--app-text-secondary);
  font-size: 13px;
}

.logo-panel__list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 290px;
  overflow-y: auto;
  padding-right: 2px;
}

.logo-panel__item-wrap {
  position: relative;
}

.logo-panel__item {
  width: 100%;
  border: 1px solid var(--app-border-soft);
  border-radius: 14px;
  background: var(--app-surface-alt);
  padding: 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease;
}

.logo-panel__delete {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
  width: 22px;
  height: 22px;
  border: 1px solid var(--app-border-soft);
  border-radius: 999px;
  background: color-mix(in srgb, var(--app-surface) 92%, transparent);
  color: var(--app-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
}

.logo-panel__item:hover {
  border-color: color-mix(in srgb, var(--app-accent) 55%, var(--app-border-soft) 45%);
  box-shadow: 0 10px 24px rgba(59, 130, 246, 0.12);
  transform: translateY(-1px);
}

.logo-panel__item-image {
  width: 100%;
  height: 88px;
  object-fit: contain;
}

.logo-panel__item-label {
  width: 100%;
  font-size: 13px;
  font-weight: 600;
  color: var(--app-text-strong);
  text-align: center;
  line-height: 1.4;
  word-break: break-word;
}

.logo-panel__item-meta,
.logo-panel__item-related {
  font-size: 12px;
  color: var(--app-text-secondary);
  text-align: center;
}

.logo-panel__item-related {
  color: var(--app-text-muted);
}

.logo-panel__empty {
  margin-top: 10px;
}

.form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.form-footer__toggles {
  flex: 1 1 260px;
  min-width: 0;
}

.form-footer__actions {
  flex: 1 1 420px;
  min-width: 0;
  justify-content: flex-end;
}

.label-with-tip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.label-with-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.label-with-tip__icon {
  color: var(--app-text-muted);
  font-size: 15px;
  cursor: help;
}

.subscription-reminder-preview {
  margin-top: -2px;
  margin-bottom: 18px;
}

.notification-plans {
  margin: 4px 0 22px;
  padding: 16px;
  border: 1px solid var(--app-border-soft);
  border-radius: 16px;
  background: var(--app-surface-alt);
}

.notification-plans__header,
.notification-plan-card__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.notification-plans__title {
  font-size: 15px;
  font-weight: 700;
  color: var(--app-text-strong);
}

.notification-plans__count {
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  color: var(--app-text-secondary);
}

.notification-plan-card__error {
  margin-bottom: 10px;
  font-size: 13px;
}

.notification-plans__hint,
.notification-plans__empty,
.notification-plan-card__variables {
  margin-top: 4px;
  color: var(--app-text-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.notification-plans__list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
}

.notification-plan-card {
  padding: 14px;
  border: 1px solid var(--app-border-soft);
  border-radius: 14px;
  background: var(--app-surface);
}

.notification-plan-card__header {
  margin-bottom: 8px;
  color: var(--app-text-strong);
  font-size: 13px;
  font-weight: 600;
}

.notification-plan-card__switches {
  min-height: 64px;
  padding-top: 22px;
  color: var(--app-text-secondary);
  font-size: 12px;
}

@media (max-width: 900px) {
  .name-logo-row {
    flex-direction: column;
  }

  .logo-dock {
    width: 100%;
    flex: none;
    padding-top: 0;
  }

  .logo-dock__row {
    justify-content: flex-start;
  }
}

@media (max-width: 640px) {
  .logo-panel {
    position: static;
    width: 100%;
    max-height: none;
    margin-top: 12px;
  }

  .form-footer {
    flex-direction: column;
    align-items: stretch;
    justify-content: flex-start;
  }

  .form-footer__toggles,
  .form-footer__actions {
    width: 100%;
    flex: none;
    align-items: center;
  }
}
</style>
