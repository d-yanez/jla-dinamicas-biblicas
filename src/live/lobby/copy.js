// Textos de la pantalla del lobby según el modo resuelto.
//
// El emulador conserva el aviso de siempre («Firebase emulado», localhost, cuenta de prueba).
// El sitio publicado usa texto neutro: no afirma que Firebase esté emulado, no nombra
// loopback y no describe un piloto local, porque ese texto se lee en un teléfono durante una
// partida real. El modo público del anfitrión entra con su cuenta de Google.
//
// `mode === null`/`undefined` es el estado sin resolver (el interruptor apagado o una ruta que
// falla cerrada): recibe los textos neutros, porque el emulador es lo único que se muestra
// como emulador. El estado de la lista de anfitriones (UID y botón de copiar) es igual en los
// dos modos: es la cuenta que la persona dueña del proyecto tiene que habilitar.

const EMULATOR_COPY = Object.freeze({
	badge: "Piloto local · Firebase emulado",
	status: "Preparando el piloto local…",
	hint: "Sin servicios pagos ni conexión con la base real. El QR de localhost todavía no permite entrar desde otros teléfonos.",
	login: "Entrar como administrador de prueba",
	connected: "Conectado al emulador local",
	reconnecting: "Reconectando con el emulador local…",
});

const PUBLIC_COPY = Object.freeze({
	badge: "JLA Live · sala en vivo",
	status: "Preparando la sala en vivo…",
	hint: "Entrá con el código o el QR desde tu teléfono. Los participantes y la pantalla pública no necesitan cuenta.",
	login: "Entrar con Google",
	connected: "Conectado en vivo",
	reconnecting: "Reconectando…",
});

/** Textos que no dependen del modo. */
const SHARED_COPY = Object.freeze({
	allowlistTitle: "Habilitar esta cuenta de anfitrión",
	allowlistUidLabel: "UID de esta cuenta",
	allowlistHint: "La aplicación no habilita cuentas sola: la persona dueña del proyecto crea allowlist/<UID> con el valor true en la consola de Firebase.",
	copyUid: "Copiar UID",
});

/** `lobbyCopy(mode)` → textos de la pantalla; sólo `"emulator"` recibe el aviso de emulador. */
export function lobbyCopy(mode) {
	return mode === "emulator" ? Object.freeze({ ...EMULATOR_COPY, ...SHARED_COPY }) : Object.freeze({ ...PUBLIC_COPY, ...SHARED_COPY });
}

/**
 * Mensaje cuando el anfitrión ya está autorizado y puede crear la sala. En el sitio publicado
 * no se habla de una «cuenta demo»: esa persona entró con su cuenta de Google real y la frase
 * se lee en un teléfono durante una partida. El emulador conserva su texto de siempre.
 */
export function hostReadyMessage(mode) {
	return mode === "emulator"
		? "Cuenta demo autorizada. Ya podés crear la sala con el tablero aprobado."
		: "Anfitrión autorizado. Ya podés crear la sala con el tablero aprobado.";
}
