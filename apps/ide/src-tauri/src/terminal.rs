//! The ptys behind the terminal panel (#137, served in Rust since #485): on
//! `portable-pty` (ConPTY on Windows, a Unix pty elsewhere). The renderer addresses a terminal by the
//! number `create` returned, and only the window that created it can write
//! to it, resize it, kill it or hear from it. The sidecar starts terminals
//! here too (tasks, an agent's login program, an agent's commands), so there
//! is one set of ids; a terminal with no owner window is the sidecar's alone.
//!
//! Each terminal has a reader thread (output, decoded as UTF-8 across reads),
//! a writer thread (input never blocks the IPC call), a waiter thread (the
//! exit code) and a flusher that gathers output for 5 ms (or 64 KiB) so a
//! burst is a handful of events.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::Value;

pub const MAX_TERMINALS_PER_WINDOW: usize = 20;
/// In UTF-16 units, as the page's `data.length` counts (src/bridge/orderedInput.ts holds the same limit).
pub const MAX_INPUT_LENGTH: usize = 1_000_000;
const MAX_DIMENSION: u64 = 1000;
const FLUSH_BYTES: usize = 64 * 1024;
const FLUSH_DELAY: Duration = Duration::from_millis(5);
/// After the shell exits, how long its last output may take to drain (ConPTY keeps the pipe open).
const DRAIN_AFTER_EXIT: Duration = Duration::from_millis(100);
/// Output a window has been sent and has not drawn yet (UTF-16 units, as the page counts): above the
/// first the terminal is read no further, so its program waits as on any terminal; below the second
/// it goes on. Without it a program that never stops talking (`yes`) runs far ahead of the page, and
/// Ctrl+C is seen only once the page has drawn all of it.
const PAUSE_ABOVE: usize = 1_000_000;
const RESUME_BELOW: usize = 250_000;

/// What a terminal reports: output and its exit, to its owner window and, when asked, to the sidecar.
pub enum Event<'a> {
    Data { id: u64, data: &'a str },
    Exit { id: u64, exit_code: i64 },
}

pub type Sink = Arc<dyn Fn(Option<&str>, bool, Event) + Send + Sync>;

/// What to start.
pub struct Spawn {
    pub file: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// The whole environment of the child.
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
    /// The window (webview label) that owns it; None for the sidecar's own (an agent's command).
    pub owner: Option<String>,
    /// Whether the sidecar hears its output and exit (tasks' problem matchers, agents).
    pub notify: bool,
}

/// How much of a terminal's output its window still has to draw; the reader waits here.
#[derive(Default)]
struct Flow {
    state: Mutex<FlowState>,
    changed: Condvar,
}

#[derive(Default)]
struct FlowState {
    undrawn: usize,
    paused: bool,
    /// Nobody draws it any more (killed, ended): never wait again.
    open: bool,
}

impl Flow {
    /// Output goes to the window; waits while it has too much to draw.
    fn sent(&self, units: usize) {
        let mut state = self.state.lock().unwrap();
        state.undrawn += units;
        state.paused |= state.undrawn > PAUSE_ABOVE;
        let _state = self.changed.wait_while(state, |state| state.paused && !state.open).unwrap();
    }

    fn drawn(&self, units: usize) {
        let mut state = self.state.lock().unwrap();
        state.undrawn = state.undrawn.saturating_sub(units);
        if state.undrawn < RESUME_BELOW {
            state.paused = false;
            self.changed.notify_all();
        }
    }

    fn open(&self) {
        self.state.lock().unwrap().open = true;
        self.changed.notify_all();
    }
}

struct Running {
    owner: Option<String>,
    input: mpsc::Sender<Vec<u8>>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    flow: Arc<Flow>,
}

impl Drop for Running {
    /// Killed, or ended: its reader must not wait for a window that draws no more of it.
    fn drop(&mut self) {
        self.flow.open();
    }
}

#[derive(Default)]
struct Live {
    count: Mutex<usize>,
    changed: Condvar,
}

pub struct Terminals {
    next_id: AtomicU64,
    running: Mutex<HashMap<u64, Running>>,
    /// #507: per window, the terminals being started (counted against the limit until they run).
    /// Locked only while `running` is, so the count and the reservation are one step.
    starting: Mutex<HashMap<String, usize>>,
    live: Arc<Live>,
    sink: Sink,
}

