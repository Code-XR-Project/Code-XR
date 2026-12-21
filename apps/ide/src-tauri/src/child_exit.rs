//! O30 (#533): a child process watched by one thread blocked on its exit,
//! instead of a loop asking every 200 ms whether it is still there (on macOS
//! that loop woke the core five times a second for the app's whole life).
//!
//! The watching thread owns the `Child`; anyone else may still kill it,
//! through its pid, without ever signalling a process that reused that pid:
//!
//! - Unix: the thread waits with `waitid(WNOWAIT)`, which reports the exit
//!   but leaves the child a zombie, so its pid stays reserved. The pid is
//!   forgotten under the lock before the zombie is reaped, and `kill` signals
//!   only under that same lock.
//! - Windows: `Child` holds the process handle until it is dropped, which
//!   keeps the pid reserved; the thread forgets the pid before dropping it.

use std::process::{Child, ExitStatus};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

struct State {
    /// Some while the process may be signalled (it has not been reaped).
    pid: Option<u32>,
    exited: bool,
}

/// A handle on a watched child: kill it, or wait until the watcher saw it end.
#[derive(Clone)]
pub struct ChildExit {
    state: Arc<(Mutex<State>, Condvar)>,
}

impl ChildExit {
    /// Watches `child` on a thread of its own; `on_exit` runs on that thread once the
    /// process has ended (with its status, or the error that stopped the wait).
    pub fn watch(mut child: Child, on_exit: impl FnOnce(std::io::Result<ExitStatus>) + Send + 'static) -> Self {
        let state = Arc::new((Mutex::new(State { pid: Some(child.id()), exited: false }), Condvar::new()));
        let watched = state.clone();
        std::thread::Builder::new()
            .name("codexr-child-exit".into())
            .spawn(move || {
                let status = wait_then_forget(&mut child, &watched.0);
                drop(child);
                {
                    let mut state = watched.0.lock().unwrap();
                    state.pid = None;
                    state.exited = true;
                }
                watched.1.notify_all();
                on_exit(status);
            })
            .expect("a thread to watch the child");
        Self { state }
    }

    /// The pid, while the process has not been reaped.
    #[cfg(all(test, unix))]
    pub fn pid(&self) -> Option<u32> {
        self.state.0.lock().unwrap().pid
    }

    /// Kills the process if it is still there (SIGKILL / TerminateProcess). Never signals a reused pid.
    pub fn kill(&self) {
        let state = self.state.0.lock().unwrap();
        if let Some(pid) = state.pid {
            kill_pid(pid);
        }
    }

    /// Waits until the watcher saw the process end (true), or `timeout` passed (false).
    pub fn wait_exited(&self, timeout: Duration) -> bool {
        let (lock, ended) = &*self.state;
        let state = lock.lock().unwrap();
        let (state, _) = ended.wait_timeout_while(state, timeout, |state| !state.exited).unwrap();
        state.exited
    }
}

/// Blocks until `child` ends, forgets its pid under `lock`, then reaps it.
#[cfg(unix)]
fn wait_then_forget(child: &mut Child, lock: &Mutex<State>) -> std::io::Result<ExitStatus> {
    let pid = child.id() as libc::id_t;
    loop {
        // SAFETY: a zeroed siginfo_t is a valid out-parameter; waitid only writes to it.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: plain system call on our own child; WNOWAIT leaves it unreaped.
        let result = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
        if result == 0 {
            break;
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            // Nothing to wait on any more (already reaped elsewhere): the plain wait answers.
            break;
        }
    }
    lock.lock().unwrap().pid = None;
    child.wait()
}

#[cfg(windows)]
fn wait_then_forget(child: &mut Child, lock: &Mutex<State>) -> std::io::Result<ExitStatus> {
    // The handle `child` holds keeps the pid reserved until it is dropped (after this).
    let status = child.wait();
    lock.lock().unwrap().pid = None;
    status
}

#[cfg(unix)]
fn kill_pid(pid: u32) {
    // SAFETY: plain system call; the caller holds the lock that keeps `pid` unreaped.
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGKILL);
    }
}

#[cfg(windows)]
fn kill_pid(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    // SAFETY: the handle is checked and closed; the watcher's open handle keeps `pid` from being reused.
    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            TerminateProcess(handle, 1);
            CloseHandle(handle);
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::mpsc;

    #[test]
    fn a_child_that_ends_on_its_own_is_reported_once_with_its_status() {
        let (sender, receiver) = mpsc::channel();
        let watch = ChildExit::watch(Command::new("sh").args(["-c", "exit 3"]).spawn().unwrap(), move |status| {
            sender.send(status.unwrap().code()).unwrap();
        });
        assert_eq!(receiver.recv_timeout(Duration::from_secs(10)).unwrap(), Some(3));
        assert!(watch.wait_exited(Duration::from_secs(1)));
        assert_eq!(watch.pid(), None, "forgotten once reaped");
        watch.kill(); // a no-op now: nothing is signalled
        assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
    }

    #[test]
    fn killing_a_running_child_wakes_the_watcher() {
        let (sender, receiver) = mpsc::channel();
        let watch = ChildExit::watch(Command::new("sleep").arg("30").spawn().unwrap(), move |status| {
            sender.send(status.unwrap().success()).unwrap();
        });
        assert!(watch.pid().is_some());
        assert!(!watch.wait_exited(Duration::from_millis(50)), "still running");
        watch.kill();
        assert!(watch.wait_exited(Duration::from_secs(10)));
        assert!(!receiver.recv_timeout(Duration::from_secs(1)).unwrap(), "ended by a signal");
    }
}
