# La Conquista — Plan antibots y antitrampas

**Fecha:** 16 de diciembre de 2026 · **Estado:** plan para el estante. No se
ha cambiado código ni normas. Se implementaría cuando el servidor vuelva a
estar en marcha, con aprobación de Nacho en cada fase.

**Motivo:** siempre hay un amigo que amenaza con crearse un bot (con Grok o
con lo que sea) que juegue 24/7. Este plan evita las trampas sin molestar a
los jugadores honestos.

## 1. Punto de partida: qué ya protege el juego

- **El servidor manda en todo.** Las 49 acciones del juego (construir,
  entrenar, comerciar, explorar, investigar, desafiar, fundar ciudades…) se
  validan en el servidor: costes, tiempos, propiedad y reglas. El navegador
  no decide nada, así que un bot no puede inventarse recursos, acortar un
  temporizador de 300 horas ni atacar sin pasar por el Parlamento.
- **El diseño limita la ventaja de estar 24/7:** batallas pactadas con fecha,
  fatiga y recuperación de días, tope de 100 territorios, colas largas y
  costes crecientes. Un bot ganaría sobre todo en tres cosas: no dejar nunca
  una cola parada, cazar ofertas del mercado al segundo y explorar sin
  pausa.
- **Lo que falta hoy** (comprobado en el código el 16-12-2026): no hay
  límites de ritmo ni captcha en las acciones del juego; solo existe la
  protección de intentos de acceso del sistema de cuentas. Un bot paciente,
  a velocidad humana, hoy pasaría desapercibido.

## 2. Principios

1. **Detectar en el servidor, nunca en la pantalla.** Todo lo que se comprueba
   en el navegador, el bot lo puede falsificar.
2. **No molestar al jugador honesto.** Nada de captchas constantes ni
   esperas artificiales para todos: las fricciones solo aparecen donde hay
   riesgo o sospecha.
3. **Ningún indicio solo acusa.** Un jugador muy viciado en vacaciones puede
   parecer un bot. Se acumulan pruebas, se avisa a Nacho y él decide.
4. **Umbrales secretos.** Las normas públicas prohíben automatizar; los
   números exactos de detección no se publican, para que nadie programe
   «justo por debajo».
5. **Sanciones escritas antes de que pase.** Que nadie pueda decir que no lo
   sabía.

## 3. Capas de defensa

### Capa 1 — Límites de ritmo (rate limiting) en el servidor

- Máximo de acciones por minuto por cuenta y por IP, con límites más
  estrictos en las acciones sensibles: mercado, desafíos del Parlamento,
  espionaje, creación de cuentas y acceso.
- Al superar el límite: la acción se rechaza con un mensaje normal («demasiado
  rápido, espera unos segundos») y queda registrada. Repetir el choque con
  el límite suma sospecha.
- Esto frena al bot burdo y a los ataques de fuerza bruta contra contraseñas,
  y apenas afecta a un humano: nadie hace 200 acciones por minuto a mano.

### Capa 2 — Captcha solo donde importa

- Al **crear cuenta** y tras varios intentos de acceso fallidos, con un
  servicio gratuito tipo Cloudflare Turnstile (sin los semáforos de Google).
- Si una cuenta entra en sospecha alta (capa 3), se le puede pedir captcha
  de vez en cuando para seguir jugando. Al jugador normal, nunca.

### Capa 3 — Detección por patrones de comportamiento

El servidor ya conoce cada acción con su hora exacta. Sobre ese registro se
calcula una puntuación de sospecha por cuenta, con señales como:

- **Sin sueño:** actividad repartida por las 24 horas durante varios días,
  sin un bloque de descanso humano.
- **Precisión de reloj:** acciones clavadas en el segundo exacto en que
  termina una cola de construcción, entrenamiento o investigación, una y
  otra vez.
- **Regularidad mecánica:** intervalos entre acciones casi idénticos o sin
  la variación natural de una persona.
- **Reacción instantánea:** responder a eventos (una oferta de mercado, un
  desafío) siempre en el mismo margen mínimo de segundos.
- **Eficiencia imposible de sostener:** colas encadenadas sin un solo hueco
  durante días, exploración continua sin pausa.
- **Señales de multicuenta:** varias cuentas desde la misma IP/dispositivo
  que se benefician entre sí (mercado a precios absurdos, desafíos
  amañados, territorios regalados). Ojo: hermanos o pareja en la misma casa
  comparten IP; por eso esto solo suma sospecha, nunca acusa solo.

