import { defineConfig } from 'vite'

// Frontend statico: una sola pagina (index.html) + modulo src/main.js.
// Nessun framework: l'applicazione è vanilla JS con chiamate dirette a Supabase.

export default defineConfig({
  server: {
    port: 5173,
  },
})
