// Emparejamiento por QR (solo escritorio): un servidor HTTP pequeño que comparte con los
// dispositivos emparejados la carpeta `hub` de los datos de la aplicación. Habla el mismo
// subconjunto de WebDAV que usa Creabel para sincronizar (PROPFIND, GET, PUT, MKCOL, DELETE),
// así que el móvil se sincroniza con el PC igual que con un servidor WebDAV.
//
// Seguridad: el código del emparejamiento lo conocen los dos, pero no viaja nunca (la otra mitad
// está en local/hubauth.js):
//  1. el dispositivo saluda (GET /creabel-hello?n=<número al azar>) y se le contesta con otro número
//     (s) y una prueba de que se conoce el código: HMAC(código, «hello», n, s). Un equipo que se haga
//     pasar por este no puede darla, y el dispositivo no le envía nada;
//  2. con los dos números sale la clave de esa conexión, HMAC(código, «session», n, s), y con ella
//     van firmadas las peticiones («Authorization: Creabel1 <s>.<cuenta>.<huella>.<firma>»: método,
//     ruta, una cuenta que no se repite y la huella SHA-256 del contenido) y las respuestas
//     (cabecera x-creabel-mac).
// Además, las rutas solo admiten letras, números, punto, guion y guion bajo (nada de «..»), y no se
// sirve nada fuera de la carpeta `hub`. El servidor solo está abierto mientras el usuario lo tenga
// activado en Ajustes → Sincronización.
//
// Cada petición se atiende en su propio hilo: un móvil que se queda sin wifi a mitad de un envío deja
// el suyo esperando, pero no a los demás dispositivos.
//
// Descubrimiento: el router puede dar al PC otra dirección (DHCP) y entonces la que guardó el
// móvil al emparejarse deja de valer. Por eso, mientras comparte, el PC también escucha en UDP
// (mismo número de puerto) la pregunta «¿dónde estás?» que el móvil lanza a toda la red, y
// contesta solo si trae la huella de su código (MD5 de «creabel:<código>», calculada en la
// interfaz). El móvil saluda a quien contesta (ver arriba) y, si demuestra que tiene el código,
// guarda su dirección. Mensajes: «CREABEL?1 <huella>» y «CREABEL!1 <huella> <puerto>».
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::net::{SocketAddr, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tiny_http::{Header, Request, Response, Server};

/// Peticiones que se atienden a la vez. Las que llevan más de STUCK se dan por colgadas y no cuentan.
const MAX_ACTIVE: usize = 16;
const STUCK: Duration = Duration::from_secs(300);
/// Hilos en total, contando los colgados.
const MAX_THREADS: usize = 128;
/// Lo más grande que se acepta en un envío.
const MAX_BODY: u64 = 512 * 1024 * 1024;
/// Conexiones reconocidas que se recuerdan, y cuánto puede desordenarse la cuenta de sus peticiones.
const MAX_SESSIONS: usize = 128;
const WINDOW: u64 = 1024;

fn sign(key: &[u8], parts: &[&str]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC admite claves de cualquier longitud");
    mac.update(parts.join("\n").as_bytes());
    mac.finalize().into_bytes().into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn print_of(body: &[u8]) -> String {
    hex(&Sha256::digest(body))
}

/// Compara dos textos tardando siempre lo mismo, para que el tiempo no diga cuánto se ha acertado.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Una conexión reconocida: su clave y las cuentas ya usadas (una petición no vale dos veces).
struct Session {
    key: [u8; 32],
    highest: u64,
    seen: HashSet<u64>,
    /// Ha llegado alguna petición bien firmada: al otro lado también tienen el código.
    proved: bool,
    last: Instant,
}

/// Una petición admitida: con qué se firma la respuesta y qué huella tiene que tener el contenido.
struct Pass {
    key: [u8; 32],
    count: String,
    print: String,
}

/// Quién puede entrar: el código del emparejamiento y las conexiones reconocidas.
struct Gate {
    token: RwLock<String>,
    sessions: Mutex<HashMap<String, Session>>,
}

impl Gate {
    fn new(token: String) -> Self {
        Gate { token: RwLock::new(token), sessions: Mutex::new(HashMap::new()) }
    }

    /// Cambia el código. Las conexiones hechas con el anterior dejan de valer.
    fn renew(&self, token: String) -> Result<(), String> {
        let mut current = self.token.write().map_err(|_| "estado bloqueado".to_string())?;
        if *current != token {
            *current = token;
            self.sessions.lock().map_err(|_| "estado bloqueado".to_string())?.clear();
        }
        Ok(())
    }

    /// Contesta a un saludo: { s, proof }. None si el número no tiene la forma debida.
    fn hello(&self, n: &str) -> Option<String> {
        if n.len() != 32 || !n.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let mut bytes = [0u8; 16];
        getrandom::getrandom(&mut bytes).ok()?;
        let s = hex(&bytes);
        // (El código queda cogido hasta el final, para que no cambie a mitad: ver renew.)
        let token = self.token.read().ok()?;
        if token.is_empty() {
            return None;
        }
        let proof = hex(&sign(token.as_bytes(), &["hello", n, &s]));
        let key = sign(token.as_bytes(), &["session", n, &s]);
        let mut sessions = self.sessions.lock().ok()?;
        while sessions.len() >= MAX_SESSIONS {
            // Sobra la que lleva más tiempo sin usarse; antes, las que solo han saludado.
            let oldest = sessions.iter().min_by_key(|(_, x)| (x.proved, x.last)).map(|(id, _)| id.clone())?;
            sessions.remove(&oldest);
        }
        sessions.insert(s.clone(), Session { key, highest: 0, seen: HashSet::new(), proved: false, last: Instant::now() });
        Some(format!("{{\"s\":\"{}\",\"proof\":\"{}\"}}", s, proof))
    }

    /// Mira la firma de una petición. None: no se admite.
    fn admit(&self, authorization: &str, method: &str, path: &str) -> Option<Pass> {
        let mut parts = authorization.strip_prefix("Creabel1 ")?.split('.');
        let (s, count, print, mac) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
        let number: u64 = count.parse().ok()?;
        let mut sessions = self.sessions.lock().ok()?;
        let session = sessions.get_mut(s)?;
        if !same(mac, &hex(&sign(&session.key, &["req", method, path, count, print]))) {
            return None;
        }
        if number.saturating_add(WINDOW) <= session.highest || !session.seen.insert(number) {
            return None;
        }
        let highest = session.highest.max(number);
        session.highest = highest;
        session.seen.retain(|x| x.saturating_add(WINDOW) > highest);
        session.proved = true;
        session.last = Instant::now();
        Some(Pass { key: session.key, count: count.to_string(), print: print.to_string() })
    }
}

/// El servidor abierto: en qué puerto, quién puede entrar y los hilos que atienden.
struct Running {
    server: Arc<Server>,
    port: u16,
    gate: Arc<Gate>,
    key: Arc<RwLock<String>>,
    stop: Arc<AtomicBool>,
    worker: JoinHandle<()>,
    responder: Option<JoinHandle<()>>,
}

/// Contesta a «¿dónde estás?» (ver arriba). None si no se ha podido abrir el puerto UDP: el
/// emparejamiento sigue funcionando, solo que sin encontrar al PC si cambia de dirección.
fn start_responder(port: u16, key: Arc<RwLock<String>>, stop: Arc<AtomicBool>) -> Option<JoinHandle<()>> {
    let socket = UdpSocket::bind(("0.0.0.0", port)).ok()?;
    socket.set_read_timeout(Some(Duration::from_millis(400))).ok()?;
    Some(thread::spawn(move || {
        let mut buf = [0u8; 256];
        while !stop.load(Ordering::Relaxed) {
            let (n, from) = match socket.recv_from(&mut buf) {
                Ok(r) => r,
                Err(_) => continue,
            };
            let text = String::from_utf8_lossy(&buf[..n]).to_string();
            let mut parts = text.split_whitespace();
            if parts.next() != Some("CREABEL?1") {
                continue;
            }
            let asked = parts.next().unwrap_or("");
            let mine = key.read().map(|k| k.clone()).unwrap_or_default();
            if !mine.is_empty() && asked == mine {
                let _ = socket.send_to(format!("CREABEL!1 {} {}", mine, port).as_bytes(), from);
            }
        }
    }))
}

#[derive(Default)]
pub struct HubState(Mutex<Option<Running>>);

fn hub_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("hub");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Cierra el servidor y suelta el puerto.
fn shutdown(run: Running) {
    let Running { server, port, worker, stop, responder, .. } = run;
    stop.store(true, Ordering::Relaxed);
    server.unblock();
    let _ = worker.join();
    if let Some(responder) = responder {
        let _ = responder.join();
    }
    drop(server);
    // tiny_http despierta su hilo de escucha conectándose a la dirección en la que escucha, y en
    // Windows eso no funciona con 0.0.0.0: se le despierta desde aquí para que suelte el puerto.
    let _ = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(300));
}

/// Abre la carpeta compartida. `key`: la huella del código para el descubrimiento (ver arriba).
#[tauri::command]
pub async fn hub_start(app: AppHandle, state: State<'_, HubState>, port: u16, token: String, key: Option<String>) -> Result<(), String> {
    if token.len() < 12 {
        return Err("código demasiado corto".into());
    }
    let key = key.unwrap_or_default();
    let root = hub_root(&app)?;
    let mut guard = state.0.lock().map_err(|_| "estado bloqueado".to_string())?;
    // Ya está abierta en ese puerto: solo cambia el código.
    if let Some(run) = guard.as_ref() {
        if run.port == port {
            run.gate.renew(token)?;
            *run.key.write().map_err(|_| "estado bloqueado".to_string())? = key;
            return Ok(());
        }
    }
    if let Some(old) = guard.take() {
        shutdown(old);
    }
    // Si se acaba de cerrar, el sistema puede tardar un momento en soltar el puerto.
    let mut server = None;
    let mut last = String::new();
    for _ in 0..20 {
        match Server::http(("0.0.0.0", port)) {
            Ok(s) => {
                server = Some(Arc::new(s));
                break;
            }
            Err(e) => {
                last = e.to_string();
                thread::sleep(Duration::from_millis(100));
            }
        }
    }
    let server = server.ok_or(last)?;
    let gate = Arc::new(Gate::new(token));
    let stop = Arc::new(AtomicBool::new(false));
    let worker = {
        let (server, gate, stop) = (server.clone(), gate.clone(), stop.clone());
        thread::spawn(move || attend(&server, &Arc::new(root), &gate, &stop))
    };
    let key = Arc::new(RwLock::new(key));
    let responder = start_responder(port, key.clone(), stop.clone());
    *guard = Some(Running { server, port, gate, key, stop, worker, responder });
    Ok(())
}

/// Reparte las peticiones, cada una a su hilo. Esos hilos no tienen el servidor: aunque alguno se
/// quede colgado, al cerrar se suelta el puerto igual.
fn attend(server: &Server, root: &Arc<PathBuf>, gate: &Arc<Gate>, stop: &AtomicBool) {
    let active: Arc<Mutex<HashMap<u64, Instant>>> = Arc::new(Mutex::new(HashMap::new()));
    let mut next = 0u64;
    while !stop.load(Ordering::Relaxed) {
        let request = match server.recv_timeout(Duration::from_millis(400)) {
            Ok(Some(request)) => request,
            Ok(None) => continue,
            Err(_) => {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        let (working, total) = active
            .lock()
            .map(|a| (a.values().filter(|since| since.elapsed() < STUCK).count(), a.len()))
            .unwrap_or((0, 0));
        if working >= MAX_ACTIVE || total >= MAX_THREADS {
            reply(request, Answer::empty(503), None);
            continue;
        }
        next += 1;
        let id = next;
        if let Ok(mut a) = active.lock() {
            a.insert(id, Instant::now());
        }
        let (root, gate, list) = (root.clone(), gate.clone(), active.clone());
        let started = thread::Builder::new().spawn(move || {
            handle(&root, &gate, request);
            if let Ok(mut a) = list.lock() {
                a.remove(&id);
            }
        });
        if started.is_err() {
            if let Ok(mut a) = active.lock() {
                a.remove(&id);
            }
        }
    }
}

#[tauri::command]
pub async fn hub_stop(state: State<'_, HubState>) -> Result<(), String> {
    let old = state.0.lock().map_err(|_| "estado bloqueado".to_string())?.take();
    if let Some(old) = old {
        shutdown(old);
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Address {
    ip: String,
    name: String,
}

/// Adaptadores que no llevan a otros dispositivos de la casa (máquinas virtuales, WSL, Docker…).
const VIRTUAL: [&str; 10] = [
    "vethernet", "virtualbox", "vmware", "hyper-v", "docker", "loopback", "bluetooth", "wsl", "vbox", "default switch",
];

/// Direcciones IPv4 de este equipo en sus redes de verdad, con el nombre del adaptador:
/// primero las de la red de casa (192.168…, 10…, 172.16–31…), luego las de una VPN como
/// Tailscale (100.64–127…) y al final el resto.
#[tauri::command]
pub fn hub_addresses() -> Vec<Address> {
    let mut out: Vec<Address> = Vec::new();
    if let Ok(list) = local_ip_address::list_afinet_netifas() {
        for (name, ip) in list {
            if let std::net::IpAddr::V4(v4) = ip {
                let lower = name.to_lowercase();
                if v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || VIRTUAL.iter().any(|v| lower.contains(v)) {
                    continue;
                }
                if !out.iter().any(|a| a.ip == v4.to_string()) {
                    out.push(Address { ip: v4.to_string(), name });
                }
            }
        }
    }
    let rank = |ip: &str| -> u8 {
        let o: Vec<u8> = ip.split('.').filter_map(|p| p.parse().ok()).collect();
        if o.len() != 4 {
            return 9;
        }
        if o[0] == 192 && o[1] == 168 || o[0] == 10 || o[0] == 172 && (16..=31).contains(&o[1]) {
            0
        } else if o[0] == 100 && (64..=127).contains(&o[1]) {
            1
        } else {
            2
        }
    };
    out.sort_by(|a, b| rank(&a.ip).cmp(&rank(&b.ip)).then(a.ip.cmp(&b.ip)));
    out
}

/// Un guion de PowerShell en el formato de -EncodedCommand (UTF-16 en base64): así las comillas
/// y los espacios de las rutas no se pierden por el camino.
#[cfg(windows)]
fn encode_script(script: &str) -> String {
    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut encoded = String::with_capacity(bytes.len() * 4 / 3 + 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        encoded.push(B64[(n >> 18) as usize & 63] as char);
        encoded.push(B64[(n >> 12) as usize & 63] as char);
        encoded.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        encoded.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    encoded
}

/// Ejecuta un guion de PowerShell sin ventana.
#[cfg(windows)]
fn powershell(script: &str) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    std::process::Command::new(format!("{}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", root))
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encode_script(script)])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
}

/// Texto entre comillas simples para PowerShell.
#[cfg(windows)]
fn ps_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// Las redes a las que está conectado el equipo y si Windows las tiene como Públicas o Privadas:
/// JSON [{ name, alias, category }] (category: Public, Private o DomainAuthenticated).
#[tauri::command]
pub async fn network_profiles() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(network_profiles_now)
        .await
        .map_err(|e| e.to_string())?
}

fn network_profiles_now() -> Result<String, String> {
    #[cfg(windows)]
    {
        let script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
            ConvertTo-Json -Compress -InputObject @(Get-NetConnectionProfile | ForEach-Object { [pscustomobject]@{ name = [string]$_.Name; alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } })";
        let output = powershell(script).map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
    #[cfg(not(windows))]
    {
        Ok(String::from("[]"))
    }
}

/// ¿Bloquea el cortafuegos de Windows a Creabel en alguna de las redes a las que está conectado
/// el equipo? Solo lee (no hace falta ser administrador). Para cada red cuyo perfil del
/// cortafuegos está activado, mira si hay una regla de entrada que permita a Creabel en ese
/// perfil (y ninguna que lo bloquee). JSON { checked, blocked: [{ name, alias, category }] }.
/// Otros cortafuegos o antivirus no se ven: para eso está la ayuda de la pantalla.
#[tauri::command]
pub async fn firewall_status() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(firewall_status_now)
        .await
        .map_err(|e| e.to_string())?
}

fn firewall_status_now() -> Result<String, String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let script = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$exe = __EXE__
$fw = @{}
Get-NetFirewallProfile | ForEach-Object { $fw[[string]$_.Name] = ([string]$_.Enabled -ne 'False') }
$rules = @(Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Enabled -eq 'True' })
$out = @()
foreach ($n in @(Get-NetConnectionProfile)) {
  $cat = [string]$n.NetworkCategory
  $prof = if ($cat -eq 'DomainAuthenticated') { 'Domain' } else { $cat }
  if (-not $fw[$prof]) { continue }
  $applies = @($rules | Where-Object { $p = [string]$_.Profile; $p -eq 'Any' -or (($p -split ',\s*') -contains $prof) })
  $allow = @($applies | Where-Object { [string]$_.Action -eq 'Allow' })
  $block = @($applies | Where-Object { [string]$_.Action -eq 'Block' })
  if ($block.Count -or -not $allow.Count) { $out += [pscustomobject]@{ name = [string]$n.Name; alias = [string]$n.InterfaceAlias; category = $cat } }
}
ConvertTo-Json -Compress -InputObject @{ checked = $true; blocked = @($out) }
"#
        .replace("__EXE__", &ps_quote(&exe.display().to_string()));
        let output = powershell(&script).map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
    #[cfg(not(windows))]
    {
        Ok(String::from("{\"checked\":false,\"blocked\":[]}"))
    }
}

