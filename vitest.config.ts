import { defineConfig } from 'vitest/config'

// The tests share one database.
export default defineConfig({ test: { fileParallelism: false } })
