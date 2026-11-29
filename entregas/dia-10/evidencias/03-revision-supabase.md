# Revisión de Supabase en solo lectura: paso 5 del Día 10 (issue #23)

- **Issue:** [#23](https://github.com/JessBlack-GT/mini-inventario/issues/23). Nombre y SKU rechazan textos válidos con caracteres fuera del BMP.
- **Fecha:** 2026-11-28, después de ejecutar la prueba que falla (evidencia `01-prueba-falla-antes.txt`) y de aplicar la corrección en la web, todavía sin commit.
- **Herramienta:** servidor MCP oficial de Supabase en modo `read_only=true`. Solo se ejecutaron consultas `SELECT`.
- **Alcance:** tabla `public.productos`. No se modificaron datos, restricciones, políticas RLS ni otros objetos.
- **Privacidad:** los resultados son agregados o valores literales de prueba. No incluyen nombres, SKU, identificadores de cuenta ni datos del proyecto.

## Consulta 1. Columnas, restricciones, índices y configuración de la base

```sql
select 'columna' as tipo, column_name as nombre, data_type || coalesce('(' || character_maximum_length || ')', '') || case when is_nullable = 'NO' then ' not null' else '' end as definicion
from information_schema.columns where table_schema = 'public' and table_name = 'productos'
union all
select 'constraint', conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.productos'::regclass
union all
select 'indice', indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'productos'
union all
select 'base', 'server_encoding', current_setting('server_encoding')
union all
select 'base', 'datcollate / datctype', datcollate || ' / ' || datctype from pg_database where datname = current_database()
union all
select 'base', 'version', split_part(version(), ' ', 2)
order by 1, 2;
```

Resultado:

| Tipo | Nombre | Definición |
|---|---|---|
| base | datcollate / datctype | `en_US.UTF-8 / en_US.UTF-8` |
| base | server_encoding | `UTF8` |
| base | version | `17.11` |
| columna | cantidad | `integer not null` |
| columna | created_at | `timestamp with time zone not null` |
| columna | id | `uuid not null` |
| columna | minimo | `integer not null` |
| columna | nombre | `text not null` |
| columna | sku | `text not null` |
| columna | user_id | `uuid not null` |
| constraint | productos_cantidad_check | `CHECK ((cantidad >= 0))` |
| constraint | productos_minimo_check | `CHECK ((minimo >= 0))` |
| constraint | productos_nombre_check | `CHECK (((char_length(btrim(nombre)) >= 1) AND (char_length(btrim(nombre)) <= 100)))` |
| constraint | productos_pkey | `PRIMARY KEY (id)` |
| constraint | productos_sku_check | `CHECK ((((char_length(sku) >= 1) AND (char_length(sku) <= 50)) AND (sku = btrim(sku))))` |
| constraint | productos_user_id_fkey | `FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE` |
| indice | productos_pkey | `CREATE UNIQUE INDEX productos_pkey ON public.productos USING btree (id)` |
| indice | productos_user_sku_unico | `CREATE UNIQUE INDEX productos_user_sku_unico ON public.productos USING btree (user_id, lower(sku))` |

**Lectura:** `nombre` y `sku` son `text` sin límite de tipo. Los límites de 100 y 50 caracteres los imponen solo los `CHECK`, que usan `char_length` en una base `UTF8`. Coinciden con `supabase/esquema.sql`.

## Consulta 2. Cómo cuenta PostgreSQL la longitud (valores literales, sin leer la tabla)

```sql
with casos(caso, valor) as (values
  ('nombre: 100 x U+1F4E6', repeat(U&'\+01F4E6', 100)),
  ('nombre: 101 x U+1F4E6', repeat(U&'\+01F4E6', 101)),
  ('nombre: 100 ASCII', repeat('a', 100)),
  ('nombre: 101 ASCII', repeat('a', 101)),
  ('sku: 50 x U+1F4E6', repeat(U&'\+01F4E6', 50)),
  ('sku: 51 x U+1F4E6', repeat(U&'\+01F4E6', 51)),
  ('sku: 50 ASCII', repeat('A', 50)),
  ('sku: 51 ASCII', repeat('A', 51)),
  ('e con acento precompuesta (U+00E9)', U&'\00E9'),
  ('e + acento combinable (U+0065 U+0301)', U&'\0065\0301'),
  ('familia con ZWJ (5 puntos de codigo)', U&'\+01F468\200D\+01F469\200D\+01F467')
)
select caso,
  char_length(valor) as char_length,
  length(valor) as length_pg,
  octet_length(valor) as bytes_utf8,
  (char_length(btrim(valor)) between 1 and 100) as cumple_nombre_check,
  (char_length(valor) between 1 and 50 and valor = btrim(valor)) as cumple_sku_check
from casos;
```

Resultado:

| Caso | char_length | length_pg | bytes_utf8 | cumple_nombre_check | cumple_sku_check |
|---|---:|---:|---:|:---:|:---:|
| nombre: 100 x U+1F4E6 | 100 | 100 | 400 | true | false |
| nombre: 101 x U+1F4E6 | 101 | 101 | 404 | false | false |
| nombre: 100 ASCII | 100 | 100 | 100 | true | false |
| nombre: 101 ASCII | 101 | 101 | 101 | false | false |
| sku: 50 x U+1F4E6 | 50 | 50 | 200 | true | true |
| sku: 51 x U+1F4E6 | 51 | 51 | 204 | true | false |
| sku: 50 ASCII | 50 | 50 | 50 | true | true |
| sku: 51 ASCII | 51 | 51 | 51 | true | false |
| e con acento precompuesta (U+00E9) | 1 | 1 | 2 | true | true |
| e + acento combinable (U+0065 U+0301) | 2 | 2 | 3 | true | true |
| familia con ZWJ (5 puntos de codigo) | 5 | 5 | 18 | true | true |

**Lectura:**

- `char_length` cuenta **puntos de código**: 📦 (U+1F4E6) vale 1, aunque ocupa 4 bytes en UTF-8 y 2 unidades UTF-16 en JavaScript.
- Las expresiones de los `CHECK` aceptan exactamente 100 caracteres de nombre y 50 de SKU, y rechazan 101 y 51, tanto con emojis como con ASCII.
- Es la misma unidad que usa la corrección de la web (`contarCaracteres()`, que cuenta `[...texto]`), también en los casos compuestos: la e con acento combinable vale 2 y la familia con ZWJ vale 5 en ambas capas.

## Consulta 3. Filas que incumplen las reglas (conteos agregados)

```sql
select
  count(*) as total_filas,
  count(*) filter (where not (char_length(btrim(nombre)) between 1 and 100)) as incumplen_nombre_check,
  count(*) filter (where not (char_length(sku) between 1 and 50 and sku = btrim(sku))) as incumplen_sku_check,
  count(*) filter (where cantidad < 0 or minimo < 0) as incumplen_cantidad_minimo,
  (select count(*) from (select 1 from public.productos group by user_id, lower(sku) having count(*) > 1) d) as grupos_sku_duplicado,
  count(*) filter (where nombre ~ '[\U00010000-\U0010FFFF]' or sku ~ '[\U00010000-\U0010FFFF]') as filas_con_caracteres_fuera_bmp,
  count(*) filter (where
      char_length(btrim(nombre)) + char_length(regexp_replace(btrim(nombre), '[^\U00010000-\U0010FFFF]', '', 'g')) > 100
   or char_length(sku) + char_length(regexp_replace(sku, '[^\U00010000-\U0010FFFF]', '', 'g')) > 50) as filas_que_el_cliente_anterior_rechazaria,
  count(*) filter (where sku is not nfc normalized or nombre is not nfc normalized) as filas_no_nfc,
  (select string_agg(conname || '=' || convalidated, ', ' order by conname) from pg_constraint
    where conrelid = 'public.productos'::regclass and contype = 'c') as checks_validados
from public.productos;
```

Resultado:

| Métrica | Valor |
|---|---|
| total_filas | 3 |
| incumplen_nombre_check | **0** |
| incumplen_sku_check | **0** |
| incumplen_cantidad_minimo | 0 |
| grupos_sku_duplicado | 0 |
| filas_con_caracteres_fuera_bmp | 0 |
| filas_que_el_cliente_anterior_rechazaria | 0 |
| filas_no_nfc | 0 |
| checks_validados | `productos_cantidad_check=true, productos_minimo_check=true, productos_nombre_check=true, productos_sku_check=true` |

**Lectura:**

- No hay ninguna fila incorrecta.
- Los cuatro `CHECK` están validados (`convalidated = true`): la base garantiza que todas las filas existentes los cumplen.
- La métrica `filas_que_el_cliente_anterior_rechazaria` calcula las unidades UTF-16 (caracteres más pares sustitutos) para saber si algún producto existente no se podía editar con el cliente anterior. No hay ninguno.

## Consulta 4. Control de las expresiones de la consulta 3 (valores literales)

Comprueba que las expresiones de la consulta 3 detectan los casos que buscan, para que sus ceros no sean falsos negativos.

```sql
with v(caso, x) as (values
  ('ASCII', 'PRUEBA-B'),
  ('con 1 emoji', 'PRUEBA-' || U&'\+01F4E6'),
  ('60 emojis', repeat(U&'\+01F4E6', 60)),
  ('NFD', U&'CAF\0045\0301')
)
select caso,
  x ~ '[\U00010000-\U0010FFFF]' as detecta_fuera_bmp,
  char_length(x) + char_length(regexp_replace(x, '[^\U00010000-\U0010FFFF]', '', 'g')) as unidades_utf16_calculadas,
  x is nfc normalized as es_nfc
from v;
```

Resultado:

| Caso | detecta_fuera_bmp | unidades_utf16_calculadas | es_nfc |
|---|:---:|---:|:---:|
| ASCII | false | 8 | true |
| con 1 emoji | true | 9 | true |
| 60 emojis | true | 120 | true |
| NFD | false | 5 | false |

**Lectura:** las expresiones funcionan. Detectan un carácter fuera del BMP, calculan 120 unidades UTF-16 para 60 📦 (lo mismo que `.length` en JavaScript, el valor que el cliente anterior comparaba con 100) y marcan como no NFC una cadena descompuesta.

## Conclusión: por qué no corresponde una migración para el issue #23

1. **El fallo estaba solo en la web.** El cliente medía la longitud en unidades UTF-16 (`maxlength` y `String.prototype.length`) y era **más estricto** que el requisito y que la base. Rechazaba datos válidos, pero nunca permitió guardar datos inválidos.
2. **La base ya protege la regla correctamente.** Los `CHECK` de Nombre y SKU usan `char_length` sobre una base `UTF8`, aplican exactamente los límites de 100 y 50 caracteres (consulta 2) y están validados. Se aplican a cualquier cliente, incluida la API directa de Supabase.
3. **No hay filas incorrectas** (consulta 3). No hay datos que corregir ni borrar, y no hay ninguna operación de datos pendiente.
4. **Contraste con el criterio del profesor** («valida en la web y en la base, y explica qué pasó con las filas incorrectas»):
   - La validación de la web se corrige en esta rama.
   - La validación de la base ya existía y está comprobada en los límites.
   - Las filas incorrectas son 0.

   El paso 5 propone agregar una restricción porque parte del reporte de la cantidad -5, en el que faltaría el `CHECK`. Aquí ese supuesto no se cumple, y añadir una restricción ajena al incidente solo para tener una migración no protegería nada del #23.

**Observación fuera del alcance del #23:** la base distingue cadenas que se ven iguales pero tienen otros puntos de código. Por ejemplo, una palabra con la tilde precompuesta frente a la misma con la tilde combinable (NFC frente a NFD), o un SKU con un espacio invisible U+200B. Eso permitiría dos SKU visualmente idénticos. No es un problema de longitud, el requisito actual no lo cubre y hoy no hay filas afectadas (`filas_no_nfc = 0`). Se propone como candidato a un requisito siguiente, con su propio issue.
