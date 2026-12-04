# Pruebas en dispositivos reales (T6)

Guía para probar la partida multijugador con teléfonos reales antes de publicarla.
Nada de esto se hace mientras el modo público esté apagado y las reglas reales sigan
en deny-all: primero se preparan Firebase y una versión de prueba, después se juega.

## Qué se necesita

| Rol | Equipo | Navegador |
|---|---|---|
| Anfitrión | Computador | Chrome |
| Jugador 1 | iPhone | Safari |
| Jugador 2 | Samsung | Chrome o Samsung Internet |
| Pantalla pública (o jugador 3) | Tablet | El navegador que traiga |

Todos conectados a internet. Conviene probar al menos una vez con datos móviles en un
teléfono, no sólo con el wifi de la casa.

## Antes de jugar (una sola vez, en la consola de Firebase)

1. **Authentication → Sign-in method:** activar **Google**. No requiere facturación.
2. **Authentication → Settings → Authorized domains:** agregar `d-yanez.github.io`.
3. Entrar como anfitrión con Google en el sitio de prueba. Si la cuenta no está habilitada,
   la pantalla muestra el UID con un botón **Copiar UID**.
4. **Realtime Database → Data:** crear `allowlist/<UID>` con el valor `true`.
5. Publicar las reglas de `firebase/live/database.rules.json` y encender el modo público sólo
   cuando el responsable lo decida (T7). Para volver atrás: publicar de nuevo las reglas
   cerradas (deny-all) y la versión anterior del sitio.

## Recorrido de la prueba

Marcar cada punto y anotar el equipo y el navegador si algo falla.

### Ingreso
- [ ] El anfitrión crea la sala desde el computador y ve el código de 6 dígitos y el QR.
- [ ] El iPhone escanea el QR con la cámara, abre la sala, elige alias y avatar y entra.
- [ ] El Samsung entra escribiendo el código a mano.
- [ ] La tablet abre **Abrir pantalla pública** y muestra la sala sin poder jugar.
- [ ] Los alias y avatares aparecen en el anfitrión y en la pantalla pública.
- [ ] Un código equivocado muestra un aviso claro y no deja entrar.

### Rondas
- [ ] El anfitrión lanza una palabra con 30 segundos.
- [ ] En los teléfonos la sopa se ve completa, sin desplazarse hacia los costados.
- [ ] Marcar la palabra funciona tocando los extremos y también arrastrando el dedo.
- [ ] Una selección equivocada permite reintentar sin perder puntos.
- [ ] Al acertar, el jugador ve su puntaje; nadie más puede cambiarlo.
- [ ] Al terminar el tiempo, la ronda se cierra sola en todos los equipos.
- [ ] El ranking parcial aparece en la pantalla pública entre una ronda y la siguiente.
- [ ] Jugar al menos 3 rondas seguidas con **Siguiente palabra**.

### Reconexión
- [ ] Apagar el wifi del iPhone 10 segundos y volver a encenderlo: vuelve a su lugar con el
      mismo alias y puntaje.
- [ ] Bloquear la pantalla del Samsung 30 segundos y desbloquear: sigue en la partida.
- [ ] Recargar la pantalla pública: vuelve a mostrar la sala. Si se acabaron los cupos de
      pantalla, **Liberar pantallas públicas** en el anfitrión los recupera.

### Control del anfitrión
- [ ] **Bloquear ingreso:** un equipo nuevo ya no puede entrar; los que estaban siguen.
- [ ] **Expulsar** a un jugador: su teléfono muestra el aviso y no puede volver a entrar.
- [ ] **Finalizar juego** (también con una palabra en curso): la pantalla pública muestra el
      podio y el ranking completo; cada teléfono ve «¡Gracias por tu participación!» con su
      puesto y puntaje (por ejemplo «Quedaste 4º de 28 · 3.250 puntos»).
- [ ] **Borrar partida:** no descarga nada; la pantalla pública pasa al agradecimiento.
- [ ] En **Realtime Database → Data** ya no queda la sala ni su código.

### Juegos clásicos
- [ ] La portada y los juegos clásicos siguen funcionando igual en los tres equipos.

## Qué anotar si algo falla

- Equipo, sistema y navegador (por ejemplo, «iPhone 13, iOS 18, Safari»).
- El paso de esta guía y lo que se esperaba.
- Captura de pantalla del aviso, si aparece.
- Si fue con wifi o con datos móviles.

## Uso del plan gratuito (medido en emulador, T5)

Una partida de 30 jugadores con 10 preguntas en una misma sala usa 32 conexiones de 100,
ocupa como máximo unos 37 KB mientras se juega y 0 B después de **Borrar partida**, y
descarga unos 14 MB contando un margen ×2 (alrededor de 700 partidas por mes en 10 GB). Son estimaciones locales: el uso real se confirma en
**Realtime Database → Usage** después de esta prueba.
