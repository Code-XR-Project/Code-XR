//! The Node sidecar (#482): started with the app, killed with it, spoken to
//! in JSON-RPC 2.0 over stdio, one JSON message per line.
//!
//! Core to sidecar: `ipc.invoke` (requests), `window.event`,
//! `app.secondInstance` (notifications). Sidecar to core: `webview.send`
//! (notifications, delivered on the webview's event channel) and `host.<op>`
//! (requests, answered by host.rs). The sidecar logs to stderr and (#506) to a
//! rotating `sidecar.log` in the app's log folder; lines on its stderr that
//! start with `CODEXR_` (the benchmark's and smoke run's result lines) are
//! passed to this process's stdout, everything else to its stderr. A sidecar
//! that fails or dies shows a dialog naming that file (`fatal_message`).

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use crate::agent_processes::AgentProcesses;
use crate::child_exit::ChildExit;
use crate::host;

type Pending = HashMap<u64, oneshot::Sender<Result<Value, String>>>;
type Job = Box<dyn FnOnce() + Send>;

/// Events for each webview: delivered on the channel its page registered,
/// or queued until it does (the page subscribes as it loads).
pub struct Events {
    webviews: Mutex<HashMap<String, Listener>>,
}

enum Listener {
    Subscribed(Channel<Value>),
    Loading(Vec<Value>),
}

const MAX_QUEUED: usize = 2000;

impl Events {
    fn new() -> Self {
        Self { webviews: Mutex::new(HashMap::new()) }
    }

    pub fn register(&self, label: &str, channel: Channel<Value>) {
        // Under one lock with `deliver`: an event that comes meanwhile goes after the queued ones, not into a queue nobody reads.
        let mut webviews = self.webviews.lock().unwrap();
        let queued = match webviews.remove(label) {
            Some(Listener::Loading(queued)) => queued,
            _ => Vec::new(),
        };
        if std::env::var_os("CODEXR_IPC_TRACE").is_some() {
            eprintln!("[codexr-ide] events: {label} registered channel {}, {} queued", channel.id(), queued.len());
        }
        for message in queued {
            let _ = channel.send(message);
        }
        webviews.insert(label.to_string(), Listener::Subscribed(channel));
    }

    pub fn forget(&self, label: &str) {
        self.webviews.lock().unwrap().remove(label);
    }

    pub fn deliver(&self, label: &str, message: Value) {
        let mut webviews = self.webviews.lock().unwrap();
        match webviews.entry(label.to_string()).or_insert_with(|| Listener::Loading(Vec::new())) {
            Listener::Subscribed(channel) => {
                if let Err(error) = channel.send(message) {
                    eprintln!("[codexr-ide] An event for {label} was not delivered: {error}");
                }
            }
            Listener::Loading(queued) => {
                if queued.len() < MAX_QUEUED {
                    queued.push(message);
                }
            }
        }
    }
}

pub struct Sidecar {
    /// O31 (#534): the queue of the thread that writes to the sidecar's stdin (`spawn_writer`);
    /// None when no sidecar runs. A write only queues, so a sidecar that stops reading never
    /// blocks the caller (window events run on the UI thread).
    stdin: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    /// O31 (#534): how many lines the sidecar has sent, so the close handling can tell a hung
    /// sidecar from one that is answering (main.rs, close_guard.rs).
    heard: AtomicU64,
    /// O30 (#533): the process, watched by a thread blocked on its exit (child_exit.rs).
    child: Mutex<Option<ChildExit>>,
    pending: Mutex<Pending>,
    next_id: AtomicU64,
    alive: AtomicBool,
    exiting: AtomicBool,
    /// The thread that runs the host requests of `host::runs_in_sequence`, started on first use.
    sequence: Mutex<Option<mpsc::Sender<Job>>>,
    pub events: Events,
    /// #506: the sidecar's log file (`<app log dir>/sidecar.log`), named by the fatal dialog.
    log_file: Mutex<Option<PathBuf>>,
    /// #506: false in a benchmark or smoke run, which nobody watches: no dialog may hold it.
    interactive: AtomicBool,
    /// #506: the sidecar's last stderr lines that did not come from its logger (a crash before
    /// the log file opened, Node's own fatal errors), appended to the log file if it dies.
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    /// O22 (#524): the commands agents ran, killed if the sidecar dies or the app exits.
    pub agent_processes: AgentProcesses,
}

