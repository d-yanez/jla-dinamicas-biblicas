# JLA V2 — Spark foundation and mobile prototype
Authorized scope: local security feasibility and mobile interaction prototype for 30 participants; classic remains unchanged.
No cloud resources, billing, deployment, or production multiplayer integration in this unit.

## Specs
S1. "recuerda no qiero invertir en costos extras $$$ lo mismo que llevamos siempre revisa la propuesta y me comentas ;)"
S2. "genial me gusta ademas con 30 jovenes tenemos, vamos con todo ;)"
S3. "La versión clásica debe mantenerse operativa y coexistir con la nueva versión multijugador."
S4. "Los participantes no deben poder:\n- Modificar sus puntajes.\n- Modificar puntajes de otros jugadores.\n- Cambiar estados de la sala.\n- Alterar el temporizador.\n- Leer soluciones privadas.\n- Enviar respuestas en nombre de otros usuarios.\n- Obtener permisos administrativos."
S5. "La asignación de puntos debe realizarse de forma atómica e idempotente para impedir duplicaciones."
S6. "El tiempo de respuesta debe calcularse utilizando información temporal confiable del servidor, no el reloj manipulable del dispositivo."
S7. "La selección de palabras debe admitir:\n- Arrastrar el dedo sobre las letras.\n- Seleccionar la primera y última letra.\n- Direcciones horizontales, verticales y diagonales.\n- Selección en sentido inverso.\n- Resaltado visual de las letras seleccionadas."
S8. "Evitar que los gestos táctiles de selección provoquen desplazamiento accidental de la página."
S9. "Evaluar cuidadosamente la usabilidad de una cuadrícula de 20 × 20 en pantallas pequeñas. Proponer tamaños de cuadrícula configurables, zoom o mecanismos de selección accesibles sin perder la esencia del juego."
S10. "Firebase Emulator Suite para desarrollo y pruebas locales."
S11. "No crear infraestructura ni habilitar servicios de pago sin autorización previa."
S12. "Un participante que pierda conexión debe poder reincorporarse a la misma sesión conservando su alias, identidad, puntaje y progreso."
S13. "Considerar reconexiones, eventos duplicados, concurrencia, respuestas tardías y recuperación del administrador."
S14. "No actualizar Firebase cada segundo para sincronizar el reloj."
S15. "Utilizar los mockups como referencia visual y funcional, no necesariamente como código definitivo."
S16. "Todos los dispositivos deben reaccionar automáticamente a los cambios de estado publicados por el administrador o backend autorizado."
S17. "si me gusta, pero ojo que ee es un debe quedar configurarble a cargar un nuevo tabler en donde indicamo el set de las 10 palabras y genera variante de dificulta para elegir ok??"
S18. "Respuesta correcta: 500 puntos base."
S19. "Bonificación por velocidad: hasta 500 puntos adicionales."
S20. "Puntaje máximo por ronda: 1.000 puntos."
S21. "Una sola respuesta correcta contabilizada por jugador y ronda."
S22. "score = 500 + round(500 × remainingTime / roundDuration)"

## Tasks
T1 [done] S1-S6,S10-S14,S16,S18-S22 — route: worker (context backstop; security feasibility) — commit: cd5ce1f. Build isolated local RTDB rules proof, test receipts/server time, authorization, pause/deadline/duplicates/30 players and honest limits; no production integration.
T2 [done] S1-S3,S7-S9,S15 — route: worker (independent mobile prototype, context backstop) — commit: adadc69. Sync existing design tokens, standalone mobile design/prototype, public interaction checks; no classic edits.
T3 [done] S3-S6,S10-S14,S16,S18-S22 — route: independent verifier (Risk items 2 security, 4 concurrency, 5 test dependencies) — commit: cd5ce1f (adversarial evidence). Verify T1 proof and T2 interactions, run classic regression; no cloud access.
T4 [done] S1-S3,S11 — route: parent. Local work-unit commits adadc69 (design/prototype) and cd5ce1f (security proof/regressions), tracking close in this final docs commit; no push/deploy.

