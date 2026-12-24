#!/usr/bin/env bash
# Comprueba, en el APK recién compilado, que la reducción de código (R8) no ha dejado sin constructor
# las clases que el lector de QR (ML Kit) crea por su nombre: sin él, la aplicación se cierra sola al
# abrir el lector, y solo se ve en un teléfono. Si falta alguno, detiene la compilación.
# Las reglas que los conservan están en src-tauri/android/creabel.pro.
# Uso: bash scripts/android-r8-check.sh <APK o carpeta donde buscarlo>
set -euo pipefail

where="${1:-src-tauri/gen/android/app/build/outputs/apk}"
if [ -f "$where" ]; then apk="$where"; else apk="$(find "$where" -name '*.apk' | head -n 1)"; fi
if [ -z "$apk" ] || [ ! -f "$apk" ]; then
  echo "::error::No se encuentra el APK en $where"
  exit 1
fi
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
tools="$sdk/build-tools/$(ls "$sdk/build-tools" | sort -V | tail -n 1)"

# Los nombres están en el manifiesto: «com.google.firebase.components:<clase>».
names="$("$tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk" \
  | grep -oE 'com\.google\.firebase\.components:[A-Za-z0-9_.$]+' | cut -d: -f2 | sort -u || true)"
if [ -z "$names" ]; then
  echo "::error::El manifiesto no tiene las clases del lector de QR (¿ha cambiado el complemento?): revisa scripts/android-r8-check.sh"
  exit 1
fi

# Las clases del APK (de todos sus .dex) que tienen un constructor sin parámetros, una por línea.
tmp="$(mktemp -d)"
unzip -q "$apk" '*.dex' -d "$tmp"
built="$(for dex in "$tmp"/*.dex; do "$tools/dexdump" -l plain "$dex"; done | tr -d '\r' | awk '
  /^ *Class descriptor/ { split($0, p, "\047"); name = substr(p[2], 2, length(p[2]) - 2); gsub("/", ".", name) }
  /^ *name *: / { method = $0 }
  /^ *type *: / { if (method ~ /\047<init>\047/ && $0 ~ /\047\(\)V\047/) print name; method = "" }
')"

missing=0
for name in $names; do
  if grep -qxF "$name" <<< "$built"; then
    echo "$name: con constructor"
  else
    echo "::error::R8 ha quitado $name o su constructor: el lector de QR cerraría la aplicación (ver src-tauri/android/creabel.pro)"
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 1
echo "- Lector de QR tras reducir el código: sí" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