La puntuación decae con el tiempo si el comportamiento vuelve a ser humano.

### Capa 4 — Registro de auditoría y alertas al administrador

- Tabla de auditoría en el servidor: cuenta, acción, hora, IP y resultado,
  con retención limitada (por ejemplo 90 días) para no crecer sin control.
- Cuando una cuenta supera el umbral de sospecha, Muse avisa a Nacho con un
  resumen de pruebas legible: «cuenta X: activa 23,5 h/día durante 5 días,
  41 acciones en el segundo exacto de fin de cola, intervalos regulares».
- Panel interno de administración (solo Nacho/Muse, nunca público) para ver
  cuentas sospechosas, su historial y aplicar sanciones.

### Capa 5 — Sanciones escalonadas

Publicadas en las normas del juego antes de aplicarlas:

1. **Aviso** al jugador con la norma infringida.
2. **Congelación temporal** de la cuenta mientras se revisa.
3. **Retirada de lo ganado** con automatización (recursos, territorios o
   progreso obtenidos en el periodo probado).
4. **Expulsión** si repite o si la trampa es grave (multicuentas para
   farmear, explotación de fallos).

Toda sanción la decide Nacho con las pruebas delante; el sistema detecta y
propone, no castiga solo. Debe existir vía de apelación: el jugador puede
explicarse y, si hay error, se restaura la cuenta.

### Capa 6 — Diseño que devalúa al bot

Sin cambiar la esencia del juego, pequeños ajustes que reducen lo que un bot
gana:

- Las colas ya permiten planificar; valorar colas encadenables limitadas
  para que dormir no penalice tanto frente al bot.
- En el mercado, evitar que la ventaja sea solo velocidad: por ejemplo,
  ofertas que no premien cazar en el primer segundo.
- Bonus diario y misiones con ventana amplia de cobro, para que no haga
  falta estar conectado a una hora exacta.

Estos ajustes son decisiones de diseño de Nacho, no requisitos técnicos; se
valorarían jugando.

## 4. Qué no hacer

- **No** poner captcha en cada acción: castiga al honesto y el bot moderno
  lo resuelve.
- **No** banear automáticamente por un solo indicio ni por compartir IP.
- **No** publicar umbrales, puntuaciones ni señales exactas.
- **No** espiar fuera del juego: nada de rastrear al jugador en otras webs ni
  guardar datos que no hagan falta. Solo acciones dentro del juego, IP y
  horarios, con retención limitada.
- **No** convertir esto en una guerra armamentística: el objetivo es que
  trampear no compense, no perseguir al último bot posible.

## 5. Fases de implementación (cuando el servidor esté en marcha)

1. **Fase A — Normas y registro.** Publicar la norma antibots y multicuentas;
   activar el registro de auditoría. Sin cambios visibles para el jugador.
2. **Fase B — Límites de ritmo y captcha** en registro/acceso y acciones
   sensibles. Probar con cuentas de prueba que un humano no choca nunca.
3. **Fase C — Puntuación de sospecha y alertas** a Nacho, primero en modo
   observación unas semanas para calibrar con jugadores reales y evitar
   falsos positivos.
4. **Fase D — Panel de administración y sanciones**, solo cuando la
   detección esté calibrada.
5. **Fase E — Ajustes de diseño** antic bot solo si la experiencia real lo
   pide.

Cada fase: diseño con Nacho, implementación en local, pruebas, informe con
números y su visto bueno antes de subir o desplegar, como el resto del
juego.

## 6. Texto de norma propuesto (para publicar en el juego)

> **Juego limpio.** Está prohibido usar bots, scripts o cualquier
> automatización que juegue por ti, así como crear varias cuentas para
> beneficiarte entre ellas. El servidor registra las acciones para proteger
> la partida. Si se detecta automatización, la cuenta puede ser avisada,
> congelada, perder lo ganado de forma automática o ser expulsada. Si crees
> que ha habido un error, puedes apelar y se revisará tu caso.

## 7. Resultado esperado

Un bot tendría que imitar a un humano con sueño, despistes, horarios y vida
social para no cantar en ninguna capa. En ese punto su ventaja sobre un
jugador normal casi desaparece, que es exactamente el objetivo: que al
amigo del bot con Grok no le compense ni intentarlo.
