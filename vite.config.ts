import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';

// Helper to parse .env.local if present
function getLocalEnvUrl(): string | undefined {
  if (fs.existsSync('.env.local')) {
    const content = fs.readFileSync('.env.local', 'utf-8');
    for (const line of content.split('\n')) {
      const match = line.match(/^\s*VITE_CONVEX_URL\s*=\s*(.+)$/);
      if (match) {
        return match[1].trim();
      }
    }
  }
  return undefined;
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const fileUrl = getLocalEnvUrl();
  // Solo variables VITE_*: el proceso de build no debe cargar secretos del backend.
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // [P0 2026-12-12] Sin URL cloud de reserva ni Google Client ID: el acceso
  // es nombre+contraseña. Si falta VITE_CONVEX_URL el build falla
  // visiblemente en vez de conectar en silencio con el despliegue antiguo
  // (riesgo de split-brain entre rack y nube).
  const convexUrl = fileUrl || env.VITE_CONVEX_URL;
  if (!convexUrl) {
    throw new Error(
      'Falta VITE_CONVEX_URL: define la URL pública de la API de Convex ' +
        '(p. ej. https://api.juego.ejemplo.es) en el entorno de build o en .env.local.'
    );
  }

  return {
    plugins: [react(), tailwindcss()],
    define: {
      'import.meta.env.VITE_CONVEX_URL': JSON.stringify(convexUrl),
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true,
      watch: {
        usePolling: true,
        interval: 100,
      },
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    },
  };
});