/// How many of the sidecar's last stderr lines are kept for its log (#506).
const STDERR_TAIL_LINES: usize = 60;
/// The sidecar logger's prefix (src/main/log.ts): those lines are in the log file already.
const LOGGER_PREFIX: &str = "[code-xr-ide]";
/// How long agents' commands get to end on SIGTERM before SIGKILL (O22, #524).
const AGENT_PROCESS_GRACE: Duration = Duration::from_millis(1500);
/// How long `kill` waits for the killed sidecar to be reaped (O30, #533).
const SIDECAR_KILL_WAIT: Duration = Duration::from_secs(5);
/// The log file's name in the log folder (src/main/logFile.ts `LOG_FILE_NAME`).
pub const LOG_FILE_NAME: &str = "sidecar.log";

/// Why the sidecar ended (#506).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarExit {
    /// It asked the core to end the app (`host.app.exit`) with this code.
    Requested(i32),
    /// The process ended on its own (a crash, `process.exit`), with this status.
    Unexpected(String),
}

/// #506: the message of the fatal dialog for a sidecar exit, or None when no dialog is due: a
/// requested exit with code 0, or a run nobody watches (a benchmark or smoke run). `started`:
/// the sidecar had opened IPC (its services were up). An installed IDE has no terminal, so the
/// dialog names the log file; without one (no log folder) the log is in the terminal.
pub fn fatal_message(exit: &SidecarExit, started: bool, interactive: bool, log_file: Option<&Path>) -> Option<String> {
    if !interactive || *exit == SidecarExit::Requested(0) {
        return None;
    }
    let what = match (exit, started) {
        (SidecarExit::Requested(code), false) => format!("The Code-XR IDE could not start (exit code {code})."),
        (SidecarExit::Requested(code), true) => format!("The Code-XR IDE stopped because of an error (exit code {code})."),
        (SidecarExit::Unexpected(status), false) => format!("The Code-XR IDE's Node process stopped while starting ({status})."),
        (SidecarExit::Unexpected(status), true) => format!("The Code-XR IDE's Node process stopped ({status})."),
    };
    let log = match log_file {
        Some(file) => format!("Its log, to attach to a report:\n{}", file.display()),
        None => "Its log is in the terminal that started it.".to_string(),
    };
    Some(format!("{what} The IDE will close.\n\n{log}"))
}

/// Appends the sidecar's last stderr lines to its log file, once it is gone (no other writer).
fn append_stderr_tail(file: &Path, status: &str, lines: &[String]) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut out = std::fs::OpenOptions::new().create(true).append(true).open(file)?;
    writeln!(out, "--- The Node process stopped ({status}); its last output that was not logged above: ---")?;
    for line in lines {
        writeln!(out, "{line}")?;
    }
    out.flush()
}

impl Sidecar {
    pub fn new() -> Self {
        Self {
            stdin: Mutex::new(None),
            heard: AtomicU64::new(0),
            child: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            alive: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            sequence: Mutex::new(None),
            events: Events::new(),
            log_file: Mutex::new(None),
            interactive: AtomicBool::new(true),
            stderr_tail: Arc::new(Mutex::new(VecDeque::new())),
            agent_processes: AgentProcesses::new(),
        }
    }

    /// O22 (#524): kills the commands agents ran that the sidecar did not stop (it died, or ran out of time).
    pub fn kill_agent_processes(&self) {
        let killed = self.agent_processes.kill_all(AGENT_PROCESS_GRACE);
        if killed > 0 {
            eprintln!("[codexr-ide] Stopped {killed} command(s) coding agents left running.");
        }
    }

