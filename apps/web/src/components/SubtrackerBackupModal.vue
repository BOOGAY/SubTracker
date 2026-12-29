<template>
  <n-modal :show="show" preset="card" :title="t('subscriptions.backupModal.title')" style="width: min(960px, calc(100vw - 24px))" @update:show="handleShowUpdate">
    <n-space vertical :size="16" style="width: 100%">
      <n-alert type="info" :show-icon="false">
        {{ t('subscriptions.backupModal.description') }}
      </n-alert>

      <n-space align="center" wrap>
        <input
          ref="fileInputRef"
          type="file"
          accept=".zip,application/zip"
          :disabled="committing"
          class="hidden-input"
          @change="handleFileChange"
        />
        <n-button :disabled="committing" @click="pickFile">{{ t('subscriptions.backupModal.pickZip') }}</n-button>
        <span class="file-name">{{ selectedFile?.name || t('subscriptions.backupModal.noFileSelected') }}</span>
        <n-button type="primary" :disabled="!selectedFile || committing" :loading="inspecting" @click="inspectFile">
          {{ t('subscriptions.backupModal.previewBackup') }}
        </n-button>
      </n-space>

      <template v-if="preview">
        <n-grid :cols="summaryCols" :x-gap="12" :y-gap="12">
          <n-grid-item>
            <n-card size="small">
              <div class="summary-label">{{ t('subscriptions.backupModal.subscriptions') }}</div>
              <div class="summary-value">{{ preview.summary.subscriptionsTotal }}</div>
            </n-card>
          </n-grid-item>
          <n-grid-item>
            <n-card size="small">
              <div class="summary-label">{{ t('subscriptions.backupModal.tags') }}</div>
              <div class="summary-value">{{ preview.summary.tagsTotal }}</div>
            </n-card>
          </n-grid-item>
          <n-grid-item>
            <n-card size="small">
              <div class="summary-label">{{ t('subscriptions.backupModal.paymentRecords') }}</div>
              <div class="summary-value">{{ preview.summary.paymentRecordsTotal }}</div>
            </n-card>
          </n-grid-item>
          <n-grid-item>
            <n-card size="small">
              <div class="summary-label">{{ t('subscriptions.backupModal.localLogos') }}</div>
              <div class="summary-value">{{ preview.summary.logosTotal }}</div>
            </n-card>
          </n-grid-item>
        </n-grid>

        <n-card :title="t('subscriptions.backupModal.restoreMode')" size="small">
          <n-space vertical>
            <n-radio-group v-model:value="restoreMode" :disabled="committing">
              <n-space vertical>
                <n-radio value="replace">{{ t('subscriptions.backupModal.replaceMode') }}</n-radio>
                <n-radio value="append">{{ t('subscriptions.backupModal.appendMode') }}</n-radio>
              </n-space>
            </n-radio-group>

            <n-alert v-if="restoreMode === 'replace'" type="warning" :show-icon="false">
              {{ t('subscriptions.backupModal.replaceWarning') }}
            </n-alert>

            <template v-else>
              <n-alert type="info" :show-icon="false">
                {{ t('subscriptions.backupModal.appendHelp') }}
              </n-alert>
              <div class="switch-row">
                <n-switch v-model:value="restoreSettings" :disabled="committing" />
                <span class="switch-inline-label">{{ t('subscriptions.backupModal.restoreSettingsLabel') }}</span>
              </div>
            </template>
          </n-space>
        </n-card>

        <n-card :title="t('subscriptions.backupModal.restorePreview')" size="small">
          <n-space vertical :size="8">
            <div class="conflict-row">
              <span>{{ t('subscriptions.backupModal.existingSameNameTags') }}</span>
              <strong>{{ preview.conflicts.existingTagNameCount }}</strong>
            </div>
            <div class="conflict-row">
              <span>{{ t('subscriptions.backupModal.existingSubscriptions') }}</span>
              <strong>{{ preview.conflicts.existingSubscriptionIdCount }}</strong>
            </div>
            <div class="conflict-row">
              <span>{{ t('subscriptions.backupModal.existingPaymentRecords') }}</span>
              <strong>{{ preview.conflicts.existingPaymentRecordIdCount }}</strong>
            </div>
          </n-space>
        </n-card>

        <n-card :title="t('subscriptions.backupModal.warnings')" size="small">
          <ul class="warning-list">
            <li v-for="item in preview.warnings" :key="item">{{ item }}</li>
          </ul>
        </n-card>
      </template>

      <n-space justify="end">
        <n-button :disabled="committing" @click="close">{{ t('common.actions.cancel') }}</n-button>
        <n-button type="primary" :disabled="!preview || inspecting || busy" :loading="committing" @click="commitImport">
          {{ t('subscriptions.backupModal.confirmRestore') }}
        </n-button>
      </n-space>
    </n-space>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useWindowSize } from '@vueuse/core'
