# JLA Dinámicas Bíblicas

Aplicación web estática para las dinámicas bíblicas presenciales del grupo juvenil JLA. Dos juegos —**Sopa de letras** y **Palabras desordenadas**— con administración local, ensayos, proyección, impresión y respaldos.

Sin backend, sin cuentas, sin servicios de pago y sin dependencias en tiempo de ejecución. Toda la información vive en el navegador del dispositivo.

**Publicada en:** <https://d-yanez.github.io/jla-dinamicas-biblicas/>

> **Estado: fases 1 a 4 de 10 terminadas y verificadas.** Portada, panel con PIN, modelo de actividades con borradores, motor de sopa de letras 20×20 y motor de palabras desordenadas con anagramas validados, pistas y desempates. Faltan los juegos en pantalla, los temporizadores, la impresión, la biblioteca y los respaldos (ver [Roadmap](#roadmap)).

![Portada](docs/capturas/portada.png)

---

## Ejecutar localmente

El proyecto usa módulos ES nativos, así que **no se abre con `file://`**: necesita un servidor HTTP, por la misma política de origen que aplica a cualquier módulo.

```bash
# desde la raíz del proyecto
python3 -m http.server 8080
```

Abrí <http://localhost:8080/>. Cualquier servidor estático sirve (`npx serve`, `php -S localhost:8080`, Live Server de VS Code). No hay paso de compilación ni instalación de dependencias.

## Publicar en GitHub Pages

1. Subí el contenido del repositorio tal cual (no hace falta compilar nada).
2. En GitHub: **Settings → Pages**.
3. En *Source* elegí **Deploy from a branch**.
4. Rama `main` y carpeta `/ (root)`. Guardá.
5. Esperá la publicación: queda en `https://usuario.github.io/nombre-repositorio/`.

Funciona igual publicado en una subruta porque:

- todas las rutas a archivos son **relativas** (`./src/...`, `./assets/...`), nunca absolutas;
- la navegación usa **hash** (`#/`, `#/juego/sopa`, `#/admin/config`), y GitHub Pages no reescribe rutas desconocidas—un router por *path* rompería la recarga y los enlaces profundos en subruta;
- no hay ninguna URL de CDN: todo se sirve desde el mismo repositorio.

## Verificar antes de usar

```bash
# 220 pruebas unitarias de la lógica pura (Node 22+, sin dependencias)
node --test tests/*.test.mjs

# 58 verificaciones funcionales en un navegador real (Playwright, opcional)
node tests/browser-smoke.mjs
node tests/live-public-browser.mjs

# 14 verificaciones del configurador local de tableros (Playwright, opcional)
JLA_BROWSER_CHANNEL=chrome node tests/sopa-live-browser.mjs
```

El segundo comando es una herramienta de desarrollo: levanta su propio servidor estático, recorre el flujo completo de fase 1 y falla si la consola del navegador registra un error. Requiere Playwright instalado (`npm i -g playwright && playwright install chromium`); **la aplicación publicada no lo usa**. Si en la máquina ya hay un Chrome y preferís no descargar el navegador de Playwright, elegilo con `JLA_BROWSER_CHANNEL=chrome node tests/browser-smoke.mjs`. El tercer comando hace lo mismo con la pantalla de configuración local, sin tocar la red. Las regresiones independientes de persistencia se ejecutan además con `node tests/sopa-live-independent-browser.mjs`; la recuperación después de un guardado rechazado se comprueba con `JLA_BROWSER_CHANNEL=chrome JLA_PROBE_FILTER='recovery after' node tests/sopa-live-recovery-browser.mjs`.

Para validar el sitio ya publicado, apuntalo a la URL real:

```bash
JLA_BASE_URL=https://d-yanez.github.io/jla-dinamicas-biblicas/ node tests/browser-smoke.mjs
```

Qué cubre la verificación de navegador: portada y tarjetas, `Jugar` sin actividad publicada, creación y confirmación del PIN, descarga y formato del archivo de recuperación, preferencias de tamaño y contraste, persistencia tras recarga, PIN incorrecto, cierre de sesión, importación del archivo de recuperación con PIN nuevo, rechazo de un archivo de otro dispositivo, ausencia de desborde horizontal en móvil, en fase 2: el ejemplo de sopa como borrador, el editor con diez palabras y 400 celdas, la solución coloreada con su tabla de coordenadas, la verificación de requisitos, el descarte de variantes al cambiar una palabra, la generación de tres variantes con aprobación de una, y la persistencia del borrador tras recargar; y en fase 3: el ejemplo de palabras desordenadas como borrador con tres desempates, diez soluciones y anagramas válidos, el rechazo de un anagrama con letras de más, la regeneración, la verificación de requisitos y la persistencia de las pistas tras recargar.

## Motor de sopa de letras (fase 2)

![Solución de la sopa](docs/capturas/sopa-solucion.png)

- **20×20 exacto**: la cuadrícula guarda **400 caracteres A–Z**, una letra por celda. Las palabras conservan su forma con acentos para mostrarse (`ORACIÓN`) y una forma normalizada para ubicarse (`ORACION`), de modo que una tilde nunca rompa el conteo de 400.
- **Diez ubicaciones verificadas**: cada palabra guarda inicio, fin y una de las ocho direcciones (horizontales, verticales y las cuatro diagonales, en ambos sentidos). La app **vuelve a leer** cada camino sobre la cuadrícula guardada antes de aceptarlo.
- **Variantes previsualizables**: se generan tres cuadrículas por semilla, cada una se puede ver resuelta con colores y con la tabla de coordenadas del moderador, y solo una queda **aprobada**.
- **La cuadrícula nunca se regenera**: se guarda como dato con su semilla. Jugar, imprimir, recargar o restaurar no pueden cambiarla. Si las palabras cambian, las variantes se descartan y la app lo avisa.
- **Requisitos antes de publicar**: nombre, tema, instrucciones, duración entre 10 y 120 segundos, diez palabras válidas y sin repetir, y una variante aprobada que coincida con esas palabras. Los errores se listan uno por uno. Publicar reemplaza la actividad publicada de ese juego: puede quedar una sola, y la anterior pasa a borrador.

## Configurador local de tableros (preparación multijugador)

La portada de la sopa suma un acceso secundario, **Configurar tablero local**, en la ruta exacta `#/juego/sopa/multijugador`. Esta pantalla prepara y guarda localmente diez palabras y el tablero aprobado, sin usar Firebase durante la configuración. Su botón **Continuar: crear sala de prueba** abre una pantalla separada: allí se puede crear una sala, conectar jugadores y mostrar un QR **sólo contra los emuladores locales** (ver «Lobby multijugador local»). La base real permanece bloqueada.

- **Diez palabras editables**: por defecto trae `LUCAS, ISAIAS, GRACIA, JUICIO, URGENCIA, COMA, PREDICAR, MENSAJE, TIEMPO, PAUSA` (las del tablero en vivo de 12 × 12, en ese orden) y las diez se pueden reemplazar. Los acentos se guardan para mostrar y la cuadrícula ubica la forma sin tildes. Cada palabra acepta hasta 12 letras, tiene que ser una sola palabra de letras (sin números, espacios ni signos) y no puede repetirse una vez normalizada.
- **Tablero en vivo de 12 × 12**: el tablero multijugador usa una cuadrícula de **144 celdas** para que entre completo en un teléfono (en pantalla de 360 px las celdas quedan en 26 px o más, sin desplazamiento horizontal). La **sopa clásica conserva su 20 × 20** y no comparte el tamaño: son dos constantes distintas. El servidor exige los mismos números (tamaño 12, cuadrícula de 144 letras, celdas 0..143 y palabras de hasta 12 letras).
- **Dificultad por direcciones**: **Fácil** ubica solo hacia la derecha (→) y hacia abajo (↓); **Medio** agrega las dos diagonales hacia abajo (↘ y ↙); **Difícil** habilita las ocho direcciones, incluidas las inversas. La pantalla muestra las flechas de cada nivel.
- **Tres variantes y una aprobada**: cada generación produce **tres cuadrículas distintas** con las direcciones del nivel elegido. Se adopta el set solo si las tres salen bien: si una falla, no se cambia nada. Se previsualiza cualquiera con la misma cuadrícula del editor clásico, se puede ver la solución con sus coordenadas y se aprueba una.
- **Se guarda el tablero exacto**: la variante aprobada se persiste entera (cuadrícula, ubicaciones y semilla) y **no se regenera** al recargar ni al volver a la pantalla. Cambiar una palabra o el nivel descarta las tres variantes y la aprobación, porque la cuadrícula vieja ya no corresponde.
- **Persistencia separada y honesta**: usa la clave propia de `localStorage` `jla.v2.sopa.liveSetup`, versionada, y **no** escribe en la base de actividades (IndexedDB) ni en las preferencias `jla.prefs`. Si el navegador rechaza el guardado, las palabras y el tablero aprobado siguen a la vista, la pantalla avisa que no se guardó y la aprobación se muestra como **«Aprobado en esta pantalla»**, nunca como guardada: solo una escritura confirmada por el navegador habilita el texto de tablero guardado que sobrevive a la recarga. Al leer, valida tamaño 12×12, diez palabras válidas y sin repetir (antes de mirar la cuadrícula), que cada ubicación corresponda al identificador **y** a la forma normalizada de la palabra actual, la cobertura de las palabras, el nivel y la variante aprobada; lo que no verifique se descarta con un aviso y sin borrar los textos escritos por el usuario. Un registro guardado con el tamaño anterior (20 × 20) no rompe la pantalla: se lee, se avisa que hay que generar y aprobar el tablero de nuevo, y no se publica ninguna sala con ese tablero.
- **La versión clásica sigue igual**: los dos `Jugar` de la portada, el editor y la publicación de la sopa no cambian.

> Las letras de relleno pueden formar la misma palabra por casualidad. La vista de solución muestra la ubicación que la app colocó a propósito; una coincidencia accidental no es una segunda ubicación válida.

### Firebase real (todavía sin conexión multijugador de producción)

El proyecto independiente `jla-dinamicas-biblicas` ya tiene **Firebase habilitado**, la app web **JLA Live** registrada y facturación verificada como **deshabilitada** (Spark). El primer intento de incorporación falló con `401 UNAUTHENTICATED`; después de renovar la sesión de Firebase CLI se completó correctamente. No se vinculó ninguna cuenta de facturación ni se desplegó el frontend en Firebase Hosting: el sitio sigue en GitHub Pages.

La app web tiene el ID `1:782246546380:web:f3ea59bb8563683f63ab69`. Este identificador es público y no es una credencial administrativa. Realtime Database ya existe en `us-central1`, con URL real `https://jla-dinamicas-biblicas-default-rtdb.firebaseio.com`. La consulta de reglas publicadas devolvió `.read: false` y `.write: false`, y una lectura anónima recibió `401 Permission denied`; ambas comprobaciones fueron ejecutadas por la sesión principal, sin escribir datos. La revisión independiente comparó los seis campos públicos de `firebase/client-config.public.json` contra la configuración real descargada del SDK (7/7 verificaciones estructurales), pero no pudo ejecutar comprobaciones de red bajo las restricciones de su rol. La segunda consulta independiente de facturación también quedó sin prueba por cuota; la lectura posterior a agregar Firebase de la sesión principal dio `billingEnabled: false`, y la consola mostrada por el propietario indica Spark. No es una aprobación de seguridad de todo el multijugador.

`firebase/client-config.public.json` contiene solo la configuración pública del cliente (incluida la API key pública del SDK), no tokens, contraseñas ni credenciales administrativas. Es el archivo que usa el **modo público** del lobby cuando el sitio se sirve desde Pages (ver «Modo público: encendido y publicado»). Anonymous Authentication está habilitada, pero las reglas desplegadas hoy siguen deny-all hasta desplegar `firebase/live/database.rules.json`: la autorización de salas de producción y el juego en línea siguen pendientes de ese despliegue.

La primera base ya fue creada. Estos pasos documentan su configuración inicial; **no vuelvas a crear otra instancia**:

1. Abrí [Realtime Database del proyecto JLA](https://console.firebase.google.com/project/jla-dinamicas-biblicas/database) con la cuenta autorizada.
2. Elegí **Crear base de datos** en **Realtime Database**, no en Cloud Firestore.
3. Para esta propuesta, elegí **Estados Unidos / `us-central1` (Iowa)**; la ubicación de una instancia no se puede cambiar después.
4. Seleccioná **Iniciar en modo bloqueado**, nunca modo de prueba.
5. Completá la creación y comprobá que las reglas publicadas sean las siguientes:

```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

Si aparece un pedido de vincular facturación o pasar a Blaze, cancelá ese paso: no está autorizado. No copies tokens, contraseñas ni claves privadas. Después de crear la base se debe verificar su URL real y obtener nuevamente la configuración pública del SDK; no se adivina la URL a partir del ID del proyecto.

La CLI también documenta `firebase init database` para crear la primera instancia, pero en esta etapa no se verificaron las reglas iniciales de ese flujo; por eso se usa la selección explícita de modo bloqueado en la consola. Las reglas del experimento `firebase/spark-proof/` no son reglas listas para producción y no se despliegan automáticamente. El configurador local funciona sin completar la conexión multijugador.

El siguiente paso de configuración es confirmar **Authentication → Proveedores de acceso → Anónimo → Habilitar → Guardar** en la consola de este proyecto. No habilites SMS, servicios pagos ni reglas abiertas. Habilitar un proveedor de identidad no concede permisos sobre la base: las reglas permanecen bloqueadas hasta implementar y probar los permisos de salas.

## El PIN: qué protege y qué no

El PIN de cuatro dígitos evita que alguien que toma el dispositivo entre al panel por accidente. **No es seguridad criptográfica**: cualquiera con acceso al navegador puede leer IndexedDB con las herramientas de desarrollo. Aun así el PIN nunca se guarda en claro: se almacena con PBKDF2-SHA256 (210 000 iteraciones y sal propia por registro).

- Se crea al entrar por primera vez a **Administrar** y se pide cada vez que se vuelve desde la portada. Dentro del panel no se vuelve a pedir.
- Al crearlo se ofrece un **archivo de recuperación**. Es propio de cada dispositivo y sirve para definir un PIN nuevo sin tocar las actividades.
- El PIN y su archivo de recuperación **quedan fuera de todos los respaldos JSON**, por diseño.
- Si se pierden el PIN y el archivo: las actividades siguen guardadas en el navegador, pero el panel queda inaccesible. Es la razón por la que el panel insiste en descargar el archivo.

## Motor de palabras desordenadas (fase 3)

![Editor de palabras desordenadas](docs/capturas/palabras-editor.png)

- **Diez palabras** con solución editable, anagrama editable o regenerable y **hasta dos pistas opcionales** por palabra. El orden de la lista es el orden de las rondas.
- **Multiconjunto de letras**: solución y anagrama deben tener exactamente las mismas letras, ni una más ni una menos, con la misma normalización que la sopa (mayúsculas, sin acentos, `A–Z`). El estado de cada fila se actualiza mientras se escribe: «Válido» o el motivo exacto.
- **El anagrama no puede ser igual a la solución**. La generación prefiere mover al menos dos letras y avisa cuando una palabra no admite un anagrama distinto, en vez de entregar uno trivial.
- **Tres palabras de desempate** (Principal, Reserva 1 y Reserva 2) con respuesta y anagrama válidos: requisito para publicar, igual que las diez palabras.
- **El anagrama se guarda y se muestra sin acentos**: mezclar `ORACIÓN` con sus tildes filtraría dónde va el acento.

## Configuración inicial (opcional)

Si querés que **un navegador sin datos** —la computadora de la iglesia, un perfil nuevo— abra la app con tus actividades ya cargadas, y sin pendrive:

1. Configurá los dos juegos acá y publicá lo que querés que quede listo.
2. **Administración → Configuración general → Datos y respaldo → Exportar respaldo**.
3. Guardá ese archivo como `assets/configuracion-inicial.json` y commiteá el cambio.
4. Verificá antes de publicar:

```bash
node scripts/validate-seed.mjs
```

Reglas del mecanismo:

- Se aplica **solo a un navegador sin datos**. Nunca toca un equipo que ya tiene actividades.
- Una actividad **publicada** en el archivo queda publicada (una por juego), así la iglesia abre y juega sin tocar nada. El resto entra como borrador.
- Si el archivo no existe, la app usa los ejemplos de demostración.
- El archivo **no contiene el PIN**: cada dispositivo tiene el suyo.

El script solo valida: una línea de comandos no puede escribir el IndexedDB del navegador, así que la importación real ocurre en la app.

## Cómo se juega una ronda

1. **Administrar** → publicá una actividad → portada → **Jugar**.
2. Introducción con música de espera → **Mostrar palabra** → cuenta regresiva **3 · 2 · 1**.
3. Corre el reloj con música de fondo y la palabra (o el anagrama) en pantalla.
4. En palabras desordenadas: **Pista 1 / 2** y **Descubrir una letra** a demanda. Cuando alguien la acierta, **«Acertaron: mostrar respuesta»** pausa el reloj y muestra la solución. Al llegar a `00:00` la respuesta aparece sola.
5. Tras la décima ronda: **60 segundos extra** (manual) → **Revisar soluciones** de a una → **Desempate** (sin cronómetro, con revelado a mano) → reflexión → **Gracias por participar**.

La versión abierta se muestra en el pie y en Administración. Para saber qué hay publicado:

```bash
node scripts/check-deployed.mjs
```

## Los datos

Todo se guarda en **IndexedDB** (`jla-dinamicas`), con esquema versionado y migraciones incrementales.

Las **preferencias de interfaz** (tamaño y contraste) y la **configuración local del tablero de sopa** (`jla.v2.sopa.liveSetup`) son las excepciones deliberadas: van a `localStorage`, porque su escritura es síncrona. Con IndexedDB, cambiar el contraste y recargar enseguida perdía el cambio sin ningún error; con `localStorage`, el valor queda escrito antes de que la página pueda irse. Son los usos que la especificación permite para preferencias y configuración pequeña; el tablero usa una clave propia y versionada para no mezclarse con las actividades ni con las preferencias.

> Si se borran los datos del navegador, se usa una ventana privada o se cambia de dispositivo, la información se pierde. El respaldo manual en JSON llega en la fase 7.

## Estructura

```
index.html                      app shell: meta, estilos, punto de entrada
assets/favicon.svg              llama JLA
src/
  main.js                       entrada; arranca la app
  app.js                        estado, ruteo, acciones y toda la escritura de datos
  core/                         lógica pura, sin DOM (probada por tests)
    db.js                       IndexedDB + migraciones versionadas
    pin.js                      PBKDF2: crear y verificar PIN
    recovery.js                 archivo de recuperación: construir, parsear, comparar
    prefs.js                    tamaño/contraste: normalizar, guardar y aplicar
    router.js                   rutas por hash, etiquetas, bloqueo al salir de admin
    admin-gate.js               máquina de estados de acceso al panel
    activities.js               repositorio de actividades y ejemplo inicial
    activity-model.js           modelo común, validación estricta y firma de contenido
    letters.js                  alfabeto A-Z y normalización de palabras
    random.js                   PRNG determinista por semilla
    sopa.js                     motor 20×20: ubicar, verificar, variantes
    sopa-live-setup.js          modelo del tablero local: palabras, niveles, tres variantes, aprobación
    sopa-live-storage.js        clave propia jla.v2.sopa.liveSetup con lectura y escritura protegidas
    rounds.js                   motor de rondas: etapas, reloj, revisión, extra de 60 s
    audio-plan.js               qué suena ante cada evento y cuánta tensión
    anagram.js                  multiconjunto de letras y generación de anagramas
    instructions.js             plantillas de instrucciones con la duración interpolada
    ids.js                      identificadores
  ui/                           DOM puro; sin acceso a almacenamiento
    dom.js  icons.js  fields.js  download.js  common.js  format.js
    home.js  game.js  gate.js  admin.js  security.js
    sopa-live-setup.js          configurador local: palabras, dificultad, variantes y aprobación
    draft-session.js            autoguardado, lista, apertura y duplicado (compartido)
    activity-editor.js          campos comunes y verificación de requisitos (compartido)
    sopa-admin.js               sección de sopa: palabras y variantes
    palabras-admin.js           sección de palabras: solución, anagrama, pistas y desempates
    play.js                     pantalla de juego: rondas, reloj, revisión y cierre
    audio.js                    sonidos sintetizados con WebAudio
    grid.js                     cuadrícula 20×20 con solución coloreada
  styles/
    tokens.css                  paleta JLA, tamaño, alto contraste
    base.css                    reset, tipografía, accesibilidad
    components.css              componentes visuales
tests/                          pruebas unitarias + smoke de navegador
odd/tasks/                      registro de trabajo por fase (ODD)
docs/capturas/                  capturas usadas en este README
```

### Decisiones técnicas

| Decisión | Motivo |
|---|---|
| Sin bundler ni build | Un repositorio de archivos estáticos es lo que GitHub Pages sirve mejor; cero mantenimiento de toolchain |
| Módulos ES nativos | Aislamiento real entre capas: `core/` no toca el DOM, `ui/` no toca el almacenamiento |
| Router por hash | Sobrevive a la subruta, a la recarga y al modo offline sin configuración del servidor |
| IndexedDB con migraciones | Datos estructurados, versión explícita y upgrade en sitio sin perder actividades |
| PBKDF2 en vez de PIN en claro | Aunque el PIN no sea una frontera de seguridad, una base filtrada no debe revelarlo |
| Preferencias en `localStorage`, datos en IndexedDB | Una preferencia debe sobrevivir a una recarga inmediata; IndexedDB escribe de forma asíncrona y la perdería en silencio |
| Desbloqueo solo en memoria | Recargar vuelve a pedir el PIN: el comportamiento más seguro en un notebook compartido |
| Nodes construidos por datos, nunca HTML | No hay superficie de inyección aunque un nombre de actividad traiga markup |
| Playwright solo como herramienta de desarrollo | La app publicada no tiene dependencias; el navegador se usa para verificar, no para funcionar |

## Accesibilidad y pantalla

- Tamaño de proyección **Grande** por defecto y **Normal** para pantallas chicas; escala toda la interfaz.
- **Alto contraste** independiente: no reemplaza el estilo JLA, lo refuerza.
- Foco visible siempre, enlace «Saltar al contenido», `aria-current` en la navegación del panel, errores con `role="alert"`, diálogos nativos con `Esc` y foco atrapado.
- Respeto de `prefers-reduced-motion`.

## Lobby multijugador local (fase en vivo, sólo emulador)

El modo en vivo permite crear una sala, entrar con un código de seis dígitos (hasta 30 jugadores),
ver presencia y usar una pantalla pública de solo lectura. La sala admite **tres pantallas públicas**
y **cuatro conexiones simultáneas por participante**: son cupos fijos que las reglas del servidor
reservan de a uno, así que abrir más pestañas no aumenta el cupo (la cuarta pantalla recibe
«pantalla pública completa»). En el sitio publicado, el anfitrión que entra con su cuenta de
Google autorizada lee «Anfitrión autorizado» (la frase «Cuenta demo autorizada» queda sólo para
el emulador). El anfitrión puede bloquear el ingreso,
expulsar, liberar pantallas públicas, **finalizar el juego** en cualquier momento y, ya en los
resultados, **borrar la partida**, y jugar **hasta diez rondas
seguidas en la misma sala**: una palabra del tablero aprobado por ronda, duración editable (30 s
incluidos), cada palabra una sola vez. Entre rondas se ve el **ranking acumulado parcial** (también
en la pantalla pública) y cada jugador ve su puesto y su puntaje. Corre **únicamente** contra
emuladores locales: no hay despliegue, conexión con Firebase real ni torneo. La versión clásica
sigue igual.

**Llegar y jugar (S24).** La portada tiene un acceso **Entrar a la sala en vivo**
(`#/juego/sopa/admin`) que no cambia las tarjetas clásicas de Jugar. Después de **Entrar con
Google**, si esa cuenta ya tiene una sala activa se recupera (nunca se crea una segunda) y, si
no, la sala se crea sola con el tablero aprobado en este navegador, el guardado en la cuenta o
las diez palabras de S20 en Fácil generadas al momento; en los tres casos aparecen el código, el
QR y el resumen del tablero. Aprobar un tablero en el configurador también lo guarda en la cuenta
(`hostBoards/<uid>`, ver «Los datos») en el siguiente ingreso del anfitrión.

**Finalizar y borrar sin datos que sobren (S12, S25).** **Finalizar juego** está disponible para
el anfitrión autorizado en cualquier momento, también a mitad de ronda: si hay una ronda viva
primero la cierra con el reloj del servidor y la archiva —así cuentan los aciertos ya
acreditados— y recién entonces la sala pasa a `FINISHED` y queda bloqueada (`meta/status` y
`meta/locked` en una sola escritura; el servidor sólo lo acepta del anfitrión dueño, de la lista
blanca, con la sala en `LOBBY` y sin ronda viva). La pantalla pública y la del anfitrión muestran
**Resultados finales**: podio de los tres primeros (empates incluidos) y ranking completo con el
puntaje en formato es-CL; cada teléfono termina en el agradecimiento con «Quedaste 4º de 28 ·
3.250 puntos» (S16: sin grilla, palabra, reloj, fuego, QR ni código en pantalla). Después,
**Borrar partida** pide confirmación y borra en **una sola escritura** la sala, su código y la
entrada de índice del anfitrión. Ya **no hay descarga de CSV**: la decisión de S12 de borrar todo
sigue vigente y el cálculo del ranking permanece en `buildRankingCsv` para el escenario de carga.
Spark no tiene
limpieza programada del servidor (Cloud Functions exige Blaze), así que además cada vez que el
anfitrión crea una sala se barre **su propio** índice: se borran las salas propias vencidas (sala,
código e índice) y se podan las entradas cuyo índice quedó sin sala. El barrido es acotado y de
mejor esfuerzo: nunca impide crear la sala ni toca salas de otro anfitrión. El intento de código
vencido de cada participante también se descarta junto con su código reclamado (sólo pasado el
vencimiento de 20 s: un intento fresco no se puede borrar porque saltearía el enfriamiento de 2 s).
**Liberar pantallas públicas** devuelve al anfitrión los tres cupos junto con sus registros, para
que una pantalla recargada —con un UID anónimo nuevo— no quede sin cupo.

### Probar la sala en el mismo equipo

1. Iniciá los emuladores con `node scripts/test-live-lobby.mjs --start` y, en otra terminal,
   autorizá **sólo al administrador demo local** con `node scripts/seed-live-lobby-emulators.mjs`.
   Ninguno modifica el proyecto real. Iniciá además un servidor estático sobre el repositorio,
   por ejemplo `python3 -m http.server 8080 --bind 127.0.0.1`.
2. Abrí `http://127.0.0.1:8080/#/juego/sopa/multijugador`, prepará diez palabras, generá tres
   variantes y aprobá una. Pulsá **Continuar: crear sala de prueba** y después **Entrar como
   administrador de prueba**: la sala se crea sola con ese tablero y aparecen el código, el QR y
   un resumen con la dificultad y las palabras. **Cambiar tablero** (sólo antes de la primera
   ronda) borra la sala vacía y vuelve al configurador; al regresar, la sala se crea de nuevo con
   el tablero nuevo. También se llega directo desde la portada con **Entrar a la sala en vivo**.
   La cuenta demo debe estar autorizada.
3. Copiá el enlace o QR de seis dígitos y abrilo en otro perfil/navegador **del mismo equipo**.
   Elegí alias y avatar. El administrador ve el roster y puede bloquear nuevos ingresos, expulsar,
   liberar pantallas públicas, finalizar el juego y —ya en los resultados— borrar la partida; el
   jugador conserva su lugar tras recargar. **Abrir pantalla pública** abre la vista
   de solo lectura en otra sesión. El proyector no usa el PIN clásico ni muestra soluciones
   privadas: sólo la ubicación que el anfitrión revela cuando la palabra ya terminó.
4. El anfitrión elige una de las diez palabras y fija la duración (60 segundos iniciales,
   editable entre 10 y 600 antes de empezar). **Iniciar ronda** bloquea ingresos nuevos sin opción de reabrir esa sala y publica
   sólo la cuadrícula y la palabra objetivo, nunca semilla ni soluciones. En el jugador, tocá una
   letra para elegirla y tocála otra vez para quitarla; si preferís, arrastrá desde la primera
   letra hasta la última y la línea se elige completa. Nada se envía al tocar: cuando la
   selección esté lista pulsá **Confirmar** (queda deshabilitado sin selección) y **Limpiar**
   borra lo elegido. Si las letras elegidas no forman una línea recta contigua, la app lo dice
   («Las letras elegidas no forman una línea recta.») y no envía nada. Podés ajustar el zoom.
   Una respuesta incorrecta permite reintentar sin descuento, con un intento por segundo por
   identidad verificado por las reglas del emulador. Una respuesta correcta obtiene un único
   comprobante por identidad y ronda: el tiempo del servidor decide el puntaje con
   `100 + round(900 × tiempo restante / duración)`, es decir 1000 al abrir la palabra y 100 al
   borde del cierre (S18). Un acierto **no** termina la ronda: los demás pueden seguir buscando
   la misma palabra hasta que se acabe el tiempo o el anfitrión cierre, y cada uno suma con su
   propio tiempo restante. El teléfono del que acierta lo dice («¡Correcto! +N puntos · los demás
   siguen buscando») y el anfitrión y la pantalla pública muestran cuántos la encontraron; ese
   contador es un solo entero publicado por el anfitrión, sin nombres ni respuestas. El
   anfitrión ve el puntaje derivado; el proyector sólo ve el tablero, el tiempo, el contador y el
   ranking acumulado. No se escribe una cuenta atrás cada segundo. Tras recargar, la misma
   identidad conserva su comprobante.
5. **Rondas seguidas (S13).** Cuando la ronda termina —reloj del servidor o **Terminar la ronda
   ahora**— el anfitrión pulsa **Siguiente palabra**: la ronda se archiva como copia exacta de lo
   que el servidor validó (palabra, tiempos y marcas de recepción) y se borra la ronda viva en una
   sola escritura. Recién entonces se ofrece la siguiente palabra del tablero, sin repetir ninguna
   y con un tope de diez rondas por sala. **Ver ranking** muestra el acumulado parcial; el jugador
   ve su acumulado y su puesto, también entre rondas. El servidor acepta el archivo sólo si la
   ronda ya terminó, sólo con copias iguales a los comprobantes reales y sólo una vez por índice,
   así que los puntajes siguen sin ser escribibles por nadie.
6. **Mostrar solución (S15).** Agotado el tiempo o pulsado **Terminar la ronda ahora**, el
   anfitrión dispone de **Mostrar solución**: las celdas de esa palabra —sólo de esa— quedan
   marcadas en el tablero de todos (teléfonos, pantalla pública y pantalla del anfitrión). El
   servidor sólo acepta la escritura del anfitrión dueño y autorizado, sólo con la ronda ya
   terminada (reloj del servidor o `closedAt`) y sólo si el valor es exactamente la solución
   privada de esa ronda, así que no se puede publicar una ubicación inventada ni revelar antes
   de tiempo. La revelación se escribe una sola vez, viaja al archivo en la misma escritura que
   lo crea y sigue visible entre rondas hasta que empieza la palabra siguiente. No reabre
   comprobantes ni cambia puntajes: quien no respondió a tiempo sigue sin comprobante.

7. **Música de fondo (S14).** La pantalla pública y la pantalla del anfitrión tienen
   reproductor: reproducir/pausar, **Siguiente pista**, volumen y bucle. Arranca en pausa y muda
   porque los navegadores bloquean el autoplay; el volumen se recuerda en ese navegador
   (`localStorage`, clave `jla.v2.live.music.volume`). Las cuatro pistas instrumentales (la de suspenso, «Horror Suspense», suena por defecto) están
   incluidas en `assets/audio/`, son de dominio público (CC0 1.0) y sus créditos, fuentes y
   tamaños están en `assets/audio/CREDITS.md`; se sirven desde el mismo sitio, sin CDN. El
   teléfono del jugador no tiene reproductor ni pide esos archivos.

8. **Final sin salida (S16).** Cuando la partida termina o la sala se borra, el anfitrión cierra
   la sala, la identidad es expulsada o la sala vence, el jugador y la pantalla pública ven una
   pantalla final con «¡Gracias por tu participación!» (el jugador también ve su puntaje y puesto
   finales cuando se conocen). Esa vista no tiene **Volver al inicio**, ni enlaces a los juegos
   clásicos, y el logo del encabezado no navega mientras se está en una ruta de jugador o de
   pantalla pública. El anfitrión conserva su **Volver al inicio**.

9. **Pista de los últimos segundos (S17, S29).** Cuando quedan cinco segundos, el navegador del anfitrión
   publica solo —una única escritura, no una por segundo (S7)— una o dos celdas de la palabra
   elegidas al azar y separadas entre sí por al menos una letra; con palabras de tres letras o
   menos publica una sola celda, y nunca la palabra entera. Las celdas quedan marcadas en el
   tablero de los teléfonos que no la encontraron y en la pantalla pública, con un borde
   punteado propio, distinto del de la solución revelada. El servidor sólo acepta la escritura
   del anfitrión dueño y autorizado, sólo desde `openedAt + durationMs - 5000` (los últimos cinco
   segundos), como máximo dos celdas, cada una de la lista privada de celdas de esa palabra, y
   una sola vez por ronda. La
   pista vive dentro de la ronda viva, así que desaparece cuando empieza la palabra siguiente;
   no reabre intentos ni cambia puntajes. El temporizador se agenda con el reloj del servidor y
   se re-evalúa al reconectar.

10. **Fuego del temporizador (S22).** Junto al reloj, el teléfono dibuja una llama chica y la
   pantalla pública una grande; el anfitrión no la tiene. Se calcula en el navegador con el
   `openedAt`/`durationMs` que el servidor ya publicó: encoge y pasa de amarillo a naranja y a
   rojo con el tiempo que queda, parpadea más rápido en los últimos cinco segundos y termina en
   brasa con humo; se enciende un instante cuando aparece la pista de los últimos segundos y al acertar
   el jugador. No escribe nada en Firebase ni pide datos por segundo (S7): un solo bucle de
   animación de CSS y propiedades personalizadas se detiene al terminar la ronda o al cerrar la
   vista. Con «reducir movimiento» (`prefers-reduced-motion`) no hay parpadeo, destello ni
   confeti en movimiento, sólo cambios de tamaño y color.

11. **Sonido del acierto (S21).** Sólo en el teléfono del jugador: al acertar se sintetiza con la
   Web Audio API un motivo original de tres notas ascendentes (menos de un segundo, sin archivos
   de audio ni red), aparece un confeti de DOM/CSS con «¡Correcto! +N» y, donde el equipo lo
   soporte (Android; iPhone no tiene `navigator.vibrate`), vibra un instante. Al fallar suena sólo
   una nota grave, corta y suave, sin castigo. El `AudioContext` se crea dentro del toque de
   **Confirmar**, que es lo que iOS exige para dejar sonar. El botón 🔇/🔊 de 44 px silencia sonido y
   vibración y se recuerda en ese navegador (`localStorage`, clave `jla.v2.live.feedback.muted`).
   La pantalla pública y el anfitrión nunca reproducen este audio; la música de fondo de S14 no
   cambia.

12. En el modo emulador el QR contiene `127.0.0.1`: **no sirve desde un teléfono físico distinto**.
   Lo comprobado es un navegador con viewport móvil en este equipo (360x640 y 390x844, sin
   desborde horizontal y con objetivos táctiles de al menos 44 px), jugando dos rondas seguidas. El modo público arma el
   enlace del sitio publicado, sin loopback y sin `?modo=emulador` (ver «Enlaces y textos por
   modo»), pero sigue apagado: no uses estas rutas como evento real.

Las rutas requieren `?modo=emulador` y loopback; sin ese modo o en un host público fallan
cerradas. El modo público está preparado pero **apagado** (ver «Modo público», más abajo).
La pantalla clásica y el configurador no cargan el SDK hasta iniciar una acción Live.
Las reglas reales siguen deny-all. El test integral reproducible (emuladores exclusivos,
Playwright y Chrome instalados) es `node tests/live-lobby-ui-browser.mjs` dentro de
`firebase emulators:exec --only auth,database --project demo-jla-live-lobby` desde
`firebase/live/`; comprueba las tres vistas, QR, ingreso, presencia, dos rondas seguidas con
ranking acumulado parcial, recarga, expulsión, finalización con podio y borrado sin descarga.
El anfitrión finaliza el juego cuando quiere (también a mitad de ronda): la pantalla pública muestra
el podio y el ranking completo, cada teléfono su puesto y su puntaje, y **Borrar partida** borra la
sala sin descarga. Al borrarla, participantes y pantalla pública quedan en el agradecimiento con
«¡Gracias por tu participación!» y «La partida terminó» (o «el anfitrión liberó esta pantalla
pública»), sin enlaces de salida.
La validación de seguridad independiente sigue pendiente: estos resultados locales **no**
autorizan publicar reglas ni conectar participantes físicos.

### Cómo se ejecuta

```bash
# 1) Bundles locales del SDK (Firebase App/Auth/Database y QR). Requiere las dependencias
#    exactas ya fijadas en devDependencies; no usa CDN ni instala nada.
node scripts/build-live-sdk.mjs          # genera src/vendor/jla-live-*.js + manifiesto
node scripts/build-live-sdk.mjs --check  # falla si los bundles quedaron desactualizados

# 2) Sólo emuladores, si querés sembrar el administrador a mano
node scripts/test-live-lobby.mjs --start

# 3) Suite del lobby contra los emuladores (auth 9299, database 9200, hub 9400)
node scripts/test-live-lobby.mjs                       # corre y sale con el código de la suite
node scripts/test-live-lobby.mjs --dry-run             # imprime el comando exacto, no ejecuta
node scripts/test-live-lobby.mjs --test-timeout 60000  # límite por prueba (vencer = FALLAR)

# 4) Habilitar un administrador en el emulador (bypass del dueño, nunca la nube)
node scripts/seed-live-lobby-emulators.mjs            # firma el host demo y lo habilita
node scripts/seed-live-lobby-emulators.mjs --print    # sólo muestra el UID
```

El runner exige el proyecto **exacto** `demo-jla-live-lobby` y los puertos loopback fijos. Si un
puerto está ocupado se detiene y lo informa: no mata procesos ni reasigna puertos. La suite corre
de a **un archivo** (`--test-concurrency=1`) porque los archivos de la suite comparten namespace y cada
uno limpia la base antes de cada prueba; en paralelo se pisarían entre sí. Cada prueba tiene un
límite finito: al vencer falla, nunca se salta ni se convierte en éxito.

### Cierre de las pruebas en Node (limitación conocida del SDK)

En Node, `initializeAuth` programa un temporizador interno de refresco de token (`ProactiveRefresh`)
que **sobrevive a `deleteApp`**: el proceso de pruebas termina las aserciones y se queda esperando
ese temporizador (medido: 6 s de espera con sólo `deleteApp`, salida natural en 190 ms cuando la
sesión efímera se cierra antes). Por eso el arnés de pruebas —sólo el arnés— cierra cada sesión
efímera del proyecto demo con la API pública `signOut` antes de borrar la app, y limita ese cierre
con un vencimiento propio; nunca toca sesiones ajenas ni el proyecto real. Si ese cierre falla,
se intenta borrar la app igualmente y se propaga el error: no se convierte en éxito silencioso.
`dispose()` del cliente
no cierra sesión y la identidad persistida (administrador, jugador, espectador) no se modifica.

Esto no es un arreglo del SDK ni del producto. La recarga, la navegación fuera de la sala y la
reconexión del transporte se comprueban además en el navegador del piloto local. No se afirma
compatibilidad con dispositivos físicos ni autorización de seguridad para producción.

### Prueba mínima de identidad en navegador

`tests/live-lobby/browser-probe.mjs` usa el SDK local y un navegador real instalado para
comparar la identidad anónima antes y después de recargar el mismo origen/contexto, sin
cerrar sesión ni limpiar el almacenamiento. No implementa pantallas ni valida dispositivos físicos.
Ejecutala con los otros emuladores apagados:

```bash
cd firebase/live
../spark-proof/node_modules/.bin/firebase emulators:exec --only auth,database \
  --project demo-jla-live-lobby "node ../../tests/live-lobby/browser-probe.mjs"
```

Requiere Playwright ya instalado y Chrome (`JLA_BROWSER_CHANNEL=chrome`, predeterminado).
`--check` valida el entorno demo/loopback sin abrir navegador ni importar Firebase;
`--help` explica el uso. Un resultado fallido conserva código de salida distinto de cero.
El servidor HTTP temporal y el navegador se cierran al terminar, incluso ante fallas.

### Contrato para la pantalla (T2)

El contexto predeterminado usa un nombre de app estable por proyecto y rol, para recuperar
la identidad anónima al recargar. Clientes simultáneos del mismo contexto comparten una
instancia: `dispose()` libera su propietario y desconecta/borra la app sólo al liberar el
último, sin cerrar la sesión persistida. `instanceKey` permite representar explícitamente
otro dispositivo/contexto (las fixtures de Node usan claves separadas).
Un miembro existente puede reingresar a una sala bloqueada sin cambiar alias ni butaca;
`resumeMembership(client, roomId)` también valida cierre, vencimiento y expulsión y registra
la presencia. Ninguno de los dos habilita jugadores nuevos en una sala bloqueada.

`src/live/lobby/index.js` es el único punto de entrada. Los módulos de datos son puros; el SDK real
se carga con `import()` dinámico sólo al crear el cliente.

| Operación | Uso |
|---|---|
| `createLiveClient({ mode, hostname, origin, basePath, role })` | resuelve el modo (`emulator` o `publico`) y crea el cliente. Roles: `admin` (persistencia de sesión), `player` (persistencia local) o `viewer` (sólo memoria) |
| `signInHost()` / `signInPlayer()` / `signInViewer()` | sesión del anfitrión (credencial demo en el emulador, Google real en modo público) y sesiones anónimas de jugador y pantalla |
| `createRoom({ setup, title })` | publica la variante **aprobada** (12×12, diez palabras) y devuelve `{ roomId, code, meta }` |
| `recordCodeAttempt()` / `lookupCode(code)` | intento aceptado con reloj del servidor y búsqueda del código exacto |
| `joinRoom({ code, alias, avatar })` | butaca + membresía atómicas, con reintento acotado de butaca |
| `joinViewer({ code })` | espectador sin butaca |
| `registerPresence(roomId)` | `onDisconnect` antes de estar online; devuelve `{ connectionId, clear() }` |
| `setLocked(roomId, bool)` / `kick(roomId, uid)` / `close(roomId)` / `finishGame(roomId)` | administración: expulsión = ban + butaca liberada + membresía borrada, todo junto; `finishGame` cierra la partida (sólo el anfitrión) |
| `deleteRoom({ roomId, code })` | fin de partida: sala, código e índice del anfitrión en una sola escritura, idempotente y sin descarga |
| `releaseViewers(roomId)` | libera los tres cupos públicos con sus registros (sólo el anfitrión) |
| `clearStaleCodeAttempt()` | descarta el intento propio vencido (más de 20 s) con su código reclamado |
| `startRound(roomId, { wordId, durationMs })` | abre una ronda con una palabra no usada del tablero aprobado (máximo diez por sala) |
| `closeRound(roomId)` | cierra la ronda viva antes de tiempo con el reloj del servidor; corta los envíos |
| `archiveRound(roomId)` | copia al ranking lo que el servidor validó y borra la ronda viva en una sola escritura; sólo con la ronda terminada |
| `advanceRound(roomId, { wordId, durationMs })` | archiva la ronda terminada y abre la siguiente |
| `submitAnswer(roomId, start, end)` / `roundScore(round, receipt)` | intento + comprobante propios y puntaje derivado del tiempo del servidor |
| `listRoundWords(roomId)` | palabras del tablero con `used: true|false` (sólo el anfitrión) |
| `subscribeRound` / `subscribeRoundArchives` / `subscribeOwnReceipt` / `subscribeRoundReceipts` | ronda viva, ranking acumulado (todos los roles), comprobante propio y comprobantes de la ronda para el anfitrión |
| `buildRankingCsv(entries)` | CSV del ranking (BOM, acentos, empates, sin fórmulas): cálculo puro que usa el escenario de carga; la interfaz ya no descarga archivos (S25) |
| `buildFinishUpdate({ roomId })` / `buildCumulativeRanking({ archives, roster })` | fin de juego (`FINISHED` + candado) y ranking acumulado con posiciones compartidas en empate; suma sólo comprobantes del servidor |
| `podiumEntries(ranking)` / `resultLine({ ranking, uid })` | podio de los tres primeros con empates y línea «Quedaste 4º de 28 · 3.250 puntos» (es-CL) |
| `subscribeLobby(roomId, cb)` / `subscribeOwnMember` / `subscribePresence` | devuelven `unsubscribe`. Tres listeners acotados, nunca sobre la raíz |
| `dispose()` | cierra listeners y la app del SDK |
| `liveRoomLinks({ mode, origin, basePath, code })` | enlace de ingreso y de pantalla según el modo: emulador con `?modo=emulador`, público en el sitio publicado |
| `lobbyCopy(mode)` | textos de la pantalla según el modo (aviso de emulador o texto neutro con Google) |
| `buildJoinUrl`, `createJoinQrDataUrl`, `readQrFromImageData` | enlace y QR locales (el QR es opcional y se descarga aparte) |

### Modelo de datos (todo bajo hojas exactas)

`allowlist/<uid>` · `hostBoards/<uid>` · `hostRooms/<uid>/<roomId>` · `codeAttempts/<uid>` · `roomCodes/<code>` · `rooms/<roomId>/{meta,board,seats,members,viewerSlots,viewers,presence,bans}` · `rooms/<roomId>/round/{public,private,attempts,receipts}` (la ronda viva) · `rooms/<roomId>/rounds/<0..9>/{schema,target,openedAt,durationMs,receipts}` (las archivadas) · `rooms/<roomId>/usedWords/<PALABRA>`.
Las reglas (`firebase/live/database.rules.json`) son la autoridad: sin `.write` en contenedores, sin
campos inventados, con reciprocidad entre butaca y membresía (cada una exige el valor de la otra en
la misma escritura) y entre el cupo de pantalla y el registro del espectador, y con el
`createdAt`/`joinedAt` del servidor. La presencia ocupa cupos fijos `c0`..`c3` y el registro de
espectador lleva su `slot`, que debe coincidir con `viewerSlots/<slot>/uid`. Las lecturas compartidas
de miembro y espectador (sala, butacas, miembros, espectadores, presencia y ronda pública) vencen
con la sala; la del anfitrión no, para que pueda verla y cerrarla.
Rondas seguidas (S13): la ronda viva sólo se borra entera y sólo cuando el servidor ya pasó su
`openedAt + durationMs` o el anfitrión escribió `public/closedAt`; el archivo de cada ronda exige
que esa ronda desaparezca en la misma escritura, copias iguales a los comprobantes reales y una
sola vez por índice `0..9`; la apertura exige al menos un índice libre (tope de diez) y que la
palabra no esté en `usedWords`, que se marca en la misma escritura. Con `public/closedAt`
presente, las reglas de intentos y comprobantes rechazan envíos nuevos.
El fin de partida añade tres reglas de borrado exclusivas del anfitrión dueño (sala entera con
`!newData.exists()`, código con el mismo `hostUid` y su `hostRooms`), la liberación recíproca de
cupos públicos y el descarte de intentos de código vencidos. Como en Realtime Database una regla
de escritura en un padre concede también las escrituras hijas, el borrado de la sala exige
`!newData.exists()`: el anfitrión sólo puede borrar hojas de **su propia** sala, nunca escribir
datos nuevos en ella.

### Tablero guardado del anfitrión (S23/S24, T6f)

`hostBoards/<uid>` guarda el **último tablero aprobado** de esa cuenta: el mismo artefacto
validado de 12 × 12 que viaja a `rooms/<roomId>/board` (cuadrícula de 144 letras, diez
ubicaciones, semilla y dificultad), las diez palabras normalizadas y una marca de tiempo del
servidor. Es **un solo registro por cuenta, de unos pocos KB**, y se reemplaza entero en cada
aprobación.

- **Quién**: sólo lo lee y lo escribe el anfitrión Google de la lista blanca cuyo UID coincide
  con `$hostUid`. Jugadores, pantallas públicas, otros anfitriones y cuentas Google fuera de
  `allowlist` reciben `PERMISSION_DENIED`; sin lectura del nodo raíz no se puede enumerar.
- **Forma**: las reglas repiten los límites del tablero de la sala (12 × 12, 144 letras,
  diez palabras de hasta 12 letras, índices `0`..`9`, fila/columna `0`..`11`), exigen
  `updatedAt === now` (marca del servidor) y **prohíben campos extra** en cada palabra,
  ubicación e inicio: no entra un registro más grande que el tablero.
- **Borrado**: el anfitrión no puede borrarlo desde la aplicación y **el fin de partida no lo
  toca**. Es el único dato de juego persistente además de `allowlist` (S12). Para eliminarlo,
  la persona dueña del proyecto entra a la consola de Firebase → Realtime Database → Datos y
  borra `hostBoards/<UID>`.
- **Para qué**: quien aprobó un tablero puede entrar desde otra computadora y jugar sin volver
  a configurarlo. Al entrar con Google la sala se crea sola con el tablero aprobado en este
  navegador; si no hay, con el guardado en la cuenta; si tampoco hay, con las diez palabras de
  S20 en Fácil generadas y aprobadas al momento.

### Modo público: encendido y publicado (T3/T7)

El lobby tiene **exactamente dos modos**, decididos en un solo lugar (`src/live/lobby/config.js`).

- **`emulator` (emulador)** es el de siempre, sin cambios: `?modo=emulador`, host loopback
  (`localhost`, `127.0.0.1`, `::1`), proyecto `demo-jla-live-lobby` y emuladores locales en
  `127.0.0.1:9299` y `127.0.0.1:9200`.
- **`publico`** sólo existe cuando la página está en el origen y la ruta publicados exactos
  (`https://d-yanez.github.io/jla-dinamicas-biblicas/`) **y** el interruptor de compilación
  `LIVE_PUBLIC_ENABLED = true`. En ese modo el cliente usa la base real **sin ninguna llamada a
  los emuladores**, y el anfitrión entra con Google real: `signInWithPopup` y, si el navegador
  lo bloquea (móvil), `signInWithRedirect`. Jugadores y pantallas públicas siguen siendo
  anónimos en los dos modos.
- **Hoy está encendido**: el interruptor vale `true` en el repositorio (`src/live/lobby/config.js`),
  así que el sitio publicado resuelve el modo público. Ningún enlace habilita el modo público: no
  hay parámetro que lo fuerce, y otro origen, otra ruta, el proyecto demo o un host local fallan
  cerrados con su propio mensaje. El interruptor sigue siendo el único punto de decisión: con
  `LIVE_PUBLIC_ENABLED = false` el sitio vuelve a fallar cerrado con «El modo en vivo todavía no
  está habilitado».

Antes de encenderlo, la persona dueña del proyecto completó estos pasos **manuales** (el código
no los hace y nunca escribe una lista de permisos):

1. **Proveedor Google**: consola de Firebase → Authentication → *Sign-in method* → Google →
   habilitar. No se toca facturación.
2. **Dominio autorizado**: Authentication → *Settings* → *Authorized domains* → agregar
   `d-yanez.github.io`.
3. **Lista de anfitriones**: Realtime Database → *Datos* → crear `allowlist/<UID>` con el valor
   `true` por cada cuenta que pueda crear salas. El UID lo muestra la propia pantalla cuando la
   cuenta no está autorizada; la aplicación no se auto-habilita.
4. **Interruptor**: poner `LIVE_PUBLIC_ENABLED = true` en `src/live/lobby/config.js` (es el valor
   comprometido hoy).

Las reglas del servidor no cambian: siguen exigiendo `allowlist/<uid> === true` y el proveedor
`google.com` para crear salas, y siguen negando todo a participantes y pantallas. El interruptor no
publica reglas ni despliega el sitio: son dos despliegues distintos.

#### Reglas desplegadas y reversión

El modo público está **encendido en el código**; las reglas del servidor se despliegan aparte, desde
`firebase/live` hacia el proyecto real `jla-dinamicas-biblicas`:

```bash
cd firebase/live
../spark-proof/node_modules/.bin/firebase deploy --only database --project jla-dinamicas-biblicas
```

La reversión tiene dos mitades, y se aplican las dos:

1. **Reglas cerradas**: `firebase/live/database.rules.deny-all.json`
   (`{"rules": {".read": false, ".write": false}}`) es el archivo de vuelta atrás. Para desplegarlo,
   apuntar temporalmente `database.rules` de `firebase/live/firebase.json` a ese archivo y correr el
   mismo `firebase deploy --only database --project jla-dinamicas-biblicas`; o pegar su contenido en
   la **consola** → Realtime Database → *Reglas* → *Publicar*. Después se restaura
   `"rules": "database.rules.json"` para que el repositorio siga apuntando a las reglas de trabajo.
2. **Cliente**: revertir el commit que puso `LIVE_PUBLIC_ENABLED = true`, con lo que el sitio
   publicado vuelve a fallar cerrado, y republicar el sitio (Pages publica desde `main`).

Con las dos mitades aplicadas el servicio real queda cerrado para todos, que es el estado anterior
a la publicación.

#### Enlaces y textos por modo (T4)

El modo resuelto decide el enlace, el QR y los textos. La función pura es
`liveRoomLinks({ mode, origin, basePath, code })` (`src/live/lobby/links.js`) y la usan tanto el
enlace visible como el QR del anfitrión:

| Modo | Enlace de ingreso | Pantalla pública |
| --- | --- | --- |
| `emulator` | `http://127.0.0.1:8080/#/juego/sopa/sala/000042?modo=emulador` | `…/#/juego/sopa/pantalla/000042?modo=emulador` |
| `publico` | `https://d-yanez.github.io/jla-dinamicas-biblicas/#/juego/sopa/sala/000042` | `https://d-yanez.github.io/jla-dinamicas-biblicas/#/juego/sopa/pantalla/000042` |

- El modo público **nunca** comparte loopback ni `?modo=emulador`: usa el origen y la ruta
  publicados que ya exigió la configuración, así que el enlace se puede abrir desde un teléfono y
  el QR codifica exactamente ese enlace (S9). El modo emulador conserva su enlace de siempre.
- El modo sin resolver (con el interruptor apagado, p. ej. al revertir) no arma enlaces.
- Los textos salen de `lobbyCopy(mode)` (`src/live/lobby/copy.js`): el emulador mantiene «Piloto
  local · Firebase emulado», su aviso de localhost y **Entrar como administrador de prueba**; el
  sitio publicado usa texto neutro, sin «emulado», y el anfitrión ve **Entrar con Google**.
- Si la cuenta del anfitrión no está en `allowlist/<uid>`, el sitio publicado muestra el UID en un
  campo de sólo lectura con el botón **Copiar UID** y el paso manual; la aplicación nunca escribe
  la lista. En el emulador se conserva el mensaje del sembrado local.

`node tests/live-public-browser.mjs` comprueba esto **sin tocar Firebase real**: intercepta con
Playwright el origen publicado, sirve el checkout local y reescribe sólo en la prueba la respuesta
de `src/live/lobby/config.js` para que el interruptor llegue apagado al navegador (no hay override
de producción ni parámetro de enlace) y verifica que (a) las rutas Live fallan cerradas con «El modo
en vivo todavía no está habilitado» y no piden ningún recurso de Firebase ni de Google —todo pedido
a `firebaseio.com`, `firebaseapp.com`, `googleapis.com`, `gstatic.com` o `google.com` se aborta y se
informa como fallo—, (b) la portada y los juegos clásicos siguen funcionando en ese origen sin
cargar el SDK (S5), (c) los textos públicos y el UID copiable, (d) el QR codifica exactamente el
enlace publicado y (e) 360x640 y 390x844 no desbordan. Las comprobaciones de móvil en emulador
(ingreso y ronda) viven en `tests/live-lobby-ui-browser.mjs`.

### Carga y cuotas Spark (evidencia local)

`scripts/load-live-lobby.mjs` corre un escenario completo con el **cliente real** y el **SDK real**
(no dobles) contra los emuladores y mide cuotas: el anfitrión crea la sala, **30 jugadores entran
en paralelo** con `joinRoom` (cada uno con su sesión anónima), se registra **una pantalla pública**
y la presencia de los 31 participantes, se juegan **diez rondas seguidas en la misma sala** (una
palabra por ronda de 30 s, los 30 envíos por ronda, cierre y archivo del anfitrión; la primera
ronda con 15 aciertos al primer intento y 15 con un reintento previo), el **jugador 31 recibe
`LIVE_ROOM_FULL`**, una palabra repetida se rechaza con `LIVE_WORD_ALREADY_USED`, una ronda once con
`LIVE_ROUNDS_EXHAUSTED` y el fin de partida arma el **ranking acumulado** en memoria y borra todo
(sin descargar ningún archivo: el escenario de carga también usa `buildRankingCsv`). Son 872
afirmaciones: butacas distintas (0..29), cero membresías duplicadas, cada comprobante puntuado una
sola vez por ronda, cada ronda archivada en su índice con sus 30 comprobantes, sala/código/índice
inexistentes después del borrado y 0 B guardados. Toda espera tiene vencimiento, así que la corrida
no puede quedar colgada.

```bash
node scripts/load-live-lobby.mjs --help       # uso
node scripts/load-live-lobby.mjs --dry-run    # plan y comando exacto; no importa el SDK
(cd firebase/live && ../spark-proof/node_modules/.bin/firebase emulators:exec \
  --only auth,database --project demo-jla-live-lobby \
  "node ../../scripts/load-live-lobby.mjs")
```

Dos corridas completas (repetible: mismos conteos, tiempos con variación normal):

| Medición en el emulador | Corrida 1 | Corrida 2 |
| --- | --- | --- |
| afirmaciones | 872/872 | 872/872 |
| ingreso `joinRoom` p50 / p95 (30 en paralelo) | 395 / 698 ms | 440 / 862 ms |
| presencia de los 31 | 111 ms | 97 ms |
| diez rondas (apertura + 30 envíos + cierre + archivo) | 14 988 ms | 15 202 ms |
| corrida completa | 16 828 ms | 17 242 ms |
| conexiones simultáneas del SDK (pico) | 32 de 100 | 32 de 100 |
| guardado en el punto máximo (10 rondas) | 37,3 kB de 1 GB (0,0037 %) | 37,2 kB (0,0037 %) |
| archivo de las diez rondas | 14,7 kB | 14,7 kB |
| guardado después de terminar y borrar | 0 B | 0 B |
| descarga **medida** de la partida de 10 rondas | 6 678 kB | 7 222 kB |
| descarga por ronda (medida) | 401 kB | 402 kB |
| descarga con sobrecarga ×2 | 13 355 kB | 14 443 kB |
| partidas de 10 rondas por mes con 10 GB | ~748 | ~692 |

Una tercera corrida (mismo árbol) dio 872/872 afirmaciones, 7 289 kB de contenido, 14 577 kB con
×2, 686 juegos/mes y 37,3 kB de guardado pico: la parte de las rondas es estable (401,6–401,8 kB
por ronda) y la variación viene del fan-out de ingreso y presencia (2,6–3,3 MB).

**Método.** (a) Conexiones: se cuentan las instancias de app del SDK vivas a la vez; cada una
abre su propia conexión de Realtime Database (anfitrión + 30 jugadores + 1 pantalla = 32).
(b) Guardado: tamaño JSON de `rooms/<sala>` + `roomCodes/<código>` + `hostRooms/<anfitrión>/<sala>`
leídos con el bypass del dueño, en el punto más alto (con la ronda viva, al final de la décima) y
después del borrado. (c) Descarga: el arnés de pruebas envuelve `onValue` y `get` del SDK y suma
los bytes JSON de **cada valor entregado** en cada ruta que el cliente realmente abre
(`subscribeLobby`: meta + miembros + presencia; `round/public`; `rounds` —el ranking acumulado—
para todos los roles; `round/receipts` del anfitrión; comprobante y membresía propios del jugador,
más las lecturas de una vez), con **×2 de sobrecarga conservadora** de protocolo; queda fuera TLS,
el apretado, los reintentos de red y el costo de la descarga del propio ranking. Los términos
dominantes de la partida son el ranking acumulado reenviado completo en cada ronda (≈2,4 MB), el
fan-out de presencia (≈1,8 MB) y el de miembros (≈0,6–1,2 MB); la ronda en sí cuesta ≈317 kB de
`round/public` y ≈717 kB de comprobantes al anfitrión.

**Sin extrapolación.** Las diez rondas se juegan de verdad en una sola sala: no se multiplica una
ronda por diez ni se duerme 30 s por ronda. La duración de 30 s no escribe nada por segundo (el
reloj lo calcula el cliente, S7), así que alargarla sólo alarga la ventana, no los bytes. El tope
de diez rondas y la palabra única son reglas del servidor, no una convención del cliente: la ronda
once y la palabra repetida se rechazan (el script lo comprueba contra el emulador).

**Por qué el acumulado se reenvía completo.** Cada ronda archivada es un hijo nuevo de
`rooms/<sala>/rounds` y Realtime Database entrega el nodo entero a cada oyente cuando cambia; con
diez rondas y 31 clientes eso son ≈2,4 MB de la partida. Una optimización posible es escuchar cada
índice por separado cuando exista una API estable de descubrimiento de índices; no se hizo para no
agregar estado frágil al cliente.

**Límites de esta evidencia.** Son mediciones del emulador: la latencia **no** es la de una red
real y los bytes son de contenido, no la descarga facturada. No hay teléfonos, Wi-Fi ni hardware
real (T6), no se abrió facturación y nada de esto autoriza publicar reglas ni encender el modo
público. Spark (100 conexiones simultáneas, 1 GB guardado, 10 GB/mes descargados) queda lejos en
conexiones y guardado; lo que acota una partida es la descarga, dominada por el fan-out de
presencia y membresías al ingresar.

### Límites de esta fase (declarados, no resueltos)

- **Cupos fijos, no cuotas por persona**: tres pantallas públicas y cuatro conexiones por
  participante son el tope de esta fase. Abrir más pestañas recicla el cupo de conexión más viejo
  en lugar de crear uno nuevo; una cuarta pantalla pública se rechaza. El número de participantes
  sigue acotado por las 30 butacas, y el conjunto de salas simultáneas no está acotado por reglas.
- **Limpieza manejada por el cliente**: Spark (sin facturación) no ofrece limpieza programada, así
  que la partida se borra desde el navegador del anfitrión y el barrido de salas vencidas ocurre al
  crear una sala nueva. Si el anfitrión nunca vuelve a crear una sala, los datos de la partida
  anterior quedan guardados hasta que los borre o venzan (24 h de lectura para participantes).
- **El tablero guardado sobrevive al fin de partida**: `hostBoards/<uid>` es el único dato de juego
  persistente además de `allowlist` (unos pocos KB por cuenta, reemplazado en cada aprobación).
  El fin de partida no lo borra: se elimina desde la consola de Firebase
  (Realtime Database → Datos → borrar `hostBoards/<UID>`).
- La expulsión banea **ese UID en esa sala**. Un UID anónimo nuevo no queda cubierto: no hay
  anti-evasión por identidad (se resolverá con el proveedor real y reglas de sesión).
- La puerta del código es **por UID** (2 s entre intentos, 20 s de validez): reduce la adivinación,
  no es anti-abuso global contra muchas identidades ni reemplaza App Check.
- Una butaca por UID **por sala**; el aislamiento entre salas es de datos (un jugador de una sala no
  lee ni escribe otra), no una regla de "una sola sala activa por persona".
- El estado de la sala sólo distingue `LOBBY` y `GAME_CANCELLED`: las rondas viven en
  `round/` (la viva) y `rounds/<0..9>/` (las archivadas), no en `meta/status`.
- El proveedor Google real y el bootstrap del UID real son un paso humano posterior (ver
  «Modo público»): en el emulador se sigue probando con la credencial falsa. No se probó OAuth
  real ni Safari/hardware.
- Los enlaces y el QR del modo público ya son alcanzables desde un teléfono, pero **no se probó
  hardware real**: anfitrión, jugadores, proyector, reconexión y carga de 30 participantes en
  dispositivos físicos siguen pendientes (T6). Los límites de Spark tienen una medición local
  acotada («Carga y cuotas Spark»), no una prueba de red real.
- Sin despliegue todavía desde esta unidad: el modo público ya está encendido en el código y las
  reglas se despliegan con el comando documentado; hasta ese despliegue el servicio real sigue
  deny-all. El cliente no lee credenciales, configuración privada ni logs de autenticación.

### Diagnóstico del ciclo de vida (sólo emulador)

Herramienta de **diagnóstico**, no una prueba de seguridad ni una función aprobada: mide qué handle
queda *referenced* después de la limpieza (`goOffline` + `deleteApp`) y a qué pila de creación
pertenece. No arregla nada y no cambia reglas, cliente ni ayudantes.

```bash
node scripts/diagnose-live-lobby-lifecycle.mjs --check    # valida el entorno; no importa el SDK
node scripts/diagnose-live-lobby-lifecycle.mjs --dry-run  # muestra los comandos y el plazo

# La corrida real necesita los emuladores ya levantados (auth 9299, database 9200):
(cd firebase/live && ../spark-proof/node_modules/.bin/firebase emulators:exec \
  --only auth,database --project demo-jla-live-lobby \
  "node ../../scripts/diagnose-live-lobby-lifecycle.mjs")
```

- Exige el proyecto **exacto** `demo-jla-live-lobby`, `127.0.0.1:9299` y `127.0.0.1:9200`; con
  cualquier otro entorno sale con `2` **antes** de importar el SDK, y nunca toca Firebase real.
- Cuatro modos, cada uno en su **propio proceso**: `baseline` (sólo Auth), `auth-db` (conexión a
  Database + un intento de código propio real con `serverTimestamp` + el orden actual
  `goOffline` → `deleteApp`), `owner-fetch` (sólo REST con bypass del dueño, cuerpo drenado, sin SDK)
  y `signout-experiment` (`signOut` público antes de borrar la app).
- `async_hooks` se engancha **antes** de importar Firebase: se listan los temporizadores con
  `hasRef` y su pila de creación (sólo rutas), y los sockets con constructor y extremos local/remoto;
  nunca objetos del SDK, tokens, registros de Auth ni el entorno completo.
- Plazo duro de **6 s por modo** (máximo 24 s en total), medido desde el padre. Al vencer se informa
  `FAIL 124` y se envía `SIGTERM` **sólo a ese hijo**; no hay force-exit, ni `unref` de handles, ni
  kill general. Si un modo no termina solo, ese es el hallazgo, no un verde.
- Códigos de salida: `0` todos los modos base terminaron solos; `1` algún modo base no terminó o
  falló (hallazgo del diagnóstico, **no** aprobación de la función); `2` entorno o uso incorrecto.
- El experimento `signOut` es **sólo** para atribuir el temporizador de refresco de Auth y se corre
  con cuentas anónimas efímeras del emulador. **No se adopta en producción**: la identidad anónima
  persistente es la que permite reincorporarse conservando alias y progreso, y `signOut` la borraría.

## Roadmap

| Fase | Entregable | Estado |
|---|---|---|
| 1 | Estructura, portada, responsive, persistencia y acceso PIN | ✅ terminada |
| 2 | Modelo de actividades, borradores y motor de sopa de letras 20×20 | ✅ terminada |
| 3 | Motor de palabras desordenadas (anagramas, pistas, desempates) | ✅ terminada |
| 4 | Presentación, temporizadores, sonido, atajos, extra de 60 s | ✅ terminada |
| 5 | Ensayos, guardado y recuperación de sesión | pendiente |
| 6 | Impresión y PDF carta (participantes y moderador) | pendiente |
| 7 | Biblioteca, publicación, papelera y respaldos JSON | pendiente |
| 8 | Proyección de dos ventanas sincronizadas | pendiente |
| 9 | Offline, actualización consentida, accesibilidad final | pendiente |
| 10 | QA completo y despliegue | pendiente |

La especificación completa está en `JLA_Dinamicas_Biblicas_Roadmap_y_Prompt_Maestro.md`, que es la fuente de verdad del proyecto.

## Limitaciones conocidas de esta versión

- La sesión no sobrevive a una recarga: guardar y recuperar la partida interrumpida es la fase 5, junto con el modo ensayo.
- La pantalla de juego de palabras desordenadas, sus temporizadores y los desempates en vivo llegan en la fase 4; el motor y la validación ya están.
- La publicación existe en su forma mínima (una actividad por juego). Biblioteca con búsqueda, filtros, papelera y respaldo JSON: fase 7.
- No hay impresión ni PDF: fase 6.
- No hay service worker: la aplicación necesita conexión en la primera carga y en cada recarga mientras no exista la fase 9.
- El configurador, lobby y primera ronda puntuada **sólo funcionan con emuladores locales** (ver «Lobby multijugador local»): no hay torneo ni despliegue. La app publicada no usa Firebase.
- El PIN no resiste a alguien con acceso al navegador (ver arriba).
