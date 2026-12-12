/**
 * Configuración de autenticación de Convex Auth (convex/auth.ts).
 *
 * [P0 2026-12-12] El emisor OIDC sale de la variable de entorno del backend
 * CONVEX_SITE_URL, sin URL hardcodeada: en Convex Cloud la define la propia
 * plataforma y en el rack autoalojado debe definirse con la URL pública de
 * acciones HTTP (p. ej. https://site.juego.ejemplo.es). Si falta, el login
 * falla de forma visible en vez de validar contra un despliegue equivocado.
 */
export default {
  providers: [
    {
      domain: process.env.CONVEX_SITE_URL,
      applicationID: "convex",
    },
  ],
};
