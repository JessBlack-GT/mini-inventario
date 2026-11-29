// Pruebas de extremo a extremo: longitud de Nombre y SKU con caracteres Unicode
// fuera del plano básico (BMP), como emojis. Reproducen el issue #23.
//
// Requisito (docs/requisitos.md): nombre de 1 a 100 caracteres y SKU de 1 a 50.
// La base cuenta caracteres (char_length). Un carácter fuera del BMP, como 📦
// (U+1F4E6), es 1 carácter, aunque en JavaScript y en `maxlength` ocupa 2
// unidades UTF-16.
//
// Requieren TEST_EMAIL y TEST_PASSWORD en el entorno (o en .env, que carga
// playwright.config.js), y SUPABASE_URL y SUPABASE_KEY para la limpieza.
// Cada producto usa un SKU único y, al terminar, se borran solo los productos
// creados, con la misma cuenta de prueba y respetando RLS. No se imprime
// ninguna credencial ni se guarda el estado de autenticación.

import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

const { TEST_EMAIL, TEST_PASSWORD, SUPABASE_URL, SUPABASE_KEY } = process.env;

// Sin las cuatro variables no se crea nada, porque no se podría limpiar.
test.skip(!TEST_EMAIL || !TEST_PASSWORD, 'Faltan TEST_EMAIL o TEST_PASSWORD en el entorno');
test.skip(!SUPABASE_URL || !SUPABASE_KEY, 'Faltan SUPABASE_URL o SUPABASE_KEY: no se podrían borrar los productos de prueba');

/** 📦 (U+1F4E6): 1 carácter, 2 unidades UTF-16. */
const CAJA = '\u{1F4E6}';

/** Cuenta caracteres (puntos de código), igual que char_length en Postgres. */
function caracteres(texto) {
  return [...texto].length;
}

// Mensajes reales de validar() en public/productos.js.
const MENSAJE_NOMBRE_LARGO = 'El nombre admite como máximo 100 caracteres';
const MENSAJE_SKU_LARGO = 'El SKU admite como máximo 50 caracteres';

/** SKUs que la prueba en curso pudo crear; se borran en afterEach. */
let skusCreados = [];

/**
 * Formato que genera skuUnico; la limpieza no borra otra cosa. El sufijo
 * aleatorio puede tener menos de 6 caracteres (toString(36) de algunos
 * números) y puede ir seguido de 📦 para alcanzar una longitud exacta.
 */
const FORMATO_SKU_PRUEBA = /^E2E-\d{13,}-[A-Z0-9]{1,6}(?:\u{1F4E6})*$/u;

/**
 * Devuelve un SKU único y lo registra para la limpieza antes de usarlo. Con
 * `totalCaracteres`, lo completa con 📦 hasta esa cantidad exacta de caracteres.
 */
