# JLA V2 — Local scored Sopa round
Authorized scope: one playable local/emulator-only round on an approved board, preserving the classic games.
No real Firebase rule change, cloud data write, deployment, billing, or independent-verifier exception.

## Specs
S1. "ya pero vamos continuemos este proyecto es un solo un mvp y uso yo asi que dale dejemos esa excepción o buscar camino no podemos quedar destrabado por es tema luego cuando lo solucione hacemos algo pero ahora ncesito que continues"
S2. "Una palabra anunciada (recomendado)"
S3. "60 s, editable antes de iniciar (recomendado)"
S4. "Reintentar sin descuento (recomendado)"
S5. "score = 500 + round(500 × remainingTime / roundDuration)"
S6. "Una sola respuesta correcta contabilizada por jugador y ronda."
S7. "El tiempo de respuesta debe calcularse utilizando información temporal confiable del servidor, no el reloj manipulable del dispositivo."
S8. "La selección de palabras debe admitir:\n- Arrastrar el dedo sobre las letras.\n- Seleccionar la primera y última letra.\n- Direcciones horizontales, verticales y diagonales.\n- Selección en sentido inverso.\n- Resaltado visual de las letras seleccionadas."
S9. "Los participantes no deben poder:\n- Modificar sus puntajes.\n- Modificar puntajes de otros jugadores.\n- Cambiar estados de la sala.\n- Alterar el temporizador.\n- Leer soluciones privadas.\n- Enviar respuestas en nombre de otros usuarios.\n- Obtener permisos administrativos."
S10. "La versión clásica debe mantenerse operativa y coexistir con la nueva versión multijugador."
S11. "No crear infraestructura ni habilitar servicios de pago sin autorización previa."
S12. "Un participante que pierda conexión debe poder reincorporarse a la misma sesión conservando su alias, identidad, puntaje y progreso."
S13. "No actualizar Firebase cada segundo para sincronizar el reloj."

## Tasks
T1 [done] S1-S13 — route: parent inline, one dependent behavior unit — commits: 32d4c2f (private/public model, RTDB rule checks, emulator tests), d0c5b73 (SDK, player/admin/projector view, browser checks and guide). One local round, server-stamped receipt and 1/s per-UID attempts; one score per UID and no player solution reads. RED/GREEN local tests and regressions observed. Risk: items 2 security, 3 existing room-lock contract during a round, 4 concurrency; independent verifier separately pending.
T2 [blocked] S2-S13 — route: independent verifier when admitted — commit: none. Waiting for a supported complete isolated preparation path under Gentle Shell #3009; earlier lobby verifier ran zero tests. Do not infer a verdict from parent/browser tests or bypass this gate.
T3 [done] S1,S10-S13 — route: parent — commit: d0c5b73 (README and public browser checks). Local smoke and classic regression observed; tracker records the independent gap. No publishing.

## Log
L1. Original request for this unit verbatim: "ya pero vamos continuemos este proyecto es un solo un mvp y uso yo asi que dale dejemos esa excepción o buscar camino no podemos quedar destrabado por es tema luego cuando lo solucione hacemos algo pero ahora ncesito que continues"
L2. Human selections verbatim: "Una palabra anunciada (recomendado)"; "60 s, editable antes de iniciar (recomendado)"; "Reintentar sin descuento (recomendado)".
L3. Prior approved mechanics quoted in S5-S13. Selected unit: one playable Sopa round on an approved board, local demo emulator only; defer multi-round tournaments, real RTDB integration, production authorization, physical phone support and publication. Real RTDB stays deny-all. Lobby formal verifier ran zero checks because isolated preparation exceeded its 256 MiB bound; tracked in Gentle Shell #3009, not waived. Branch feat/jla-v2-sopa-round follows local feat/jla-v2-live-lobby; previous documentation clarification commit acbf784.
L4. Parent TDD: initial model missing RED; new round rule RED (52/53); server-side guess cooldown RED (54/55); first mobile row initially below fold RED; after correction first row visible at 390×844. A new lock rule RED found host could reopen admissions after starting; changed only when round exists, UI disables the control. Browser host explicitly reauthenticates after reload and recovers the same round. No production writes/deploy/push.
L5. Parent verification on this candidate: npm test 267/267, emulator 56/56 (server private reads, outsider denial, score forgery, wrong attempt, 1/s per UID, late response and concurrent duplicate), public browser 12/12 (including player reload, drag, first/last taps, host recovery, projector read-only), classic browser 58/58 with installed Chrome, configurable board browser 14/14, local SDK bundle check exit0, Git diff --check exit0. Browser screenshot inspected at /tmp/jla-live-round-player.png; no hardware/iOS/Android tests. First Chromium runner absent (exit2), corrected to installed Chrome; first host recovery test waited for automatic login and failed, corrected to explicit UI reauthentication without weakening the recovery check. Early RED tests are deliberate failures; final suites above passed.
L6. Risk: item 2 security (new RTDB read/write rules and authorization), item 3 shared existing room lock leaf now denies reopening after a round begins, item 4 concurrent answer attempts. This remains a local MVP only. Formal independent verification for lobby and round is missing; the blocked preparer did not execute probes. The host's score is a derived projection from server-stamped receipts; there is no writable player score node. Do not report independent PASS, production approval, remote device support or real-RTDB authorization. Source work was split into 350- and 400-line reviewable commits; the inherited branch chain since main remains oversized and requires a delivery plan before any publication.
