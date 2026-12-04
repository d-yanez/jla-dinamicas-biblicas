# Créditos de la música de fondo

Música instrumental incluida en el repositorio para la pantalla pública y la pantalla del
anfitrión de JLA Live. Las cuatro pistas están dedicadas al **dominio público con CC0 1.0**
(«Public Domain Dedication»): se pueden usar, copiar, modificar y distribuir sin pedir permiso
ni pagar regalías. La licencia de cada una se verificó en su página de origen el 2026-12-04
(metadata `LicenseShortName: CC0` y `LicenseUrl: http://creativecommons.org/publicdomain/zero/1.0/`).

Cada archivo publicado es una transcodificación a MP3 (128 kbps, 44,1 kHz, estéreo) del
original Ogg Vorbis de Wikimedia Commons, para que suene también en Safari/iOS. CC0 permite
esa conversión. Los archivos viven en `assets/audio/`, se sirven desde el mismo sitio (sin
CDN ni red externa) y pesan menos de 3 MB cada uno.

| Archivo | Título | Autor | Fuente original (página con la licencia) | Licencia | Duración | Tamaño |
| --- | --- | --- | --- | --- | --- | --- |
| `horror-suspense.mp3` | Horror Suspense (pista por defecto) | Rafael Krux | https://commons.wikimedia.org/wiki/File:Rafael_Krux_-_Horror_Suspense.ogg | CC0 1.0 (dominio público) | 140 s | 1.7 MB |
| `soft-calm.mp3` | Soft Calm | Jorge Mario Zuleta | https://commons.wikimedia.org/wiki/File:01._Jorge_Mario_Zuleta_-_01-_Soft_Calm.ogg | CC0 1.0 (dominio público) | 60 s | 963 kB |
| `sweet-sun.mp3` | Sweet Sun | Loyalty Freak Music | https://commons.wikimedia.org/wiki/File:Loyalty_Freak_Music_-_04_-_Sweet_Sun.ogg | CC0 1.0 (dominio público) | 119 s | 1.9 MB |
| `merfolk-music-box.mp3` | Merfolk Music Box | Komiku | https://commons.wikimedia.org/wiki/File:Komiku_-_46_-_Merfolk_Music_Box.ogg | CC0 1.0 (dominio público) | 63 s | 1.0 MB |

`horror-suspense.mp3` se agregó el 2026-12-04 (S28): su ficha de Commons declara CC0 y cita
como origen FreePD (`https://freepd.com/horror.php`). Se partió del MP3 que genera Commons y
se recodificó a 96 kbps estéreo sin metadatos para que pese 1,7 MB.

## Cómo se verificó cada licencia

1. La ficha de cada archivo en Wikimedia Commons declara la licencia CC0 con su enlace al
   texto legal (`creativecommons.org/publicdomain/zero/1.0/`).
2. La descarga se hizo desde el servidor de archivos de Wikimedia (`upload.wikimedia.org`).
3. El archivo descargado se revisó con `file` (Ogg Vorbis, estéreo, 44,1 kHz) antes de
   transcodificarlo; no se ejecutó nada de la descarga.

Ninguna pista requiere atribución; igualmente se acredita a sus autores por transparencia.

## Controles en la aplicación

La música arranca **en pausa y muda** (los navegadores bloquean el autoplay): suena recién
cuando el anfitrión o la pantalla pública tocan «Reproducir música». El volumen se recuerda en
ese navegador (`localStorage`, clave `jla.v2.live.music.volume`) y cada pista se repite en
bucle. Los teléfonos de los participantes no cargan ni reproducen estos archivos.