function skuUnico(totalCaracteres) {
  let sku = `E2E-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  if (totalCaracteres) sku += CAJA.repeat(totalCaracteres - caracteres(sku));
  skusCreados.push(sku);
  return sku;
}

/**
 * Solo acepta llaves públicas: `sb_publishable_...` o JWT con role "anon".
 * Mismo criterio que esLlavePublica de src/server.js, copiado para no
 * importar el servidor. Nunca muestra la llave.
 */
function esLlavePublica(llave) {
  if (typeof llave !== 'string' || llave.length === 0) return false;
  if (llave.startsWith('sb_publishable_')) return true;
  const partes = llave.split('.');
  if (partes.length !== 3) return false;
  try {
    return JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'))?.role === 'anon';
  } catch {
    return false;
  }
}

/**
 * Lee la URL y la llave que la app entrega al navegador en /config.js.
 * Devuelve null si la respuesta no tiene el formato esperado.
 */
function leerConfigDeApp(texto) {
  const url = texto.match(/export const SUPABASE_URL = ("[^"\n]*");/);
  const llave = texto.match(/export const SUPABASE_KEY = ("[^"\n]*");/);
  if (!url || !llave) return null;
  return { url: JSON.parse(url[1]), llave: JSON.parse(llave[1]) };
}

/** Se niega a borrar si algún SKU no tiene el formato que genera skuUnico. */
function comprobarSkusDePrueba(skus) {
  const ajenos = skus.filter((sku) => !FORMATO_SKU_PRUEBA.test(sku));
  if (ajenos.length > 0) {
    throw new Error(`Limpieza: SKU con formato inesperado, no se borra nada (${ajenos.join(', ')})`);
  }
}

/**
 * Asigna el valor de un campo sin pasar por el teclado y sin que aparezca en
 * el reporte. Se usa para las credenciales y, en Nombre y SKU, para que el
 * valor llegue completo a la validación de JavaScript aunque supere
 * `maxlength` (ese límite lo comprueban aparte las pruebas que escriben).
 */
async function rellenarSinRegistrar(locator, valor) {
  await locator.evaluate((campo, texto) => {
    campo.focus();
    campo.value = texto;
    campo.dispatchEvent(new Event('input', { bubbles: true }));
    campo.dispatchEvent(new Event('change', { bubbles: true }));
  }, valor);
}

async function iniciarSesion(page) {
  await page.goto('/');
  // Rellenar solo cuando la vista de acceso ya está visible.
  await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
  await rellenarSinRegistrar(page.getByLabel('Correo'), TEST_EMAIL);
  await rellenarSinRegistrar(page.getByLabel('Contraseña', { exact: true }), TEST_PASSWORD);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
}

/** Llena el formulario con valores completos (sin el recorte de `maxlength`) y pulsa «Agregar». */
async function enviarProducto(page, { nombre, sku, cantidad, minimo }) {
  await rellenarSinRegistrar(page.getByLabel('Nombre'), nombre);
  await rellenarSinRegistrar(page.getByLabel('SKU'), sku);
  await page.getByLabel('Cantidad', { exact: true }).fill(String(cantidad));
  await page.getByLabel('Cantidad mínima').fill(String(minimo));
  await page.getByRole('button', { name: 'Agregar', exact: true }).click();
}

function filaDe(page, sku) {
  return page.getByRole('row').filter({ hasText: sku });
}

/** Comprueba nombre, SKU, cantidad y mínimo de la fila del SKU. */
async function esperarFila(page, { nombre, sku, cantidad, minimo }) {
  const celdas = filaDe(page, sku).getByRole('cell');
  await expect(celdas.nth(0)).toHaveText(nombre);
  await expect(celdas.nth(1)).toHaveText(sku);
  await expect(celdas.nth(2)).toHaveText(String(cantidad));
  await expect(celdas.nth(3)).toHaveText(String(minimo));
}

/**
 * Espera a que el guardado termine en algún sentido (aparece la fila o el
 * mensaje de error) y comprueba que no se mostró el error. Así la prueba
 * falla con el mensaje concreto del incidente y no por tiempo agotado. Los
 * errores de campo no tienen rol accesible (solo el general tiene
 * role="alert"), por eso se localizan por su texto exacto.
 */
async function esperarGuardadoSinError(page, sku, mensajeError) {
  const error = page.getByText(mensajeError, { exact: true });
  await expect(filaDe(page, sku).or(error)).toBeVisible();
  await expect(error, `La app mostró «${mensajeError}» con un valor válido`).toBeHidden();
  await expect(filaDe(page, sku)).toHaveCount(1);
}

test.beforeEach(async ({ request }) => {
  skusCreados = [];
  // Antes de crear nada: solo una llave pública garantiza que se respeta RLS.
  if (!esLlavePublica(SUPABASE_KEY.trim())) {
    throw new Error('SUPABASE_KEY no es una llave pública (sb_publishable_ o JWT anon): no se crea nada');
  }

  // La app y la limpieza deben usar la misma instancia de Supabase; si no,
  // los productos creados en la interfaz no se podrían borrar.
  const respuesta = await request.get('/config.js');
  if (!respuesta.ok()) {
    throw new Error(`La app no entregó /config.js (HTTP ${respuesta.status()}): no se crea nada`);
  }
  const configApp = leerConfigDeApp(await respuesta.text());
  if (!configApp) {
    throw new Error('/config.js no tiene el formato esperado: no se crea nada');
  }
  const mismaUrl = configApp.url === SUPABASE_URL.trim();
  const mismaLlave = configApp.llave === SUPABASE_KEY.trim();
  if (!mismaUrl || !mismaLlave) {
    throw new Error(
      `La app usa otra configuración de Supabase (URL coincide: ${mismaUrl}, llave coincide: ${mismaLlave}): no se crea nada`,
    );
  }
});

test.afterEach(async () => {
  if (skusCreados.length === 0) return;
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Faltan SUPABASE_URL o SUPABASE_KEY: no se pudieron borrar los productos de prueba');
  }
  if (!esLlavePublica(SUPABASE_KEY.trim())) {
    throw new Error('Limpieza: SUPABASE_KEY no es una llave pública (sb_publishable_ o JWT anon); no se borra nada');
  }
  comprobarSkusDePrueba(skusCreados);
  // Cliente con la misma cuenta de prueba: RLS limita el borrado a sus productos.
  const supabase = createClient(SUPABASE_URL.trim(), SUPABASE_KEY.trim(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: errorSesion } = await supabase.auth.signInWithPassword({
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
  });
  if (errorSesion) throw new Error(`Limpieza: no se pudo iniciar sesión (${errorSesion.code ?? errorSesion.status})`);

  const { error } = await supabase.from('productos').delete().in('sku', skusCreados);
  await supabase.auth.signOut({ scope: 'local' });
  if (error) throw new Error(`Limpieza: no se pudieron borrar ${skusCreados.join(', ')} (${error.code})`);
});

// --- Reproducen el issue #23: fallan mientras el cliente cuente unidades UTF-16 ---

test('escribe en Nombre 60 caracteres fuera del BMP sin cortarlos', async ({ page }) => {
  await iniciarSesion(page);

  const nombre = CAJA.repeat(60);
  const campo = page.getByLabel('Nombre');
  await campo.pressSequentially(nombre);

  // No se envía el formulario: solo se mide lo que el campo deja escribir.
  expect(caracteres(await campo.inputValue()), 'caracteres que conserva el campo Nombre').toBe(60);
  await expect(campo).toHaveValue(nombre);
});

test('escribe en SKU 30 caracteres fuera del BMP sin cortarlos', async ({ page }) => {
  await iniciarSesion(page);

  const sku = CAJA.repeat(30);
  const campo = page.getByLabel('SKU');
  await campo.pressSequentially(sku);

  // No se envía el formulario: solo se mide lo que el campo deja escribir.
  expect(caracteres(await campo.inputValue()), 'caracteres que conserva el campo SKU').toBe(30);
  await expect(campo).toHaveValue(sku);
});

test('guarda un producto con un nombre de 100 caracteres fuera del BMP', async ({ page }) => {
  await iniciarSesion(page);

  const nombre = `E2E ${CAJA.repeat(96)}`;
  expect(caracteres(nombre)).toBe(100);
  const producto = { nombre, sku: skuUnico(), cantidad: 5, minimo: 1 };

  await enviarProducto(page, producto);

  await esperarGuardadoSinError(page, producto.sku, MENSAJE_NOMBRE_LARGO);
  await esperarFila(page, producto);
  await page.reload();
  await esperarFila(page, producto);
});

test('guarda un producto con un SKU de 50 caracteres fuera del BMP', async ({ page }) => {
  await iniciarSesion(page);

  const sku = skuUnico(50);
  expect(caracteres(sku)).toBe(50);
  const producto = { nombre: 'Producto E2E SKU Unicode', sku, cantidad: 5, minimo: 1 };

  await enviarProducto(page, producto);

  await esperarGuardadoSinError(page, producto.sku, MENSAJE_SKU_LARGO);
  await esperarFila(page, producto);
  await page.reload();
  await esperarFila(page, producto);
});

// --- Controles del límite: deben pasar antes y después de la corrección ---

test('rechaza un nombre de 101 caracteres fuera del BMP y no guarda nada', async ({ page }) => {
  await iniciarSesion(page);

  const nombre = `E2E ${CAJA.repeat(97)}`;
  expect(caracteres(nombre)).toBe(101);
  const sku = skuUnico();

  await enviarProducto(page, { nombre, sku, cantidad: 5, minimo: 1 });

  await expect(page.getByText(MENSAJE_NOMBRE_LARGO, { exact: true })).toBeVisible();
  await expect(page.getByLabel('Nombre')).toHaveAttribute('aria-invalid', 'true');
  await expect(filaDe(page, sku)).toHaveCount(0);
  await page.reload();
  await expect(filaDe(page, sku)).toHaveCount(0);
});

test('rechaza un SKU de 51 caracteres fuera del BMP y no guarda nada', async ({ page }) => {
  await iniciarSesion(page);

  const sku = skuUnico(51);
  expect(caracteres(sku)).toBe(51);

  await enviarProducto(page, { nombre: 'Producto E2E SKU largo', sku, cantidad: 5, minimo: 1 });

  await expect(page.getByText(MENSAJE_SKU_LARGO, { exact: true })).toBeVisible();
  await expect(page.getByLabel('SKU')).toHaveAttribute('aria-invalid', 'true');
  await expect(filaDe(page, sku)).toHaveCount(0);
  await page.reload();
  await expect(filaDe(page, sku)).toHaveCount(0);
});
