#!/usr/bin/env bash
# La receta de la versión de Android, la misma para la compilación de prueba (ci.yml) y para la que se
# publica (release.yml): así lo que se prueba es lo que se publica. Entre un paso y otro, cada una
# compila lo suyo con «npx tauri android build».
#   bash scripts/android.sh prepare   crea el proyecto de Android y le pone lo nuestro: la actividad,
#                                     los permisos, la reducción de código (R8) y los iconos
#   bash scripts/android.sh sign      configura la firma con ANDROID_KEY_BASE64, ANDROID_KEY_ALIAS y
#                                     ANDROID_KEY_PASSWORD. Sin claves avisa y no hace nada; con ellas
#                                     deja «signed=true» como resultado del paso
#   bash scripts/android.sh check     comprueba el APK compilado: firma, páginas de 16 KB y lector de QR
set -euo pipefail
cd "$(dirname "$0")/.."

project=src-tauri/gen/android

prepare() {
  export NDK_HOME="${NDK_HOME:-${ANDROID_NDK_LATEST_HOME:?Falta el NDK de Android}}"
  echo "NDK_HOME=$NDK_HOME" >> "${GITHUB_ENV:-/dev/null}" # para compilar y comprobar
  npx tauri android init --ci

  # Actividad propia: respeta las barras del sistema y el teclado, y hace lo que la página no puede
  # (guardar archivos, imprimir, pedir permisos). Se sustituye la que genera Tauri.
  local activity
  activity="$(find "$project/app/src/main" -name MainActivity.kt | head -n 1)"
  if [ -z "$activity" ]; then
    echo "::error::No se encuentra MainActivity.kt en el proyecto de Android"
    exit 1
  fi
  echo "--- La que genera Tauri (se sustituye) ---"
  cat "$activity"
  cp src-tauri/android/MainActivity.kt "$activity"

  node scripts/android-manifest.mjs "$project"
  # Reducción de código (R8), con lo que tiene que conservar (src-tauri/android/creabel.pro).
  node scripts/android-r8.mjs "$project"
  npx tauri icon src-tauri/app-icon.svg
}

sign() {
  if [ -z "${ANDROID_KEY_BASE64:-}" ]; then
    echo "::warning::Sin claves de Android (ver docs/PUBLICAR.md): APK de depuración, que no se instala encima de uno firmado."
    return
  fi
  local store="${RUNNER_TEMP:?Falta RUNNER_TEMP}/keystore.jks"
  echo "$ANDROID_KEY_BASE64" | base64 -d > "$store"
  {
    echo "keyAlias=$ANDROID_KEY_ALIAS"
    echo "password=$ANDROID_KEY_PASSWORD"
    echo "storeFile=$store"
  } > "$project/keystore.properties"
  node scripts/android-signing.mjs "$project/app/build.gradle.kts"
  echo "signed=true" >> "${GITHUB_OUTPUT:-/dev/null}"
}

check() {
  bash scripts/android-check.sh "$project/app/build/outputs/apk"
  bash scripts/android-r8-check.sh "$project/app/build/outputs/apk"
}

case "${1:-}" in
  prepare|sign|check) "$1" ;;
  *) echo "Uso: bash scripts/android.sh prepare|sign|check"; exit 2 ;;
esac
