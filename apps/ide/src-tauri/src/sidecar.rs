//! The Node sidecar (#482): started with the app, killed with it, spoken to
//! in JSON-RPC 2.0 over stdio, one JSON message per line.
//!
//! Core to sidecar: `ipc.invoke` (requests), `window.event`,
//! `app.secondInstance` (notifications). Sidecar to core: `webview.send`
//! (notifications, delivered on the webview's event channel) and `host.<op>`
//! (requests, answered by host.rs). The sidecar logs to stderr only; lines
//! that start with `CODEXR_` (the benchmark's and smoke run's result lines)
//! are passed to this process's stdout, everything else to its stderr.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use crate::host;

type Pending = HashMap<u64, oneshot::Sender<Result<Value, String>>>;
type Job = Box<dyn FnOnce() + Send>;

/// Events for each webview: delivered on the channel its page registered,
/// or queued until it does (the page subscribes as it loads).
pub struct Events {
    channels: Mutex<HashMap<String, Channel<Value>>>,
    queued: Mutex<HashMap<String, Vec<Value>>>,
}

const MAX_QUEUED: usize = 2000;

impl Events {
    fn new() -> Self {
        Self { channels: Mutex::new(HashMap::new()), queued: Mutex::new(HashMap::new()) }
    }

    pub fn register(&self, label: &str, channel: Channel<Value>) {
        let queued = self.queued.lock().unwrap().remove(label).unwrap_or_default();
        if std::env::var_os("CODEXR_IPC_TRACE").is_some() {
            eprintln!("[codexr-ide] events: {label} registered channel {}, {} queued", channel.id(), queued.len());
        }
        for message in queued {
            let _ = channel.send(message);
        }
        self.channels.lock().unwrap().insert(label.to_string(), channel);
    }

    pub fn forget(&self, label: &str) {
        self.channels.lock().unwrap().remove(label);
        self.queued.lock().unwrap().remove(label);
    }

    pub fn deliver(&self, label: &str, message: Value) {
        if let Some(channel) = self.channels.lock().unwrap().get(label) {
            if let Err(error) = channel.send(message) {
                eprintln!("[codexr-ide] An event for {label} was not delivered: {error}");
            }
            return;
        }
        let mut queued = self.queued.lock().unwrap();
        let list = queued.entry(label.to_string()).or_default();
        if list.len() < MAX_QUEUED {
            list.push(message);
        }
    }
}

pub struct Sidecar {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Mutex<Pending>,
    next_id: AtomicU64,
    alive: AtomicBool,
    exiting: AtomicBool,
    /// The thread that runs the host requests of `host::runs_in_sequence`, started on first use.
    sequence: Mutex<Option<mpsc::Sender<Job>>>,
    pub events: Events,
}

