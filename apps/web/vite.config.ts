import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'
import { readFileSync } from 'node:fs'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const devApiTarget = env.VITE_DEV_API_TARGET?.trim() || 'http://127.0.0.1:3001'
  const rootPackageJson = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as { version?: string }
  const appVersion = env.VITE_APP_VERSION?.trim() || rootPackageJson.version || 'dev'

  return {
    plugins: [vue()],
    define: {
      __APP_VERSION__: JSON.stringify(appVersion)
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@subtracker/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts')
      }
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: devApiTarget,
          changeOrigin: true
        },
        '/static/logos': {
          target: devApiTarget,
          changeOrigin: true
        }
      }
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return

            if (id.includes('/@vicons/')) return 'vendor-icons'

            // Keep Naive UI on Rollup's route graph. Its controls share internal dependencies.
            if (id.includes('/zrender/')) return 'vendor-zrender'
            if (id.includes('/echarts/') || id.includes('/vue-echarts/')) return 'vendor-echarts'

            if (id.includes('dayjs') || id.includes('axios') || id.includes('@tanstack') || id.includes('@vueuse')) {
              return 'vendor-utils'
            }
          }
        }
      }
    }
  }
})
