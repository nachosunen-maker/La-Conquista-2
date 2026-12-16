import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// [Eficiencia 2026-12-16] La web solo carga las miniaturas de
// public/assets/game/thumbs/ (~7 MB, generadas por scripts/makeGameThumbs.mjs).
// Los originales de buildings/units/civilizations (~71 MB) viven en public/
// como fuente para generar esas miniaturas y están en GitHub, pero Vite los
// copiaba enteros a dist/ en cada build: despliegues de 78 MB para servir
// 8 MB. Este plugin los retira de dist/ al cerrar el build, sin tocar los
// originales del repo ni el servidor de desarrollo (que sigue sirviendo
// thumbs/ igual). Si algún día la web necesita un original, hay que
// excluirlo aquí explícitamente.
function stripGameOriginalsFromDist(): Plugin {
  let outDir = 'dist';
  return {
    name: 'strip-game-originals-from-dist',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      for (const folder of ['buildings', 'units', 'civilizations']) {
        const target = path.resolve(outDir, 'assets/game', folder);
        fs.rmSync(target, { recursive: true, force: true });
      }
    },
  };
}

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
    plugins: [react(), tailwindcss(), stripGameOriginalsFromDist()],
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