/// A terminal size from the renderer: an integer from 1 to 1000.
pub fn dimension(value: &Value) -> Option<u16> {
    value.as_u64().filter(|&n| (1..=MAX_DIMENSION).contains(&n)).map(|n| n as u16).or_else(|| {
        // JSON may carry 80.0 for 80: Number.isInteger accepts it.
        value.as_f64().filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= MAX_DIMENSION as f64).map(|n| n as u16)
    })
}

/// Variables the IDE's own processes carry that a shell must not inherit.
fn is_stripped(key: &str) -> bool {
    key.eq_ignore_ascii_case("NODE_OPTIONS")
}

/// The environment a shell starts with: `env` minus the IDE's own switches (and `unset`, the
/// variables the core set for its webview only), plus terminal capabilities.
pub fn terminal_environment(env: impl Iterator<Item = (String, String)>, unset: &[&str]) -> Vec<(String, String)> {
    let mut result: Vec<(String, String)> = env.filter(|(key, _)| !is_stripped(key) && !unset.contains(&key.as_str())).collect();
    for (key, value) in [("TERM", "xterm-256color"), ("COLORTERM", "truecolor"), ("TERM_PROGRAM", "codexr")] {
        result.retain(|(k, _)| k != key);
        result.push((key.into(), value.into()));
    }
    result
}

/// ConPTY's opening question: where is the cursor (DSR 6)?
const CURSOR_QUERY: &[u8] = b"\x1b[6n";
/// The answer: at the top left, where a new terminal's cursor is (CPR).
const CURSOR_AT_START: &[u8] = b"\x1b[1;1R";

/// What a Windows terminal's first output is, as far as the cursor question goes.
#[derive(Debug, PartialEq, Eq)]
pub enum Opening<'a> {
    /// Only control sequences so far: read more.
    Undecided,
    /// It asked: answer it, and pass on what came before and after the question.
    Asked { before: &'a [u8], after: &'a [u8] },
    /// It did not: pass everything on.
    NotAsked,
}

/// At most this much opening output is held back while looking for the question.
const MAX_OPENING: usize = 256;

/// portable-pty opens every ConPTY with PSEUDOCONSOLE_INHERIT_CURSOR, so the pseudo
/// console first asks where the cursor is (`ESC [ 6 n`) and lets none of the program's
/// output through until it is answered. The renderer's xterm.js answers it, but a
/// terminal nobody shows is never answered: a program started for the sidecar (an
/// agent's login, a task) hung before its first line (#489, the smoke run's
/// program-input check on windows-latest, whose output was the question alone).
/// node-pty does not ask for that flag. The core answers the opening
/// question itself, top left (where a new pseudo console without the flag starts), and
/// keeps it from the renderer, so it is answered exactly once whoever shows the terminal.
/// Newer pseudo consoles send mode requests first (win32-input-mode, focus events):
/// control sequences before the question are passed on, and anything else first means
/// it did not ask.
pub fn opening(head: &[u8]) -> Opening<'_> {
    let mut at = 0;
    while at < head.len() {
        let rest = &head[at..];
        if rest.len() < 2 {
            return if rest[0] == 0x1b { Opening::Undecided } else { Opening::NotAsked };
        }
        if rest[0] != 0x1b || rest[1] != b'[' {
            return Opening::NotAsked;
        }
        // A CSI sequence: parameter and intermediate bytes, then one final byte (0x40..=0x7e).
        let Some(end) = rest[2..].iter().position(|byte| (0x40..=0x7e).contains(byte)) else {
            return if rest[2..].iter().all(|byte| (0x20..=0x3f).contains(byte)) && head.len() < MAX_OPENING { Opening::Undecided } else { Opening::NotAsked };
        };
        let length = 2 + end + 1;
        if &rest[..length] == CURSOR_QUERY {
            return Opening::Asked { before: &head[..at], after: &rest[length..] };
        }
        at += length;
    }
    if head.len() < MAX_OPENING {
        Opening::Undecided
    } else {
        Opening::NotAsked
    }
}

/// UTF-8 decoding across reads: keeps an incomplete trailing sequence for the next chunk.
pub struct Utf8Stream {
    carry: Vec<u8>,
}

