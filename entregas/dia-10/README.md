# Día 10 de 10: resolver un incidente de principio a fin

## Enlaces

| Qué | Enlace |
|---|---|
| Issue | https://github.com/JessBlack-GT/mini-inventario/issues/23 |
| Pull request | https://github.com/JessBlack-GT/mini-inventario/pull/24 |
| CI del PR (Pruebas E2E, verde en 56 s) | https://github.com/JessBlack-GT/mini-inventario/actions/runs/46231981116/job/141249579764 |
| URL pública | https://mini-inventario-8dms.onrender.com |
| Rama | `dia-10-incidente` (commits `d56438c` prueba, `6a894e8` corrección) |
| Evidencias | [`evidencias/`](evidencias/) |
| Bitácora completada tras el despliegue | https://github.com/JessBlack-GT/mini-inventario/pull/25 |
| Verificación funcional en producción | [`evidencias/05-verificacion-produccion.txt`](evidencias/05-verificacion-produccion.txt) |

## 1. El reporte y la hipótesis

Los reportes iniciales hablaban de un producto guardado con cantidad `-5` y de SKU duplicados.
Antes de tocar nada registré mi hipótesis:

> «Considero que el problema podría estar en que la validación del formulario no coincide con las
> restricciones de la base de datos. Primero comprobaré ambas capas y revisaré si existen registros
> incorrectos, porque una validación en pantalla no siempre garantiza la integridad de los datos».

## 2. Reproducción (solo lectura)

- **Cantidad `-5`:** ya estaba bloqueada en las dos capas. En producción, con `playwright-cli`, el
  campo marca el valor como inválido sin enviar el formulario (no se pulsó Guardar), y la base tiene
  `check (cantidad >= 0)`. Supabase: 0 filas con cantidad o mínimo negativos.
- **SKU duplicado:** ya bloqueado por el índice único `productos_user_sku_unico (user_id, lower(sku))`;
  los registros de Postgres muestran los rechazos `23505` y la API responde 409.