## Log
L1. Original request authorizing this bounded unit, verbatim: "genial me gusta ademas con 30 jovenes tenemos, vamos con todo ;)". Earlier full V2 brief remains the roadmap; this unit implements only the local security feasibility and mobile prototype proposed immediately before approval.
L2. Cost correction verbatim: "recuerda no qiero invertir en costos extras $$$ lo mismo que llevamos siempre revisa la propuesta y me comentas ;)"
L3. Parent proposal accepted: "El siguiente paso que recomiendo aprobar es **la prueba local de viabilidad de seguridad en Spark + el prototipo móvil**, sin nube paga y sin tocar el clásico. Recién con esa evidencia cerramos la arquitectura definitiva."
L4. Approval verbatim: "genial me gusta ademas con 30 jovenes tenemos, vamos con todo ;)"
L5. Exploration: native ESM/no framework/build/runtime deps; classic grid contract fixed 20x20/10; public seed contains solutions. All 10 mockup HTML and complemento inspected by parent. No rendering performed yet. Firebase docs: Spark 100 RTDB connections, 1GB storage, 10GB/month download; Functions requires Blaze.
L6. Environment before source changes: clean main at c343f9e; Node22.23.4, npm10.9.9, Java17.0.17. Do not upgrade global tools or Java; determine compatible local emulator tooling or report setup gap.
L7. Forecast: ~1000-1600 authored lines across security proof, mobile prototype and tests; generated lockfiles excluded. Delivery strategy ask-on-risk; local commits by work unit (~400 lines advisory only), no remote publishing in this unit. RDD off; independent security/concurrency verification required.
L8. T2 initial writer 28/28 browser checks; parent spot check `node tests/live-mobile/browser.mjs` exit 0, 28/28. Parent inspected 390px screenshot: board below fold due to explanation/word-list card; requested same-worker bounded UX correction (first grid row initially visible at 390x844 and 360x640), tests and refreshed screenshots. T2 remains in progress. Canvas opened at localhost. Manifest title/brief/artboards added by parent for canvas compatibility.
L9. Classic regression completed: npm test exit0 188/188; Chrome browser-smoke exit0 58/58. No classic src/package/assets changes.
L10. Parent structural readback found T1 first implementation insufficient: fixed 1..100-point config and receipt keyed per canonical path rather than per uid/round. Writer correction launched before independent verification: 500+speed formula derived from immutable server-validated timestamp/duration snapshots; one receipt per uid/round, preserving private access and concurrency tests. S18-S22 clarify exact scoring quotes already in original brief. T1 stays in progress.
L11. User requirement verbatim: "si me gusta, pero ojo que ee es un debe quedar configurarble a cargar un nuevo tabler en donde indicamo el set de las 10 palabras y genera variante de dificulta para elegir ok??". S17 records configurable 10-word set, difficulty variants and preview/approval for live room creation. This is a future room-configuration acceptance requirement, not a claim that the current standalone selection prototype implements room creation. Parent proposed easy H/V, medium diagonals, hard reverse, and frozen chosen grid shared by room. Preserve classic generator and do not ship fixed demo content as production configuration.
L12. T2 UX correction verified by parent: `node tests/live-mobile/browser.mjs` exit0, 29/29 checks; inspected 360x640 screenshot with first rows visible from initial viewport. Canvas refreshed. Real Safari/iOS/Android hardware and screen readers untested. Prototype remains self-contained/local, no room connection or production scoring. Risk: none for standalone design; security proof separately Risk items 2/4/5.
L13. T2 includes ~3000 authored lines in design-system board, annotated prototype, tests and docs, plus optional screenshots; exceeds forecast. Keep standalone design/prototype commit isolated from security; do not bundle/publish automatically or minify to hide size.
L14. Corrected T1 writer reports full emulator GREEN 37/37, one receipt per uid/round and frozen timestamp/duration snapshots with speed formula; parent spot-check `npm --prefix firebase/spark-proof run test:unit` exit0 16/16. Independent verification T3 now required. Data model remains a bounded partial proof: mock auth contexts, no room admission/attempt throttling, trusted admin clock arithmetic, no live frontend integration. Scratch prerequisites checked: 479GiB free, isolated payload << node_modules (461MB); reuse installed dependencies read-only, never copy entire node_modules.
L15. Independent verifier completed: bounded local proof PASS, no product blockers; isolated npm test37/37 and adversarial6/6. Probes:118 individual denied operations with unchanged before/after SHA256;30 raw unique clients;8 same-uid clients/two solution keys ->1 success/7 denials; exact formula domain30001 values. Explicit gaps: authenticated outsider admission allowed, rate limiting absent, admin resume arithmetic trusted, mock UID recovery only. Not full V2 approval.
L16. Parent picked up exact adversarial artifact (sha2562438ea0c6df029424f26f5745027d6c4b5268ab712fe1b229d501940db854935) into tests/adversarial.mjs and imported it from rules.test.mjs to avoid parallel namespace resets. Full integrated suite launched as job-4, exit0 43/43 tests, 0 skipped;118 denials unchanged. Emulators shut down cleanly; CLI14 future Java21 warning only. No cloud resources, no main/published-site changes.
L17. Local unit closed: T2 adadc69; T1+independent regression cd5ce1f. Observed final: Spark43/43, mobile29/29, classic188 unit+58 browser; no skipped checks. Independent PASS is only bounded proof. Risk: item2 security, item4 concurrency, item5 isolated dev dependencies; independent verifier completed. Real Safari/Android hardware, screen readers and Firebase provider flows not run; remain required before pilot, not claimed passed.
L18. Delivery boundary: two isolated local work units, ~4980 authored changed lines excluding generated lockfile and screenshots; exceeds original forecast. No push, PR, merge, deployment or remote resources authorized by this bounded unit. Preserve separate slices; choose delivery shape before future publishing. Follow-on scope: configurable10-word set/difficulty variants(S17), room membership/codes/QR/real auth, attempt throttling and trusted admin transitions; not implemented or claimed production-safe here.