import { NAlert, NButton, NCard, NGrid, NGridItem, NModal, NRadio, NRadioGroup, NSpace, NSwitch } from 'naive-ui'
import { t } from '@/locales'
import { api, BackupRejectedError } from '@/composables/api'
import type { SubtrackerBackupInspectResult } from '@/types/api'
import { useLocalizedMessage } from '@/utils/localized-message'

const props = defineProps<{
  show: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  close: []
  imported: [result: { mode: 'replace' | 'append'; restoredSettings: boolean }]
  unconfirmed: [restoreSettings: boolean]
}>()

const { width } = useWindowSize()
const message = useLocalizedMessage()
const fileInputRef = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const preview = ref<SubtrackerBackupInspectResult | null>(null)
const inspecting = ref(false)
const committing = ref(false)
const restoreMode = ref<'replace' | 'append'>('replace')
const restoreSettings = ref(false)

const summaryCols = computed(() => (width.value < 700 ? 2 : 4))

function normalizePreviewErrorMessage(error: unknown) {
  if (error instanceof Error) {
    if (/invalid zip data/i.test(error.message)) {
      return t('subscriptions.backupModal.invalidZip')
    }
    return error.message
  }
  return t('subscriptions.backupModal.previewFailed')
}

function buildRestoreSuccessMessage(result: {
  importedSubscriptions: number
  importedTags: number
  importedPaymentRecords: number
  importedLogos: number
  mode: 'replace' | 'append'
}) {
  const importedTotal =
    result.importedSubscriptions + result.importedTags + result.importedPaymentRecords + result.importedLogos

  if (result.mode === 'append' && importedTotal === 0) {
    return t('subscriptions.backupModal.nothingImported')
  }

  return t('subscriptions.backupModal.restoreCompleted', {
    subscriptions: result.importedSubscriptions,
    tags: result.importedTags,
    payments: result.importedPaymentRecords,
    logos: result.importedLogos
  })
}

function pickFile() {
  fileInputRef.value?.click()
}

function selectFile(file: File | null) {
  selectedFile.value = file
  inspecting.value = false
  preview.value = null
  restoreMode.value = 'replace'
  restoreSettings.value = false
}

function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  if (!committing.value) selectFile(input.files?.[0] ?? null)
  input.value = ''
}

watch(() => props.show, (show) => {
  if (!show) selectFile(null)
})
onBeforeRouteLeave(() => !committing.value)

async function inspectFile() {
  const file = selectedFile.value
  if (!file || inspecting.value || committing.value) return

  inspecting.value = true
  preview.value = null
  try {
    const base64 = await readFileAsBase64(file)
    if (selectedFile.value !== file) return
    const result = await api.inspectSubtrackerBackup({
      filename: file.name,
      contentType: file.type || 'application/zip',
      base64
    })
    if (selectedFile.value !== file) return
    preview.value = result
    message.success(t('subscriptions.backupModal.previewGenerated'))
  } catch (error) {
    if (selectedFile.value !== file) return
    message.error(normalizePreviewErrorMessage(error))
  } finally {
    if (selectedFile.value === file) inspecting.value = false
  }
}

async function commitImport() {
  if (!preview.value || inspecting.value || committing.value || props.busy) return

  const includeSettings = restoreMode.value === 'replace' || restoreSettings.value
  committing.value = true
  try {
    const result = await api.commitSubtrackerBackup({
      importToken: preview.value.importToken,
      mode: restoreMode.value,
      restoreSettings: includeSettings
    })
    message.success(buildRestoreSuccessMessage(result))
    emit('imported', {
      mode: result.mode,
      restoredSettings: result.restoredSettings
    })
  } catch (error) {
    // The token is single-use. A missing response does not mean rollback.
    preview.value = null
    if (!(error instanceof BackupRejectedError)) emit('unconfirmed', includeSettings)
    message.error(error instanceof Error ? error.message : t('subscriptions.backupModal.restoreFailed'))
  } finally {
    committing.value = false
  }
}

function close() {
  if (!committing.value) emit('close')
}

function handleShowUpdate(value: boolean) {
  if (!value) close()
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
</script>

<style scoped>
.hidden-input {
  display: none;
}

.file-name {
  color: var(--app-text-secondary);
  font-size: 13px;
}

.summary-label {
  color: var(--app-text-secondary);
  font-size: 13px;
}

.summary-value {
  margin-top: 6px;
  font-size: 22px;
  font-weight: 700;
  color: var(--app-text-strong);
}

.warning-list {
  margin: 0;
  padding-left: 18px;
  color: var(--app-text-secondary);
  display: grid;
  gap: 8px;
}

.conflict-row,
.switch-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.switch-inline-label {
  color: var(--app-text-secondary);
}
</style>