/// Deja a Creabel recibir conexiones de los otros dispositivos, con permiso de administrador
/// (Windows lo pide una vez):
///  - quita las reglas de entrada que hubiera para Creabel (también las de bloqueo que Windows
///    crea si alguna vez se le dijo que no) y crea una que lo permite en redes privadas, o en
///    todas si `public`;
///  - y, si el usuario lo ha elegido, marca como privadas las redes `private_aliases` (por
///    ejemplo, la wifi de casa que Windows tenía como pública).
/// Devuelve "ok", "cancelled" (se ha dicho que no al permiso) o "failed".
#[tauri::command]
pub async fn firewall_allow(public: bool, private_aliases: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || firewall_allow_now(public, private_aliases))
        .await
        .map_err(|e| e.to_string())?
}

fn firewall_allow_now(public: bool, private_aliases: Vec<String>) -> Result<String, String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let profile = if public { "Any" } else { "Private,Domain" };
        let mut inner = format!(
            "$ErrorActionPreference = 'Stop'\n\
             try {{\n\
             $exe = {exe}\n\
             Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object {{ [string]$_.Direction -eq 'Inbound' }} | Remove-NetFirewallRule\n\
             New-NetFirewallRule -DisplayName 'Creabel' -Description 'Sincronizar Creabel con tus otros dispositivos' -Direction Inbound -Action Allow -Program $exe -Profile {profile} | Out-Null\n",
            exe = ps_quote(&exe.display().to_string()),
            profile = profile
        );
        for alias in private_aliases.iter().filter(|a| !a.is_empty() && !a.chars().any(char::is_control)) {
            inner.push_str(&format!("Set-NetConnectionProfile -InterfaceAlias {} -NetworkCategory Private\n", ps_quote(alias)));
        }
        inner.push_str("exit 0\n} catch { exit 2 }\n");
        let outer = format!(
            "try {{ $p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoProfile -NonInteractive -EncodedCommand {}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode }} catch {{ exit 1223 }}",
            encode_script(&inner)
        );
        let output = powershell(&outer).map_err(|e| e.to_string())?;
        Ok(match output.status.code() {
            Some(0) => "ok",
            Some(1223) => "cancelled",
            _ => "failed",
        }
        .to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (public, private_aliases);
        Ok("failed".into())
    }
}