impl Sidecar {
    pub fn new() -> Self {
        Self {
            stdin: Mutex::new(None),
            child: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            alive: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            sequence: Mutex::new(None),
            events: Events::new(),
        }
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub fn is_exiting(&self) -> bool {
        self.exiting.load(Ordering::SeqCst)
    }

    pub fn begin_exit(&self) {
        self.exiting.store(true, Ordering::SeqCst);
    }

    /// Starts `node out/sidecar/index.cjs <args>` (or `CODEXR_SIDECAR`) and the threads that serve it.
    /// The Node is the layout's (install.rs): `CODEXR_NODE`, the installed IDE's own, else `node` from PATH.
    /// An installed IDE tells the sidecar its resource folder (`CODEXR_RESOURCES`): the extension's
    /// core reads the Python backend, the templates and the scene libraries from there.
    /// `cache_dir` is the app's cache folder: V8's compile cache of the sidecar lives
    /// there (NODE_COMPILE_CACHE, about 45 ms of its start-up once warm) and the
    /// sidecar keeps its last display language beside it (locale.rs). `unset` are
    /// variables the core set for its webview only.
    pub fn start(self: &std::sync::Arc<Self>, app: AppHandle, layout: &crate::install::Layout, args: &[String], cache_dir: Option<&Path>, unset: &[&str]) -> Result<(), String> {
        let script = std::env::var_os("CODEXR_SIDECAR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| layout.out.join("sidecar").join("index.cjs"));
        if !script.is_file() {
            return Err(format!("The sidecar is missing ({}): run `npm run build` first.", script.display()));
        }
        let node = layout.node.display().to_string();
        let mut command = Command::new(&layout.node);
        command.arg(&script).args(args).env("CODEXR_TAURI", "1");
        match &layout.packaged {
            Some(resources) => command.env("CODEXR_RESOURCES", resources),
            None => command.env_remove("CODEXR_RESOURCES"),
        };
        for name in unset {
            command.env_remove(name);
        }
        // The core is a GUI program on Windows (main.rs): without this the sidecar, a console
        // program, would open a console window of its own. Its children hide theirs (windowsHide).
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        if let Some(dir) = cache_dir {
            // The sidecar takes both out of its environment before starting any child.
            command.env("NODE_COMPILE_CACHE", dir.join("node-compile-cache")).env("CODEXR_CACHE_DIR", dir);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Could not start the Node sidecar with `{node}`: {error}. Set CODEXR_NODE to a Node.js 24 binary."))?;
        eprintln!("[codexr-ide] Node sidecar started (pid {}, {node} {})", child.id(), script.display());
        let stdout = child.stdout.take().ok_or("no sidecar stdout")?;
        let stderr = child.stderr.take().ok_or("no sidecar stderr")?;
        *self.stdin.lock().unwrap() = child.stdin.take();
        *self.child.lock().unwrap() = Some(child);
        self.alive.store(true, Ordering::SeqCst);

        // The sidecar's logs, and the result lines harnesses read from stdout.
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if line.starts_with("CODEXR_") {
                    let mut out = std::io::stdout().lock();
                    let _ = writeln!(out, "{line}");
                    let _ = out.flush();
                } else {
                    eprintln!("{line}");
                }
            }
        });

        // The protocol.
        {
            let this = self.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if line.trim().is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<Value>(&line) {
                        Ok(message) => this.receive(&app, message),
                        Err(error) => eprintln!("[codexr-ide] Sidecar sent a line that is not JSON ({error}): {}", line.chars().take(200).collect::<String>()),
                    }
                }
            });
        }

        // Supervision: a sidecar that dies while the app runs ends the app, with a message.
        {
            let this = self.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(200));
                let status = match this.child.lock().unwrap().as_mut() {
                    Some(child) => child.try_wait(),
                    None => return,
                };
                match status {
                    Ok(None) => continue,
                    Ok(Some(status)) => {
                        this.died();
                        app.state::<std::sync::Arc<host::Shell>>().release_csp();
                        // #499: nothing waits for the sidecar's IPC any more either.
                        if let Some(native) = app.try_state::<std::sync::Arc<crate::native::Native>>() {
                            native.open_ipc();
                        }
                        if !this.is_exiting() {
                            eprintln!("[codexr-ide] The Node sidecar exited unexpectedly ({status}).");
                            host::show_fatal(&app, &format!("The Code-XR IDE's Node process stopped ({status}). The IDE will close; its log is in the terminal that started it."));
                            app.exit(1);
                        }
                        return;
                    }
                    Err(error) => {
                        eprintln!("[codexr-ide] Cannot watch the sidecar: {error}");
                        return;
                    }
                }
            });
        }
        Ok(())
    }

    fn died(&self) {
        self.alive.store(false, Ordering::SeqCst);
        *self.stdin.lock().unwrap() = None;
        for (_, waiter) in self.pending.lock().unwrap().drain() {
            let _ = waiter.send(Err("The IDE's Node process is gone.".into()));
        }
    }

    pub fn kill(&self) {
        self.exiting.store(true, Ordering::SeqCst);
        *self.stdin.lock().unwrap() = None;
        if let Some(child) = self.child.lock().unwrap().as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.alive.store(false, Ordering::SeqCst);
    }

    fn write(&self, message: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(message).map_err(|error| error.to_string())?;
        line.push('\n');
        let mut stdin = self.stdin.lock().unwrap();
        let writer = stdin.as_mut().ok_or("The IDE's Node process is not running.")?;
        writer.write_all(line.as_bytes()).and_then(|_| writer.flush()).map_err(|error| error.to_string())
    }

    pub fn notify(&self, method: &str, params: Value) {
        if self.is_alive() {
            if let Err(error) = self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params })) {
                eprintln!("[codexr-ide] Could not notify the sidecar ({method}): {error}");
            }
        }
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.send_request(method, params)?.await
    }

    /// Writes the request at once (in the caller's order, #497) and returns the wait for its answer.
    pub fn send_request(&self, method: &str, params: Value) -> Result<impl std::future::Future<Output = Result<Value, String>>, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, sender);
        if let Err(error) = self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        Ok(async move { receiver.await.unwrap_or_else(|_| Err("The IDE's Node process is gone.".into())) })
    }

    fn respond(&self, id: Value, result: Result<Value, String>) {
        let message = match result {
            Ok(value) => json!({ "jsonrpc": "2.0", "id": id, "result": value }),
            Err(message) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } }),
        };
        if let Err(error) = self.write(&message) {
            eprintln!("[codexr-ide] Could not answer the sidecar: {error}");
        }
    }

    /// Runs `job` after every job queued before it, on the sequence thread (started here the first time).
    fn run_in_sequence(&self, job: Job) {
        let mut sequence = self.sequence.lock().unwrap();
        let sender = sequence.get_or_insert_with(|| {
            let (sender, receiver) = mpsc::channel::<Job>();
            std::thread::spawn(move || {
                for job in receiver {
                    job();
                }
            });
            sender
        });
        if let Err(mpsc::SendError(job)) = sender.send(job) {
            // The thread is gone (a job panicked): start another one for this job and the next.
            *sequence = None;
            drop(sequence);
            self.run_in_sequence(job);
        }
    }

    fn receive(self: &std::sync::Arc<Self>, app: &AppHandle, message: Value) {
        if let Some(method) = message.get("method").and_then(Value::as_str) {
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            if method == "webview.send" {
                let label = params.get("window").and_then(Value::as_str).unwrap_or_default().to_string();
                let channel = params.get("channel").cloned().unwrap_or(Value::Null);
                let payload = params.get("payload").cloned().unwrap_or(Value::Null);
                self.events.deliver(&label, json!({ "channel": channel, "payload": payload }));
                return;
            }
            let Some(op) = method.strip_prefix("host.") else {
                eprintln!("[codexr-ide] Unknown sidecar method {method}");
                return;
            };
            let id = message.get("id").cloned().filter(|id| !id.is_null());
            let op = op.to_string();
            let this = self.clone();
            let app = app.clone();
            let run = move || {
                let result = host::handle(&app, &this, &op, &params);
                match id {
                    Some(id) => this.respond(id, result),
                    None => {
                        if let Err(error) = result {
                            eprintln!("[codexr-ide] host.{op} failed: {error}");
                        }
                    }
                }
            };
            if host::runs_in_order(method) {
                // Never blocks (it only posts to the event loop), and must keep its order.
                run();
            } else if host::runs_in_sequence(method) {
                // May block, and must keep its order: queued for the one thread that runs them.
                self.run_in_sequence(Box::new(run));
            } else {
                // Host operations may block (dialogs, creating a webview): each runs on its own thread.
                std::thread::spawn(run);
            }
            return;
        }
        let Some(id) = message.get("id").and_then(Value::as_u64) else {
            return;
        };
        let Some(waiter) = self.pending.lock().unwrap().remove(&id) else {
            return;
        };
        let result = match message.get("error") {
            Some(error) => Err(error.get("message").and_then(Value::as_str).unwrap_or("Sidecar error.").to_string()),
            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
        };
        let _ = waiter.send(result);
    }
}