    /// #506: the fatal dialog's message for this exit, if one is due (`fatal_message`).
    pub fn fatal_notice(&self, exit: &SidecarExit, started: bool) -> Option<String> {
        fatal_message(exit, started, self.interactive.load(Ordering::SeqCst), self.log_file.lock().unwrap().as_deref())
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
    /// variables the core set for its webview only. `log_dir` is the app's log folder: the
    /// sidecar keeps its rotating log there (`CODEXR_LOG_DIR`, src/main/logFile.ts, #506).
    pub fn start(
        self: &std::sync::Arc<Self>,
        app: AppHandle,
        layout: &crate::install::Layout,
        args: &[String],
        cache_dir: Option<&Path>,
        log_dir: Option<&Path>,
        unset: &[&str],
    ) -> Result<(), String> {
        let unwatched = args.iter().any(|arg| arg == "--codexr-bench" || arg == crate::smoke::SMOKE_FLAG);
        self.interactive.store(!unwatched, Ordering::SeqCst);
        *self.log_file.lock().unwrap() = log_dir.map(|dir| dir.join(LOG_FILE_NAME));
        let script = std::env::var_os("CODEXR_SIDECAR").map(std::path::PathBuf::from).unwrap_or_else(|| layout.out.join("sidecar").join("index.cjs"));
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
        match log_dir {
            // Taken out of its environment at once too (src/sidecar/index.ts).
            Some(dir) => command.env("CODEXR_LOG_DIR", dir),
            None => command.env_remove("CODEXR_LOG_DIR"),
        };
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Could not start the Node sidecar with `{node}`: {error}. Set CODEXR_NODE to a Node.js 24 binary."))?;
        eprintln!("[codexr-ide] Node sidecar started (pid {}, {node} {})", child.id(), script.display());
        let stdout = child.stdout.take().ok_or("no sidecar stdout")?;
        let stderr = child.stderr.take().ok_or("no sidecar stderr")?;
        let stdin = child.stdin.take().ok_or("no sidecar stdin")?;
        self.attach_stdin(stdin);
        self.alive.store(true, Ordering::SeqCst);

        // The sidecar's logs, and the result lines harnesses read from stdout.
        let (stderr_closed, stderr_done) = mpsc::channel::<()>();
        {
            let tail = self.stderr_tail.clone();
            std::thread::spawn(move || {
                for line in text_lines(stderr) {
                    if line.starts_with("CODEXR_") {
                        let mut out = std::io::stdout().lock();
                        let _ = writeln!(out, "{line}");
                        let _ = out.flush();
                    } else {
                        eprintln!("{line}");
                        if !line.starts_with(LOGGER_PREFIX) {
                            let mut tail = tail.lock().unwrap();
                            if tail.len() == STDERR_TAIL_LINES {
                                tail.pop_front();
                            }
                            tail.push_back(line);
                        }
                    }
                }
                let _ = stderr_closed.send(());
            });
        }

        // The protocol.
        {
            let this = self.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                for line in text_lines(stdout) {
                    this.heard.fetch_add(1, Ordering::SeqCst);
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
        // O30 (#533): a thread blocked on its exit, not a try_wait every 200 ms.
        {
            let this = self.clone();
            let watch = ChildExit::watch(child, move |status| {
                let status = match status {
                    Ok(status) => status,
                    Err(error) => {
                        eprintln!("[codexr-ide] Cannot watch the sidecar: {error}");
                        return;
                    }
                };
                this.died();
                app.state::<std::sync::Arc<host::Shell>>().release_csp();
                // #499: nothing waits for the sidecar's IPC any more either.
                let native = app.try_state::<std::sync::Arc<crate::native::Native>>();
                let started = native.as_ref().is_some_and(|native| native.ipc_is_open());
                if let Some(native) = native {
                    native.open_ipc();
                }
                if !this.is_exiting() {
                    eprintln!("[codexr-ide] The Node sidecar exited unexpectedly ({status}).");
                    // O22 (#524): before the dialog, which may stay up a long time: no dev server outlives the sidecar.
                    this.kill_agent_processes();
                    let status = status.to_string();
                    // #506: what it printed outside its logger (a crash before the log file opened) goes to the log too.
                    let _ = stderr_done.recv_timeout(Duration::from_millis(500));
                    let lines: Vec<String> = this.stderr_tail.lock().unwrap().drain(..).collect();
                    if let Some(file) = this.log_file.lock().unwrap().clone() {
                        if let Err(error) = append_stderr_tail(&file, &status, &lines) {
                            eprintln!("[codexr-ide] Could not write to {}: {error}", file.display());
                        }
                    }
                    if let Some(message) = this.fatal_notice(&SidecarExit::Unexpected(status), started) {
                        host::show_fatal(&app, &message);
                    }
                    app.exit(1);
                }
            });
            *self.child.lock().unwrap() = Some(watch);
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
        let watch = self.child.lock().unwrap().clone();
        if let Some(watch) = watch {
            watch.kill();
            // The watcher reaps it: a killed process ends at once, the bound only guards a hang.
            if !watch.wait_exited(SIDECAR_KILL_WAIT) {
                eprintln!("[codexr-ide] The Node sidecar did not end within {} s of being killed.", SIDECAR_KILL_WAIT.as_secs());
            }
        }
        self.alive.store(false, Ordering::SeqCst);
    }

    /// O31 (#534): the sidecar's stdin, written from now on by its own thread (`spawn_writer`).
    fn attach_stdin(&self, stdin: impl Write + Send + 'static) {
        *self.stdin.lock().unwrap() = Some(spawn_writer(stdin));
    }

    /// How many lines the sidecar has sent so far (O31, #534).
    pub fn heard(&self) -> u64 {
        self.heard.load(Ordering::SeqCst)
    }

    /// Queues one message for the writer thread and returns at once (O31, #534). Messages are
    /// written in the order of these calls: the queue is FIFO and is filled under one lock, so
    /// a request written before another is still written first (#497).
    fn write(&self, message: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(message).map_err(|error| error.to_string())?;
        line.push('\n');
        let stdin = self.stdin.lock().unwrap();
        let sender = stdin.as_ref().ok_or("The IDE's Node process is not running.")?;
        sender.send(line.into_bytes()).map_err(|_| "The IDE's Node process stopped reading its input.".to_string())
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

/// O31 (#534): the thread that writes the sidecar's input, one line at a time in the order queued.
/// It ends when the queue is dropped (the sidecar is stopped or gone), after writing what was
/// queued, or at the first failed write (the sidecar is gone: the supervision reports that);
/// the next `write` then fails instead of queuing into nothing.
fn spawn_writer(mut stdin: impl Write + Send + 'static) -> mpsc::Sender<Vec<u8>> {
    let (sender, receiver) = mpsc::channel::<Vec<u8>>();
    let spawned = std::thread::Builder::new().name("codexr-sidecar-stdin".into()).spawn(move || {
        for line in receiver {
            if let Err(error) = stdin.write_all(&line).and_then(|_| stdin.flush()) {
                eprintln!("[codexr-ide] Could not write to the sidecar: {error}");
                return;
            }
        }
    });
    if let Err(error) = spawned {
        // The receiver went with the closure: every write fails (and says so) rather than hanging.
        eprintln!("[codexr-ide] Could not start the sidecar's writer thread: {error}");
    }
    sender
}

/// The lines of a stream, whatever their encoding: one that is not UTF-8 (a program's message in a
/// Windows code page) must not end the reading, or the sidecar would block or fail on a full pipe.
fn text_lines(stream: impl Read) -> impl Iterator<Item = String> {
    BufReader::new(stream).split(b'\n').map_while(Result::ok).map(|line| String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line)).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_reading() {
        let lines: Vec<String> = text_lines(&b"one\r\nse\xf1al\n\nlast"[..]).collect();
        assert_eq!(lines, vec!["one", "se\u{fffd}al", "", "last"]);
    }

    /// A writer that keeps what it is given, or fails every write.
    #[derive(Clone)]
    struct Recorder {
        written: Arc<Mutex<Vec<u8>>>,
        fail: bool,
    }

    impl Write for Recorder {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if self.fail {
                return Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "gone"));
            }
            self.written.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn running_sidecar(stdin: impl Write + Send + 'static) -> Sidecar {
        let sidecar = Sidecar::new();
        sidecar.attach_stdin(stdin);
        sidecar.alive.store(true, Ordering::SeqCst);
        sidecar
    }

    fn wait_until(what: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !what() {
            assert!(Instant::now() < deadline, "timed out");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn notify_returns_at_once_when_the_sidecar_never_reads() {
        // A child that never reads its stdin: the pipe's buffer (64 KiB or less) fills at once.
        let (reader, writer) = std::io::pipe().unwrap();
        let sidecar = running_sidecar(writer);
        let payload = "x".repeat(16 * 1024);
        let started = Instant::now();
        for index in 0..256 {
            sidecar.notify("window.event", json!({ "index": index, "payload": payload }));
        }
        let pending = sidecar.send_request("ipc.invoke", json!({}));
        assert!(pending.is_ok(), "a request is queued too");
        let elapsed = started.elapsed();
        assert!(elapsed < Duration::from_secs(2), "4 MiB to a child that never reads took {elapsed:?}");
        // The child goes away: the writer thread fails its write and ends, without a panic.
        drop(reader);
        wait_until(|| sidecar.write(&json!({})).is_err());
    }

    #[test]
    fn messages_reach_the_sidecar_whole_and_in_the_order_written() {
        let written = Arc::new(Mutex::new(Vec::new()));
        let sidecar = Arc::new(running_sidecar(Recorder { written: written.clone(), fail: false }));
        let threads: Vec<_> = (0..4)
            .map(|thread| {
                let sidecar = sidecar.clone();
                std::thread::spawn(move || {
                    for index in 0..200 {
                        sidecar.notify("t", json!({ "thread": thread, "index": index }));
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert!(sidecar.send_request("ipc.invoke", json!({ "last": true })).is_ok());
        wait_until(|| String::from_utf8_lossy(&written.lock().unwrap()).lines().count() == 801);
        let text = String::from_utf8(written.lock().unwrap().clone()).unwrap();
        let messages: Vec<Value> = text.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        // Each caller's messages in its order, and the last one written last.
        for thread in 0..4 {
            let indexes: Vec<u64> = messages.iter().filter(|m| m["params"]["thread"] == thread).map(|m| m["params"]["index"].as_u64().unwrap()).collect();
            assert_eq!(indexes, (0..200).collect::<Vec<u64>>());
        }
        assert_eq!(messages[800]["params"]["last"], true);
        assert_eq!(messages[800]["id"], 1);
    }

    #[test]
    fn a_sidecar_that_is_gone_fails_writes_without_a_panic() {
        let sidecar = running_sidecar(Recorder { written: Arc::new(Mutex::new(Vec::new())), fail: true });
        sidecar.notify("first", json!({}));
        wait_until(|| sidecar.write(&json!({})).is_err());
        // (Requests queued before the failure wait for `died`, which the supervision calls.)
        let waiting = sidecar.pending.lock().unwrap().len();
        assert!(sidecar.send_request("ipc.invoke", json!({})).is_err());
        assert_eq!(sidecar.pending.lock().unwrap().len(), waiting, "a refused request leaves no waiter");
        sidecar.kill();
        assert_eq!(sidecar.write(&json!({})).unwrap_err(), "The IDE's Node process is not running.");
        sidecar.notify("after", json!({}));
    }

    #[test]
    fn a_failed_or_unexpected_exit_shows_the_log_path_and_a_clean_one_nothing() {
        let log = Path::new("/logs/sidecar.log");
        assert_eq!(fatal_message(&SidecarExit::Requested(0), true, true, Some(log)), None, "a quit");
        assert_eq!(fatal_message(&SidecarExit::Requested(0), false, true, Some(log)), None);

        let start_up = fatal_message(&SidecarExit::Requested(1), false, true, Some(log)).unwrap();
        assert!(start_up.starts_with("The Code-XR IDE could not start (exit code 1)."), "{start_up}");
        assert!(start_up.contains(&log.display().to_string()));
        let later = fatal_message(&SidecarExit::Requested(2), true, true, Some(log)).unwrap();
        assert!(later.contains("stopped because of an error (exit code 2)"), "{later}");

        let crash = fatal_message(&SidecarExit::Unexpected("exit status: 0".into()), true, true, Some(log)).unwrap();
        assert!(crash.contains("Node process stopped (exit status: 0)") && crash.contains("sidecar.log"), "{crash}");
        let early = fatal_message(&SidecarExit::Unexpected("signal: 9".into()), false, true, Some(log)).unwrap();
        assert!(early.contains("stopped while starting (signal: 9)"), "{early}");

        let no_folder = fatal_message(&SidecarExit::Requested(1), false, true, None).unwrap();
        assert!(no_folder.ends_with("Its log is in the terminal that started it."), "{no_folder}");
    }

    #[test]
    fn a_run_nobody_watches_shows_no_dialog() {
        let log = Some(Path::new("/logs/sidecar.log"));
        assert_eq!(fatal_message(&SidecarExit::Requested(1), true, false, log), None);
        assert_eq!(fatal_message(&SidecarExit::Unexpected("exit status: 1".into()), true, false, log), None);
    }

    #[test]
    fn the_last_unlogged_output_is_appended_to_the_log() {
        let dir = crate::workspace::tests::Scratch::new("sidecar-log");
        let file = dir.0.join("logs").join(LOG_FILE_NAME);
        append_stderr_tail(&file, "exit status: 1", &["Error: Cannot find module 'x'".into(), "    at load".into()]).unwrap();
        append_stderr_tail(&file, "exit status: 2", &[]).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[0].contains("exit status: 1"));
        assert_eq!(lines[1], "Error: Cannot find module 'x'");
        assert!(lines[3].contains("exit status: 2"));
    }

    #[test]
    fn the_sidecar_knows_its_log_file_only_once_started() {
        let sidecar = Sidecar::new();
        let notice = sidecar.fatal_notice(&SidecarExit::Requested(1), false).unwrap();
        assert!(notice.contains("terminal that started it"));
        *sidecar.log_file.lock().unwrap() = Some(PathBuf::from("/logs").join(LOG_FILE_NAME));
        assert!(sidecar.fatal_notice(&SidecarExit::Requested(1), false).unwrap().contains(LOG_FILE_NAME));
    }
}