impl Utf8Stream {
    pub fn new() -> Self {
        Self { carry: Vec::new() }
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.carry.extend_from_slice(bytes);
        let mut out = String::new();
        let mut rest: &[u8] = &self.carry;
        loop {
            match std::str::from_utf8(rest) {
                Ok(text) => {
                    out.push_str(text);
                    rest = &[];
                    break;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    out.push_str(std::str::from_utf8(&rest[..valid]).unwrap_or_default());
                    match error.error_len() {
                        Some(len) => {
                            out.push('\u{FFFD}');
                            rest = &rest[valid + len..];
                        }
                        None => {
                            rest = &rest[valid..];
                            break;
                        }
                    }
                }
            }
        }
        self.carry = rest.to_vec();
        out
    }

    /// What is left at the end of the stream.
    pub fn finish(&mut self) -> String {
        let rest = std::mem::take(&mut self.carry);
        String::from_utf8_lossy(&rest).into_owned()
    }
}

/// A place under the per-window limit, taken by `Terminals::reserve`.
struct Reservation<'a> {
    terminals: &'a Terminals,
    owner: Option<String>,
}

impl Reservation<'_> {
    /// The terminal runs: it counts as running from now on, in the same step as the place is given back.
    fn run(mut self, id: u64, terminal: Running) {
        let mut running = self.terminals.running.lock().unwrap();
        running.insert(id, terminal);
        if let Some(owner) = self.owner.take() {
            self.terminals.release(&mut self.terminals.starting.lock().unwrap(), &owner);
        }
    }
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        if let Some(owner) = self.owner.take() {
            let _running = self.terminals.running.lock().unwrap();
            self.terminals.release(&mut self.terminals.starting.lock().unwrap(), &owner);
        }
    }
}

/// `result`, or its error once the child is killed and reaped.
fn or_kill<T, E: std::fmt::Display>(result: Result<T, E>, child: &mut dyn portable_pty::Child) -> Result<T, String> {
    result.map_err(|error| {
        let _ = child.kill();
        let _ = child.wait();
        format!("Could not open a terminal: {error}")
    })
}

enum Message {
    Data(String),
    Eof,
    Exit(i64),
}

impl Terminals {
    pub fn new(sink: Sink) -> Self {
        Self { next_id: AtomicU64::new(1), running: Mutex::new(HashMap::new()), starting: Mutex::new(HashMap::new()), live: Arc::new(Live::default()), sink }
    }