- **El incidente real (#23):** al comparar las dos capas apareció una diferencia que sí era un fallo.
  `String.length` y `maxlength` cuentan **unidades UTF-16** (📦 vale 2), mientras que los `check` de
  Postgres usan `char_length`, que cuenta **caracteres**. Un nombre de 60 emoji, válido para la base,
  quedaba cortado a 50 en el formulario, y uno de 100 se rechazaba con "como máximo 100 caracteres".

La hipótesis era correcta en lo esencial: el formulario y la base no medían igual. Pero el error iba
al revés de lo esperado: la base era estricta y correcta, y la web rechazaba datos válidos.

### Por qué se resolvió el #23 y no los reportes de `-5` o SKU duplicado

Los dos reportes se investigaron primero, en solo lectura, y ya estaban bloqueados por la
aplicación y por PostgreSQL:

| Reporte | Aplicación | PostgreSQL | Datos |
|---|---|---|---|
| Cantidad `-5` | `type="number" min="0"` y `validar()` rechaza enteros negativos antes de enviar | `check (cantidad >= 0)` y `check (minimo >= 0)` | 0 filas negativas |
| SKU duplicado | traduce el error `23505` a un mensaje claro | índice único `productos_user_sku_unico (user_id, lower(sku))` | rechazos `23505` y respuestas 409 en los registros |

Reproducirlos habría exigido desactivar esas restricciones o insertar datos inválidos, es decir,
fabricar una falla. Al comparar las dos capas apareció en cambio una inconsistencia real: JavaScript
contaba **unidades UTF-16** (`String.length`, `maxlength`) y PostgreSQL cuenta **caracteres**
(`char_length`). Por eso se eligió el #23.

- No se introdujeron fallas artificiales ni se desactivaron restricciones.
- No se aplicó ninguna migración: los `check` ya usaban `char_length` y había 0 filas que los
  incumplieran (evidencia 03). Una migración habría sido innecesaria.

## 3. Prueba que falla y corrección

- **Prueba:** `tests/unicode-nombre-sku.spec.js`, 6 casos (escribir 60/30 caracteres sin cortar,
  guardar 100/50, rechazar 101/51). Sigue la skill `pruebas-inventario`: credenciales desde el
  entorno, SKU de prueba `E2E-…`, limpieza en `afterEach` solo de lo creado, con llave pública y RLS.
- **Antes de corregir:** 4 fallan por el issue y los 2 controles pasan
  ([evidencia 01](evidencias/01-prueba-falla-antes.txt)).
- **Web:** `validar()` cuenta con `contarCaracteres()` (`[...texto].length`) y `maxlength` pasa a
  200 y 100 como margen. Los límites siguen siendo 100 y 50 caracteres.
- **Base:** sin migración. Los `check` ya usaban `char_length` y la revisión encontró 0 filas que
  los incumplan ([evidencia 03](evidencias/03-revision-supabase.md)). La regla "valida en la web y
  en la base" se cumple con la corrección web más las restricciones existentes.
- **Después:** 6/6 ([evidencia 02](evidencias/02-prueba-pasa-despues.txt)); regresión completa
  Playwright 16/16 y `npm test` 9/9 ([evidencia 04](evidencias/04-regresion-completa.txt)).

## 4. Prompts clave

1. **Diagnóstico de solo lectura:** pedí revisar las dos capas con reglas explícitas: no modificar
   datos de producción, no aplicar migraciones, no crear ni borrar productos, no tocar variables de
   entorno ni políticas, no mostrar secretos y no tocar el trabajo pendiente del Día 9.
2. **Antes de enviar formularios:** «no pulses Guardar todavía… si necesitas enviar el formulario,
   solicita mi autorización».
3. **Prueba que falla:** crear la rama, escribir la prueba siguiendo la skill y ejecutarla, sin
   corregir nada todavía.
4. **Corrección:** usar solo `contarCaracteres()`, eliminar las comprobaciones con `.length`,
   mantener los límites y revisar Supabase antes de cualquier migración, presentando SQL,
   justificación, impacto y reversión.
5. **Regresión y cierre:** autorización individual para cada operación, sin modo automático, y
   detenerse si alguna prueba falla o quedan registros temporales.

## 5. Un error de la IA y cómo lo detecté

Para la evidencia 04, el primer generador que propuso la IA tenía **las cifras de la tabla escritas
a mano** (16/16, 9/9) en lugar de calcularlas de las salidas. Coincidían con el resultado real, pero
la evidencia habría dicho "aprobadas" aunque las pruebas hubieran fallado.

Lo detecté al pedir el contenido completo del script antes de autorizarlo. La versión corregida
cuenta las líneas `✓`/`✘` por suite, comprueba que cuadren con el resumen de Playwright y con
`ℹ pass`/`ℹ fail` de `npm test`, y aborta si no cuadran, si algún código de salida no es 0 o si el
archivo de destino ya existe.

Otros errores detectados en el camino:
- Intentó pulsar Guardar con `-5` en producción; lo interrumpí y la comprobación se hizo leyendo la
  validez nativa del campo, sin enviar nada.
- Comandos con `sed` y `node -e` fallaron por el escape de rutas de Windows; se reemplazaron por
  scripts pequeños y revisables.

## 6. Un comando rechazado y por qué

Rechacé el comando de la regresión completa porque **empezaba con `cd` a la carpeta principal**
`mini-inventario`, donde está el trabajo pendiente del Día 9 en otra rama. Las pruebas habrían
servido el código del Día 9, no la corrección, y cualquier archivo generado habría caído allí.

La IA mostró el script `ejecutar-y-registrar.mjs` y corrigió el comando para ejecutarse en el
worktree `mini-inventario-fallo` (rama `dia-10-incidente`), con `--env-file` en ruta absoluta.
La evidencia 04 confirma el lugar: el aviso `[WebServer] No se encontró .env` solo aparece en
el worktree.

## 7. Cómo se verificó

- **Pruebas:** evidencias 01 (falla antes) → 02 (pasa después) → 04 (regresión completa), cada una
  con su código de salida y horas de inicio y fin.
- **Integridad de las evidencias:** huellas SHA-256 comprobadas antes del commit:

  | Evidencia | SHA-256 |
  |---|---|
  | 01 | `7986694d9230958562bae0a26f4b434cb72778ef0bcf3401bab6010d3eda62a2` |
  | 02 | `47d4b6395f580983a2e9e296e5d8197854f0d5fb3c66e16907b72d32d1f4d15d` |
  | 03 | `d3801686249696244718df18ba006c011f8a01b613a54b4efafcdbfb804d70ac` |
  | 04 | `d2dde54f8c6f4917b8403006c3bc4e17df96aaed3d2fa8ab86653682cf4ccc8b` |

- **Secretos:** revisión de las cuatro evidencias y de los cuatro archivos del commit; ningún valor
  del `.env`, correo, JWT, llave ni identificador del proyecto.
- **Supabase:** 3 filas y 0 SKU de prueba antes y después de cada ejecución, también después del CI.
- **CI:** Pruebas E2E en verde en el PR #24.
- **Producción:** merge del PR #24 en `main` (`58d18e4`) a las 2026-11-29 23:12:54Z; el issue #23 se
  cerró automáticamente. Render desplegó `dep-dc6b2u5bedkc73fj948g` (`live` a las 23:13:16Z).
  En https://mini-inventario-8dms.onrender.com: `GET /health` → 200 `{"status":"ok"}`; `productos.js`
  sirve `contarCaracteres()` en `validar`; `index.html` sirve `maxlength="200"` (Nombre) y
  `maxlength="100"` (SKU).
- **Prueba funcional en producción (2026-11-30 03:08:56Z):** con `playwright-cli` y la cuenta de
  pruebas, se escribieron 60 📦 en Nombre con el teclado y el campo **conservó los 60 caracteres**
  (120 unidades UTF-16, `maxlength` 200): **aprobada**. La prueba de 101 caracteres **no se realizó
  en producción**, porque el mensaje solo aparece al enviar y no se pulsó ningún botón de envío; su
  rechazo está cubierto por la prueba automatizada (evidencias 02 y 04 y CI de los PR #24 y #25).
  0 escrituras a `/rest/v1/productos`. [Evidencia 05](evidencias/05-verificacion-produccion.txt) ·
  [captura](evidencias/05-produccion-60-emojis.png) (solo muestra el final del texto por el ancho
  del campo; la cifra de 60 sale de la lectura del valor).

## 8. Cierre del ciclo

- **Qué aprendió el sistema:** una regla de validación existe en varias capas y todas deben medir
  igual. La base de datos tenía la regla correcta; el formulario usaba otra unidad. Ahora hay una
  prueba que lo vigila y el diseño (§6) documenta cómo cuenta cada capa.
- **Próximo requisito:** normalizar el SKU (forma NFC y rechazo de caracteres invisibles). Hoy dos
  SKU que se ven iguales pueden ser distintos para el índice único (anotado en la evidencia 03).
- **Qué delegar a la IA:** ejecutar regresiones, generar evidencias calculadas, revisar secretos y
  redactar issues y PR. **Qué no delegar:** decisiones sobre datos de producción, migraciones,
  enviar formularios reales, el merge y el despliegue; esas siguen requiriendo mi aprobación.
