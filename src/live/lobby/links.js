// Enlaces de ingreso y de pantalla pública según el modo resuelto del lobby.
//
// El enlace lo decide el modo, no la página:
// - `emulator` conserva el enlace de siempre: loopback (o el host local que sirve la página)
//   con `?modo=emulador`, que es el único modo que ese enlace puede pedir.
// - `publico` arma el enlace del sitio publicado, sin loopback y **sin** `?modo=emulador`, para
//   que un teléfono distinto pueda abrirlo y el QR no publique una dirección inalcanzable.
//
// En el modo público el origen y la ruta salen del sitio publicado, no de `location`: la
// configuración ya exigió ese origen exacto, y así un host local no puede convertirse en un
// enlace compartido. Cualquier otro modo (sin resolver, pedido por enlace) no arma enlaces.

import { validateCode } from "./alias.js";
import { LIVE_PAGES_BASE_PATH, LIVE_PAGES_ORIGIN } from "./config.js";
import { LIVE_ERROR, LiveError } from "./errors.js";
import { buildJoinUrl, buildProjectorUrl } from "./room-state.js";

/**
 * `liveRoomLinks({ mode, origin, basePath, code })` → `{ joinUrl, projectorUrl }`.
 *
 * Es puro: no toca el DOM ni la red, y un código inválido o un modo sin resolver lanzan antes
 * de devolver nada.
 */
export function liveRoomLinks({ mode, origin, basePath = "/", code } = {}) {
	const valid = validateCode(code);
	if (!valid.ok) throw new LiveError(LIVE_ERROR.invalidCode, valid.error);
	if (mode === "emulator") {
		const local = { origin, basePath, code };
		return {
			joinUrl: `${buildJoinUrl(local)}?modo=emulador`,
			projectorUrl: `${buildProjectorUrl(local)}?modo=emulador`,
		};
	}
	if (mode === "publico") {
		const published = { origin: LIVE_PAGES_ORIGIN, basePath: LIVE_PAGES_BASE_PATH, code };
		return { joinUrl: buildJoinUrl(published), projectorUrl: buildProjectorUrl(published) };
	}
	throw new LiveError(
		LIVE_ERROR.productionDisabled,
		"El modo del lobby todavía no está resuelto: no se pueden armar enlaces para compartir.",
	);
}
