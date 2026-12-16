import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({
  plugins: [tailwindcss()],
  publicDir: false,
  base: './',
  build: {
    outDir: 'extension/ui',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' || !warning.message.includes('use client'))
          warn(warning)
      },
      input: 'src/main.jsx',
      output: { entryFileNames: 'app.js', assetFileNames: '[name][extname]' },
    },
  },
})
