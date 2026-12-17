# Despliegue de la web y el servidor

La web se publica en Vercel desde la rama `main` de GitHub. El comando de
compilación de Vercel es:

```
npx convex deploy --cmd 'npm run build'
```

con la variable de entorno `CONVEX_DEPLOY_KEY` (clave de producción de
Convex, solo entorno Production) guardada en Vercel. Así, cada subida a
`main` despliega en el mismo paso la web y el servidor Convex, y ambos
quedan siempre en la misma versión.

La clave de despliegue vive solo en Vercel: nunca va en el repositorio ni
en variables `VITE_*`, porque esas acaban dentro de la web publicada.

El plan a largo plazo es servir web y servidor en local; hasta entonces,
este es el mecanismo de publicación.





