// QR del lobby: enlace + generación/lectura con el bundle local.
//
// El enlace es datos puros (se puede probar sin navegador). La generación y la lectura
// usan el bundle `src/vendor/jla-live-qr.js`, que sólo se descarga cuando esta pantalla
// lo pide. Nada de CDN.

import { loadLiveQr } from "./firebase.js";
import { buildJoinUrl, buildProjectorUrl } from "./room-state.js";
import { validateCode } from "./alias.js";
import { LIVE_ERROR, LiveError } from "./errors.js";

/** Enlace de ingreso que se codifica en el QR. */
export function joinUrlFor({ origin, basePath = "/", code }) {
	const valid = validateCode(code);
	if (!valid.ok) throw new LiveError(LIVE_ERROR.invalidCode, valid.error);
	return buildJoinUrl({ origin, basePath, code });
}

export function projectorUrlFor({ origin, basePath = "/", code }) {
	const valid = validateCode(code);
	if (!valid.ok) throw new LiveError(LIVE_ERROR.invalidCode, valid.error);
	return buildProjectorUrl({ origin, basePath, code });
}

/**
 * PNG en data URL con el enlace de ingreso. `width` y `margin` son del generador; el
 * nivel de corrección M tolera una foto imperfecta sin agrandar el código.
 */
export async function createJoinQrDataUrl({ text, width = 320, margin = 1 } = {}) {
	if (typeof text !== "string" || text.length === 0) throw new TypeError("Falta el texto del QR.");
	const { qrcode } = await loadLiveQr();
	return qrcode.toDataURL(text, { errorCorrectionLevel: "M", margin, width });
}

/** SVG en texto: útil para imprimir o proyectar sin canvas. */
export async function createJoinQrSvg({ text, margin = 1 } = {}) {
	if (typeof text !== "string" || text.length === 0) throw new TypeError("Falta el texto del QR.");
	const { qrcode } = await loadLiveQr();
	return qrcode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin });
}

/**
 * Lee un QR desde los píxeles de un canvas/imagen (`ImageData`) y devuelve su texto, o
 * `null` si no hay un código legible. Se usa para probar que el QR generado abre el
 * enlace correcto.
 */
export async function readQrFromImageData(imageData) {
	if (!imageData || typeof imageData.width !== "number" || typeof imageData.height !== "number" || !imageData.data) {
		throw new TypeError("Se esperaban los píxeles de la imagen.");
	}
	const { jsQR } = await loadLiveQr();
	const result = jsQR(imageData.data, imageData.width, imageData.height);
	return result?.data ?? null;
}