/// El código QR de un texto, como SVG.
#[tauri::command]
pub fn qr_svg(text: String) -> Result<String, String> {
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .build())
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("cabecera válida")
}

/// Lo que se va a contestar.
struct Answer {
    status: u16,
    body: Vec<u8>,
    kind: &'static str,
}

impl Answer {
    fn empty(status: u16) -> Self {
        Answer { status, body: Vec::new(), kind: "text/plain; charset=utf-8" }
    }
}

/// Envía la respuesta, firmada si la petición venía de una conexión reconocida.
fn reply(request: Request, answer: Answer, pass: Option<&Pass>) {
    let Answer { status, body, kind } = answer;
    let seal = pass.map(|p| hex(&sign(&p.key, &["res", &p.count, &status.to_string(), &print_of(&body)])));
    let mut response = Response::from_data(body).with_status_code(status).with_header(header("Content-Type", kind));
    if let Some(seal) = seal {
        response = response.with_header(header("x-creabel-mac", &seal));
    }
    let _ = request.respond(response);
}

/// Ruta pedida, dentro de la carpeta compartida. None si trae algo no permitido.
fn safe_path(url: &str) -> Option<PathBuf> {
    let path = url.split('?').next().unwrap_or("");
    let mut out = PathBuf::new();
    for part in path.split('/').filter(|p| !p.is_empty()) {
        let ok = part != "."
            && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_');
        if !ok {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

fn href_of(rel: &Path, dir: bool) -> String {
    let mut href = String::from("/");
    let parts: Vec<String> = rel.iter().map(|p| p.to_string_lossy().to_string()).collect();
    href.push_str(&parts.join("/"));
    if dir && !href.ends_with('/') {
        href.push('/');
    }
    href
}

/// Una entrada de la lista. De los archivos va también el tamaño: así se ve si alguno está a medias.
fn entry_xml(href: &str, path: &Path) -> String {
    let dir = path.is_dir();
    let size = if dir { None } else { path.metadata().ok().map(|m| m.len()) };
    format!(
        "<d:response><d:href>{}</d:href><d:propstat><d:prop><d:resourcetype>{}</d:resourcetype>{}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>",
        href,
        if dir { "<d:collection/>" } else { "" },
        size.map(|n| format!("<d:getcontentlength>{}</d:getcontentlength>", n)).unwrap_or_default()
    )
}

/// Atiende una petición: el saludo o, si viene bien firmada, lo que pida.
fn handle(root: &Path, gate: &Gate, mut request: Request) {
    let method = request.method().to_string().to_ascii_uppercase();
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((url.as_str(), ""));
    if method == "GET" && path == "/creabel-hello" {
        let answer = match gate.hello(query.strip_prefix("n=").unwrap_or("")) {
            Some(json) => Answer { status: 200, body: json.into_bytes(), kind: "application/json" },
            None => Answer::empty(400),
        };
        reply(request, answer, None);
        return;
    }
    let authorization = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str().to_string())
        .unwrap_or_default();
    let pass = match gate.admit(&authorization, &method, path) {
        Some(pass) => pass,
        None => {
            reply(request, Answer::empty(401), None);
            return;
        }
    };
    let mut body = Vec::new();
    let read = request.as_reader().take(MAX_BODY + 1).read_to_end(&mut body);
    let answer = if read.is_err() || print_of(&body) != pass.print {
        Answer::empty(if body.len() as u64 > MAX_BODY { 413 } else { 400 })
    } else {
        match safe_path(path) {
            Some(rel) => serve(root, &rel, &method, &body),
            None => Answer::empty(400),
        }
    };
    reply(request, answer, Some(&pass));
}

/// Hace lo que pide una petición ya admitida.
fn serve(root: &Path, rel: &Path, method: &str, body: &[u8]) -> Answer {
    // Dos envíos del mismo archivo a la vez no pueden escribir en el mismo temporal.
    static PARTIAL: AtomicU64 = AtomicU64::new(0);
    let full = root.join(rel);
    match method {
        "GET" => {
            if !full.is_file() {
                return Answer::empty(404);
            }
            match fs::read(&full) {
                Ok(data) => Answer { status: 200, body: data, kind: "application/octet-stream" },
                Err(_) => Answer::empty(500),
            }
        }
        "PUT" => {
            if let Some(parent) = full.parent() {
                let _ = fs::create_dir_all(parent);
            }
            // Se escribe aparte y se cambia de nombre al final: nunca queda un archivo a medias.
            let name = full.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let tmp = full.with_file_name(format!("{}.{}.parcial", name, PARTIAL.fetch_add(1, Ordering::Relaxed)));
            match fs::write(&tmp, body).and_then(|_| fs::rename(&tmp, &full)) {
                Ok(_) => Answer::empty(201),
                Err(_) => {
                    let _ = fs::remove_file(&tmp);
                    Answer::empty(500)
                }
            }
        }
        "DELETE" => {
            let result = if full.is_dir() { fs::remove_dir_all(&full) } else { fs::remove_file(&full) };
            Answer::empty(if result.is_ok() { 204 } else { 404 })
        }
        "MKCOL" => {
            if full.exists() {
                return Answer::empty(405);
            }
            Answer::empty(if fs::create_dir_all(&full).is_ok() { 201 } else { 500 })
        }
        "PROPFIND" => {
            if !full.exists() {
                return Answer::empty(404);
            }
            let mut xml = String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?><d:multistatus xmlns:d=\"DAV:\">");
            xml.push_str(&entry_xml(&href_of(rel, full.is_dir()), &full));
            if full.is_dir() {
                // Si no se puede leer, es un error: una lista vacía querría decir que no hay nada.
                let entries = match fs::read_dir(&full) {
                    Ok(entries) => entries,
                    Err(_) => return Answer::empty(500),
                };
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.ends_with(".parcial") {
                        continue;
                    }
                    let path = entry.path();
                    xml.push_str(&entry_xml(&href_of(&rel.join(&name), path.is_dir()), &path));
                }
            }
            xml.push_str("</d:multistatus>");
            Answer { status: 207, body: xml.into_bytes(), kind: "application/xml; charset=utf-8" }
        }
        _ => Answer::empty(405),
    }
}
