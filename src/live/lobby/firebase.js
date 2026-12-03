// Carga perezosa del SDK empaquetado localmente.
//
// Este módulo no importa el paquete en el arranque: el `import()` ocurre sólo cuando la
// pantalla en vivo lo pide. Así la versión clásica sigue funcionando sin descargar nada
// de Firebase, sin tocar `window`, `localStorage` ni la red.

let pending;

/** Devuelve el bundle local `src/vendor/jla-live-firebase.js` (App, Auth y Database). */
export function loadLiveFirebase() {
	if (!pending) {
		pending = import("../../vendor/jla-live-firebase.js").catch((error) => {
			pending = undefined;
			throw new Error("No se pudo cargar el SDK local del lobby en vivo.", { cause: error });
		});
	}
	return pending;
}

let pendingQr;

/** Bundle separado de QR: sólo se descarga si la pantalla muestra o lee un código. */
export function loadLiveQr() {
	if (!pendingQr) {
		pendingQr = import("../../vendor/jla-live-qr.js").catch((error) => {
			pendingQr = undefined;
			throw new Error("No se pudo cargar el generador de QR local.", { cause: error });
		});
	}
	return pendingQr;
}
