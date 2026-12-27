import { useMessage } from 'naive-ui'

type MaybeContent = string | (() => string)

function normalizeContent(content: MaybeContent) {
  return typeof content === 'function' ? content() : content
}

export function useLocalizedMessage() {
  const message = useMessage()

  return {
    ...message,
    success(content: MaybeContent, ...args: unknown[]) {
      return message.success(normalizeContent(content), ...(args as []))
    },
    error(content: MaybeContent, ...args: unknown[]) {
      return message.error(normalizeContent(content), ...(args as []))
    },
    warning(content: MaybeContent, ...args: unknown[]) {
      return message.warning(normalizeContent(content), ...(args as []))
    },
    info(content: MaybeContent, ...args: unknown[]) {
      return message.info(normalizeContent(content), ...(args as []))
    }
  }
}
