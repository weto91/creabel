// Prepara la «reducción de código» (R8) de la versión de Android: copia nuestras reglas
// (src-tauri/android/creabel.pro, donde se explica qué conservan y por qué) al proyecto que genera
// Tauri y comprueba que su plantilla activa R8 y las lee.
//
// Google Play exige el código reducido: por debajo del 25 % puede limitar la aplicación. La
// plantilla de Tauri lo activa así en el bloque «release» (las anteriores, con
// «isMinifyEnabled = true») y lee todos los .pro que haya dentro de «app»:
//     optimization {
//        enable = true
//     }
//     proguardFiles(*fileTree(".") { include("**/*.pro") … })
// El proyecto se genera de nuevo en cada compilación, así que se aplica cada vez. Si la plantilla
// cambia, la compilación se detiene: sin las reglas, el lector de QR cierra la aplicación.
// Uso: node scripts/android-r8.mjs <carpeta gen/android>
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(process.argv[2] || 'src-tauri/gen/android', 'app');
const rules = join(dirname(fileURLToPath(import.meta.url)), '../src-tauri/android/creabel.pro');
const gradle = join(app, 'build.gradle.kts');

function stop(message, detail = '') {
  console.error(`::error::${message}: revisa scripts/android-r8.mjs`);
  if (detail) console.error(detail);
  process.exit(1);
}

if (!existsSync(gradle)) stop(`No se encuentra ${gradle}`);
const text = readFileSync(gradle, 'utf8');
const at = text.search(/getByName\("release"\)\s*\{/);
const release = at >= 0 ? text.slice(at, at + 900) : '';
if (!/\boptimization\s*\{\s*enable\s*=\s*true/.test(release) && !/\bisMinifyEnabled\s*=\s*true/.test(release)) {
  stop('La plantilla de Tauri ya no activa la reducción de código (R8)', release || text.slice(0, 2000));
}
if (!/\bproguardFiles\s*\([\s\S]*?include\("\*\*\/\*\.pro"\)/.test(release)) {
  stop('La plantilla de Tauri ya no lee los archivos .pro', release);
}
copyFileSync(rules, join(app, 'creabel.pro'));
console.log('Reducción de código (R8) activa, con las reglas de src-tauri/android/creabel.pro.');
