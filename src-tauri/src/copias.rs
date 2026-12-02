// Copias de seguridad en una carpeta que elige el usuario (solo escritorio): un disco, un USB, una
// unidad de red o una ruta como \\nas\copias (lo que haya montado el sistema: SMB/CIFS, NFS…), la
// carpeta de OneDrive o Google Drive… Las pide app/assets/js/backupdest.js.
//
// La página no puede escribir fuera de sus carpetas, y aquí tampoco se le abre el disco entero:
// estas órdenes solo crean, enseñan y borran archivos que acaben en «.creabel.zip». Nunca crean la
// carpeta: si una unidad de red no está conectada, es un error y no una carpeta nueva en otro sitio.
//
// Los errores llegan a la página como «tipo|mensaje» (NotFound|…, PermissionDenied|…).
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::ipc::{InvokeBody, Request};

const EXTENSION: &str = ".creabel.zip";
/// Final del nombre mientras se escribe: al acabar se cambia por el definitivo.
const PARTIAL: &str = ".parcial";

fn fail(error: io::Error) -> String {
    format!("{:?}|{}", error.kind(), error)
}

fn folder(dir: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(dir.trim());
    if !path.is_absolute() {
        return Err("InvalidPath|".into());
    }
    Ok(path)
}

fn file_in(dir: &str, name: &str) -> Result<PathBuf, String> {
    let allowed = name.len() > EXTENSION.len()
        && name.ends_with(EXTENSION)
        && !name.starts_with('.')
        && !name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c));
    if !allowed {
        return Err("InvalidName|".into());
    }
    Ok(folder(dir)?.join(name))
}

/// Lo que se escribe en el disco (o en la red) va fuera del hilo de la ventana.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("Other|{}", e))?
}

fn check_now(dir: &str) -> Result<(), String> {
    let path = folder(dir)?;
    if !path.is_dir() {
        return Err("NotFound|".into());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let probe = path.join(format!(".creabel-prueba-{}", stamp));
    fs::write(&probe, b"creabel").map_err(fail)?;
    fs::remove_file(&probe).map_err(fail)
}

/// Comprueba que la carpeta existe y se puede escribir en ella.
#[tauri::command]
pub async fn backup_check(dir: String) -> Result<(), String> {
    blocking(move || check_now(&dir)).await
}

fn list_now(dir: &str) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for entry in fs::read_dir(folder(dir)?).map_err(fail)? {
        let name = entry.map_err(fail)?.file_name().to_string_lossy().to_string();
        if name.ends_with(EXTENSION) {
            names.push(name);
        }
    }
    Ok(names)
}

/// Las copias que hay en la carpeta (sus nombres).
#[tauri::command]
pub async fn backup_list(dir: String) -> Result<Vec<String>, String> {
    blocking(move || list_now(&dir)).await
}

fn write_now(dir: &str, name: &str, at: u64, last: bool, bytes: &[u8]) -> Result<(), String> {
    let path = file_in(dir, name)?;
    let partial = path.with_file_name(format!("{}{}", name, PARTIAL));
    let write = || -> io::Result<()> {
        let mut file = OpenOptions::new().write(true).create(true).truncate(at == 0).open(&partial)?;
        file.seek(SeekFrom::Start(at))?;
        file.write_all(bytes)?;
        if last {
            // Que haya llegado de verdad al disco (o al servidor). Algún sistema de archivos de red
            // no sabe hacerlo: no es un fallo.
            if let Err(error) = file.sync_all() {
                if !matches!(error.kind(), ErrorKind::Unsupported | ErrorKind::InvalidInput) {
                    return Err(error);
                }
            }
            drop(file);
            if path.exists() {
                return Err(io::Error::from(ErrorKind::AlreadyExists));
            }
            fs::rename(&partial, &path)?;
        }
        Ok(())
    };
    let result = write();
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result.map_err(fail)
}

/// Deshace los «%XX» con los que la página manda la ruta y el nombre en las cabeceras.
fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = if bytes[i] == b'%' {
            bytes
                .get(i + 1..i + 3)
                .and_then(|h| std::str::from_utf8(h).ok())
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        } else {
            None
        };
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn header(request: &Request<'_>, name: &str) -> String {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(decode)
        .unwrap_or_default()
}

/// Escribe un trozo de una copia: x-dir y x-name dicen dónde, x-at en qué punto y x-last («1») si es
/// el último (entonces toma su nombre). Nunca pisa un archivo que ya exista.
#[tauri::command]
pub async fn backup_write(request: Request<'_>) -> Result<(), String> {
    let dir = header(&request, "x-dir");
    let name = header(&request, "x-name");
    let at: u64 = header(&request, "x-at").parse().map_err(|_| "InvalidInput|".to_string())?;
    let last = header(&request, "x-last") == "1";
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(data) => data.clone(),
        InvokeBody::Json(value) => value
            .as_array()
            .map(|list| list.iter().filter_map(|n| n.as_u64()).map(|n| n as u8).collect())
            .unwrap_or_default(),
        #[allow(unreachable_patterns)]
        _ => Vec::new(),
    };
    blocking(move || write_now(&dir, &name, at, last, &bytes)).await
}

fn remove_now(dir: &str, name: &str) -> Result<(), String> {
    match fs::remove_file(file_in(dir, name)?) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(fail(error)),
        _ => Ok(()),
    }
}

/// Borra una copia.
#[tauri::command]
pub async fn backup_remove(dir: String, name: String) -> Result<(), String> {
    blocking(move || remove_now(&dir, &name)).await
}