    /// #507: checks the per-window limit and takes a place under it in one step, so two
    /// terminals started at once cannot both pass a check made before either runs. The
    /// place is given back when the reservation is dropped (the start failed) or turned
    /// into a running terminal.
    fn reserve(&self, owner: Option<&str>) -> Result<Reservation<'_>, String> {
        let Some(owner) = owner else { return Ok(Reservation { terminals: self, owner: None }) };
        let running = self.running.lock().unwrap();
        let mut starting = self.starting.lock().unwrap();
        let live = running.values().filter(|running| running.owner.as_deref() == Some(owner)).count();
        let pending = starting.get(owner).copied().unwrap_or(0);
        if live + pending >= MAX_TERMINALS_PER_WINDOW {
            return Err(format!("At most {MAX_TERMINALS_PER_WINDOW} terminals per window."));
        }
        *starting.entry(owner.to_string()).or_default() += 1;
        Ok(Reservation { terminals: self, owner: Some(owner.to_string()) })
    }

    fn release(&self, starting: &mut HashMap<String, usize>, owner: &str) {
        if let Some(count) = starting.get_mut(owner) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                starting.remove(owner);
            }
        }
    }

    #[cfg(all(test, unix))]
    pub fn count_of(&self, owner: &str) -> usize {
        self.running.lock().unwrap().values().filter(|running| running.owner.as_deref() == Some(owner)).count()
    }

    /// Starts a terminal; returns its id and process id. The caller checked the profile, size and folder.
    pub fn start(self: &Arc<Self>, spawn: Spawn) -> Result<(u64, Option<u32>), String> {
        let reservation = self.reserve(spawn.owner.as_deref())?;
        let pair = native_pty_system()
            .openpty(PtySize { rows: spawn.rows, cols: spawn.cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|error| format!("Could not open a terminal: {error}"))?;
        let mut command = CommandBuilder::new(&spawn.file);
        command.args(&spawn.args);
        command.cwd(&spawn.cwd);
        command.env_clear();
        for (key, value) in &spawn.env {
            command.env(key, value);
        }
        let mut child = pair.slave.spawn_command(command).map_err(|error| format!("Could not start {}: {error}", spawn.file))?;
        // Only the child holds the slave end now: its exit closes the pty.
        drop(pair.slave);
        let pid = child.process_id();
        let killer = child.clone_killer();
        // #507: a terminal that cannot be read or written is no terminal: its shell must not outlive the error.
        let mut reader = or_kill(pair.master.try_clone_reader(), child.as_mut())?;
        let mut writer = or_kill(pair.master.take_writer(), child.as_mut())?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (input, inputs) = mpsc::channel::<Vec<u8>>();
        let (messages, received) = mpsc::channel::<Message>();

        std::thread::spawn(move || {
            for bytes in inputs {
                if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                    break;
                }
            }
        });
        let output = messages.clone();
        let answers = input.clone();
        let flow = Arc::new(Flow::default());
        // The sidecar's own terminals are read as they come: it keeps no backlog.
        let drawn_by_window = spawn.owner.is_some().then(|| flow.clone());
        std::thread::spawn(move || {
            let mut decoder = Utf8Stream::new();
            let mut buffer = vec![0u8; 64 * 1024];
            // Windows: the first bytes, held until they tell whether ConPTY asked where the cursor is (`opening`).
            let mut head: Option<Vec<u8>> = cfg!(windows).then(Vec::new);
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut chunk = &buffer[..n];
                        let held;
                        if let Some(bytes) = head.as_mut() {
                            bytes.extend_from_slice(chunk);
                            let bytes = head.take().unwrap_or_default();
                            held = match opening(&bytes) {
                                Opening::Undecided => {
                                    head = Some(bytes);
                                    continue;
                                }
                                Opening::Asked { before, after } => {
                                    let _ = answers.send(CURSOR_AT_START.to_vec());
                                    [before, after].concat()
                                }
                                Opening::NotAsked => bytes,
                            };
                            chunk = &held;
                        }
                        let text = decoder.push(chunk);
                        let units = text.encode_utf16().count();
                        if !text.is_empty() && output.send(Message::Data(text)).is_err() {
                            return;
                        }
                        if let Some(flow) = &drawn_by_window {
                            flow.sent(units);
                        }
                    }
                }
            }
            if let Some(bytes) = head.take() {
                let text = decoder.push(&bytes);
                if !text.is_empty() {
                    let _ = output.send(Message::Data(text));
                }
            }
            let rest = decoder.finish();
            if !rest.is_empty() {
                let _ = output.send(Message::Data(rest));
            }
            let _ = output.send(Message::Eof);
        });
        std::thread::spawn(move || {
            let code = child.wait().map(|status| i64::from(status.exit_code())).unwrap_or(1);
            let _ = messages.send(Message::Exit(code));
        });
        *self.live.count.lock().unwrap() += 1;
        reservation.run(id, Running { owner: spawn.owner.clone(), input, master: pair.master, killer, flow: flow.clone() });
        let this = self.clone();
        let (owner, notify) = (spawn.owner, spawn.notify);
        std::thread::spawn(move || this.pump(id, owner, notify, received, &flow));
        Ok((id, pid))
    }

    /// Gathers output and reports it, then the exit once the output has drained.
    fn pump(&self, id: u64, owner: Option<String>, notify: bool, received: mpsc::Receiver<Message>, flow: &Flow) {
        let mut pending = String::new();
        let mut flush_at = Instant::now();
        let mut eof = false;
        let mut exit: Option<(i64, Instant)> = None;
        let flush = |pending: &mut String| {
            if !pending.is_empty() {
                (self.sink)(owner.as_deref(), notify, Event::Data { id, data: pending });
                pending.clear();
            }
        };
        loop {
            let deadline = if !pending.is_empty() {
                Some(flush_at)
            } else if let (Some((_, at)), false) = (exit, eof) {
                Some(at + DRAIN_AFTER_EXIT)
            } else {
                None
            };
            let message = match deadline {
                Some(deadline) => received.recv_timeout(deadline.saturating_duration_since(Instant::now())),
                None => received.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match message {
                Ok(Message::Data(text)) => {
                    if pending.is_empty() {
                        flush_at = Instant::now() + FLUSH_DELAY;
                    }
                    pending.push_str(&text);
                    if pending.len() >= FLUSH_BYTES {
                        flush(&mut pending);
                    }
                }
                Ok(Message::Eof) => eof = true,
                Ok(Message::Exit(code)) => {
                    // What it wrote last is still to be read, whatever the window has left to draw.
                    flow.open();
                    exit = Some((code, Instant::now()));
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !pending.is_empty() && Instant::now() >= flush_at {
                        flush(&mut pending);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => eof = true,
            }
            if let Some((code, at)) = exit {
                if eof || Instant::now() >= at + DRAIN_AFTER_EXIT {
                    flush(&mut pending);
                    // Dropping it closes the pty (on Windows, the pseudo console), which ends the reader.
                    let running = self.running.lock().unwrap().remove(&id);
                    drop(running);
                    (self.sink)(owner.as_deref(), notify, Event::Exit { id, exit_code: code });
                    let mut count = self.live.count.lock().unwrap();
                    *count = count.saturating_sub(1);
                    self.live.changed.notify_all();
                    return;
                }
            }
        }
    }

    fn with_owned<T>(&self, owner: Option<&str>, id: &Value, run: impl FnOnce(&mut Running) -> T) -> Result<T, String> {
        let mut running = self.running.lock().unwrap();
        let terminal = id.as_u64().and_then(|id| running.get_mut(&id)).filter(|terminal| terminal.owner.as_deref() == owner).ok_or("Unknown terminal.")?;
        Ok(run(terminal))
    }

    pub fn input(&self, owner: Option<&str>, id: &Value, data: &Value) -> Result<(), String> {
        let data = data
            .as_str()
            .filter(|data| data.len() <= MAX_INPUT_LENGTH * 3 && data.encode_utf16().count() <= MAX_INPUT_LENGTH)
            .ok_or("Invalid terminal input.")?;
        self.with_owned(owner, id, |terminal| {
            let _ = terminal.input.send(data.as_bytes().to_vec());
        })
    }

    /// The owner window has drawn `units` more of a terminal's output.
    pub fn drawn(&self, owner: Option<&str>, id: &Value, units: &Value) -> Result<(), String> {
        let units = units.as_u64().ok_or("Invalid amount of terminal output.")?;
        self.with_owned(owner, id, |terminal| terminal.flow.drawn(usize::try_from(units).unwrap_or(usize::MAX)))
    }

    pub fn resize(&self, owner: Option<&str>, id: &Value, cols: &Value, rows: &Value) -> Result<(), String> {
        let (Some(cols), Some(rows)) = (dimension(cols), dimension(rows)) else {
            return Err("Invalid terminal size.".into());
        };
        self.with_owned(owner, id, |terminal| {
            let _ = terminal.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
        })
    }

    /// Kills a terminal of `owner`; anything else is ignored.
    pub fn kill(&self, owner: Option<&str>, id: &Value) {
        let Some(id) = id.as_u64() else { return };
        let mut running = self.running.lock().unwrap();
        if running.get(&id).is_some_and(|terminal| terminal.owner.as_deref() == owner) {
            if let Some(mut terminal) = running.remove(&id) {
                let _ = terminal.killer.kill();
            }
        }
    }

    /// Kills every terminal of one window (closed, reloaded).
    pub fn kill_owned_by(&self, owner: &str) {
        let mut running = self.running.lock().unwrap();
        let ids: Vec<u64> = running.iter().filter(|(_, terminal)| terminal.owner.as_deref() == Some(owner)).map(|(id, _)| *id).collect();
        for id in ids {
            if let Some(mut terminal) = running.remove(&id) {
                let _ = terminal.killer.kill();
            }
        }
    }

    /// Kills every terminal (the app is quitting) and waits until each reported its exit, or `timeout`:
    /// on Windows, exiting while ConPTY is still tearing a shell down ends it with a failure code.
    pub fn kill_all(&self, timeout: Duration) {
        for (_, mut terminal) in self.running.lock().unwrap().drain() {
            let _ = terminal.killer.kill();
        }
        let count = self.live.count.lock().unwrap();
        let _ = self.live.changed.wait_timeout_while(count, timeout, |count| *count > 0);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn answers_only_the_opening_cursor_question() {
        use super::{opening, Opening};
        assert_eq!(opening(b""), Opening::Undecided);
        assert_eq!(opening(b"\x1b"), Opening::Undecided);
        assert_eq!(opening(b"\x1b["), Opening::Undecided);
        assert_eq!(opening(b"\x1b[6n"), Opening::Asked { before: b"", after: b"" });
        assert_eq!(opening(b"\x1b[6nready>"), Opening::Asked { before: b"", after: b"ready>" });
        // Newer pseudo consoles request modes first; those requests are passed on.
        assert_eq!(opening(b"\x1b[?1004h\x1b[?9001h"), Opening::Undecided);
        assert_eq!(opening(b"\x1b[?1004h\x1b[?9001h\x1b[6n\x1b[H"), Opening::Asked { before: b"\x1b[?1004h\x1b[?9001h", after: b"\x1b[H" });
        // Output first: the question, if any, is the program's own.
        assert_eq!(opening(b"ready>"), Opening::NotAsked);
        assert_eq!(opening(b"r"), Opening::NotAsked);
        assert_eq!(opening(b"\x1b]0;title\x07\x1b[6n"), Opening::NotAsked);
        assert_eq!(opening(b"\x1b[?25lready>\x1b[6n"), Opening::NotAsked);
        assert_eq!(opening(&[b"\x1b[m".repeat(100).as_slice()].concat()), Opening::NotAsked);
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn checks_sizes_like_the_renderer_contract() {
        assert_eq!(dimension(&json!(80)), Some(80));
        assert_eq!(dimension(&json!(80.0)), Some(80));
        for bad in [json!(0), json!(1001), json!(1.5), json!("80"), json!(null), json!(-3)] {
            assert_eq!(dimension(&bad), None, "{bad}");
        }
    }

    #[test]
    fn drops_the_ide_switches_and_announces_the_terminal() {
        let env = vec![
            ("PATH".to_string(), "/bin".to_string()),
            ("NODE_OPTIONS".into(), "--x".into()),
            ("node_options".into(), "--y".into()),
            ("TERM".into(), "dumb".into()),
            ("WEBKIT_DISABLE_DMABUF_RENDERER".into(), "1".into()),
        ];
        let result = terminal_environment(env.into_iter(), &["WEBKIT_DISABLE_DMABUF_RENDERER"]);
        let get = |key: &str| result.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());
        assert_eq!(get("PATH"), Some("/bin"));
        assert_eq!(get("NODE_OPTIONS"), None);
        assert_eq!(get("node_options"), None);
        assert_eq!(get("WEBKIT_DISABLE_DMABUF_RENDERER"), None);
        assert_eq!(get("TERM"), Some("xterm-256color"));
        assert_eq!(get("TERM_PROGRAM"), Some("codexr"));
    }

    #[test]
    fn decodes_utf8_split_across_reads() {
        let mut stream = Utf8Stream::new();
        let bytes = "aé€😀".as_bytes();
        let mut out = String::new();
        for byte in bytes {
            out.push_str(&stream.push(&[*byte]));
        }
        assert_eq!(out, "aé€😀");
        assert_eq!(stream.push(&[0xff, b'x']), "\u{FFFD}x");
        stream.push(&[0xe2]);
        assert_eq!(stream.finish(), "\u{FFFD}");
    }

    #[test]
    fn the_per_window_limit_is_checked_and_taken_in_one_step() {
        let terminals = Arc::new(Terminals::new(Arc::new(|_, _, _| {})));
        // Starts at once from many threads: exactly the limit gets a place.
        let tried = Arc::new(std::sync::Barrier::new(MAX_TERMINALS_PER_WINDOW * 2));
        let threads: Vec<_> = (0..MAX_TERMINALS_PER_WINDOW * 2)
            .map(|_| {
                let (terminals, tried) = (terminals.clone(), tried.clone());
                std::thread::spawn(move || {
                    let reserved = terminals.reserve(Some("w"));
                    let ok = reserved.is_ok();
                    // Keep the place until every thread has tried.
                    tried.wait();
                    drop(reserved);
                    ok
                })
            })
            .collect();
        let granted = threads.into_iter().map(|thread| thread.join().unwrap()).filter(|ok| *ok).count();
        assert_eq!(granted, MAX_TERMINALS_PER_WINDOW);
        // Every failed or abandoned start gave its place back; another window and the sidecar have their own.
        assert!(terminals.starting.lock().unwrap().is_empty());
        let all: Vec<_> = (0..MAX_TERMINALS_PER_WINDOW).map(|_| terminals.reserve(Some("w")).unwrap()).collect();
        assert!(terminals.reserve(Some("w")).is_err());
        assert!(terminals.reserve(Some("other")).is_ok());
        assert!(terminals.reserve(None).is_ok());
        drop(all);
        assert!(terminals.reserve(Some("w")).is_ok());
    }

    #[test]
    fn a_terminal_that_cannot_be_opened_kills_its_shell() {
        let mut child = if cfg!(windows) {
            std::process::Command::new("ping").args(["-n", "30", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap()
        } else {
            std::process::Command::new("sleep").arg("30").spawn().unwrap()
        };
        let result: Result<(), String> = or_kill(Err::<(), _>("no reader"), &mut child);
        assert_eq!(result.unwrap_err(), "Could not open a terminal: no reader");
        assert!(child.try_wait().unwrap().is_some(), "killed and reaped");
        assert_eq!(or_kill(Ok::<_, String>(7), &mut child).unwrap(), 7);
    }

    #[cfg(unix)]
    type Seen = Arc<Mutex<Vec<(Option<String>, bool, String)>>>;

    #[cfg(unix)]
    fn recorder() -> (Sink, Seen) {
        let seen: Seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        let sink: Sink = Arc::new(move |owner, notify, event| {
            let line = match event {
                Event::Data { id, data } => format!("data {id} {data}"),
                Event::Exit { id, exit_code } => format!("exit {id} {exit_code}"),
            };
            log.lock().unwrap().push((owner.map(str::to_string), notify, line));
        });
        (sink, seen)
    }

    #[cfg(unix)]
    fn wait_for(seen: &Seen, what: &str) -> bool {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(10) {
            if seen.lock().unwrap().iter().any(|(_, _, line)| line.contains(what)) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[cfg(unix)]
    fn sh(script: &str, owner: Option<&str>) -> Spawn {
        Spawn {
            file: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: terminal_environment(std::env::vars(), &[]),
            cols: 80,
            rows: 24,
            owner: owner.map(str::to_string),
            notify: owner.is_none(),
        }
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_program_and_reports_its_output_then_its_exit_code() {
        let (sink, seen) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        let (id, pid) = terminals.start(sh("printf 'hello %s' \"$TERM_PROGRAM\"; exit 3", Some("main"))).unwrap();
        assert!(pid.is_some());
        assert!(wait_for(&seen, &format!("exit {id} 3")), "{:?}", seen.lock().unwrap());
        let lines = seen.lock().unwrap().clone();
        let output: String =
            lines.iter().filter(|(_, _, line)| line.starts_with("data")).map(|(_, _, line)| line.splitn(3, ' ').nth(2).unwrap().to_string()).collect();
        assert!(output.contains("hello codexr"), "{output:?}");
        // The exit comes after every output event, and only to its owner.
        assert!(lines.last().unwrap().2.starts_with("exit"));
        assert!(lines.iter().all(|(owner, notify, _)| owner.as_deref() == Some("main") && !notify));
        assert_eq!(terminals.count_of("main"), 0);
    }

    #[cfg(unix)]
    #[test]
    fn forwards_input_and_resizes_for_its_owner_only() {
        let (sink, seen) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        let (id, _) = terminals.start(sh("read line; stty size; echo \"got $line\"", Some("main"))).unwrap();
        assert_eq!(terminals.input(Some("other"), &json!(id), &json!("x\n")).unwrap_err(), "Unknown terminal.");
        assert_eq!(terminals.resize(Some("main"), &json!(id), &json!(0), &json!(10)).unwrap_err(), "Invalid terminal size.");
        terminals.resize(Some("main"), &json!(id), &json!(100), &json!(30)).unwrap();
        terminals.input(Some("main"), &json!(id), &json!("ping\n")).unwrap();
        assert!(wait_for(&seen, "got ping"), "{:?}", seen.lock().unwrap());
        assert!(wait_for(&seen, "30 100"), "{:?}", seen.lock().unwrap());
        assert!(terminals.input(Some("main"), &json!(id), &json!(3)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn kills_a_window_s_terminals_and_every_terminal_on_quit() {
        let (sink, seen) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        let (a, _) = terminals.start(sh("sleep 30", Some("main"))).unwrap();
        let (b, _) = terminals.start(sh("sleep 30", Some("second"))).unwrap();
        let (c, _) = terminals.start(sh("sleep 30", None)).unwrap();
        terminals.kill(Some("second"), &json!(a));
        assert_eq!(terminals.count_of("main"), 1);
        terminals.kill_owned_by("main");
        assert!(wait_for(&seen, &format!("exit {a}")));
        let start = Instant::now();
        terminals.kill_all(Duration::from_secs(5));
        assert!(start.elapsed() < Duration::from_secs(5));
        assert!(wait_for(&seen, &format!("exit {b}")) && wait_for(&seen, &format!("exit {c}")));
        // The sidecar's own terminal reported to the sidecar only.
        assert!(seen.lock().unwrap().iter().any(|(owner, notify, line)| owner.is_none() && *notify && line.starts_with(&format!("exit {c}"))));
    }

    #[cfg(unix)]
    #[test]
    fn caps_the_terminals_per_window() {
        let (sink, _) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        for _ in 0..MAX_TERMINALS_PER_WINDOW {
            terminals.start(sh("sleep 30", Some("main"))).unwrap();
        }
        assert!(terminals.start(sh("sleep 30", Some("main"))).unwrap_err().contains("At most 20"));
        assert!(terminals.start(sh("true", Some("other"))).is_ok());
        terminals.kill_all(Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_waits_for_the_window_to_draw_its_output() {
        let drawn = |seen: &Seen| seen.lock().unwrap().iter().filter(|(_, _, line)| line.starts_with("data")).map(|(_, _, line)| line.len()).sum::<usize>();
        // Until its output stops growing, or `limit`.
        let settle = |seen: &Seen| {
            let mut last = 0;
            for _ in 0..100 {
                std::thread::sleep(Duration::from_millis(100));
                let now = drawn(seen);
                if now == last && now > 0 {
                    break;
                }
                last = now;
            }
            last
        };
        let (sink, seen) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        let (id, _) = terminals.start(sh("yes 0123456789", Some("main"))).unwrap();
        let first = settle(&seen);
        assert!((PAUSE_ABOVE..PAUSE_ABOVE * 2).contains(&first), "{first}");
        // Drawn: it goes on, and stops again. Another window's word does not count.
        assert!(terminals.drawn(Some("other"), &json!(id), &json!(first)).is_err());
        assert!(terminals.drawn(Some("main"), &json!(id), &json!(-1)).is_err());
        terminals.drawn(Some("main"), &json!(id), &json!(first)).unwrap();
        let second = settle(&seen);
        assert!(second > first + PAUSE_ABOVE / 2 && second < first + PAUSE_ABOVE * 2, "{first} {second}");
        // Paused or not, it can be killed.
        terminals.kill(Some("main"), &json!(id));
        assert!(wait_for(&seen, &format!("exit {id}")));
        // The sidecar's own terminal is read to its end, and so is a window's that ends while paused.
        let (own, _) = terminals.start(sh("head -c 3000000 /dev/zero | tr '\\0' x; echo; echo the end", None)).unwrap();
        assert!(wait_for(&seen, &format!("exit {own} 0")));
        assert!(seen.lock().unwrap().iter().any(|(_, _, line)| line.contains("the end")));
    }

    #[cfg(unix)]
    #[test]
    fn forgets_a_terminal_that_ended() {
        let (sink, seen) = recorder();
        let terminals = Arc::new(Terminals::new(sink));
        let (id, _) = terminals.start(sh("exit 0", Some("main"))).unwrap();
        assert!(wait_for(&seen, &format!("exit {id} 0")), "{:?}", seen.lock().unwrap());
        assert_eq!(terminals.input(Some("main"), &json!(id), &json!("x")).unwrap_err(), "Unknown terminal.");
        assert_eq!(terminals.resize(Some("main"), &json!(id), &json!(80), &json!(24)).unwrap_err(), "Unknown terminal.");
        terminals.kill(Some("main"), &json!(id));
    }
}
