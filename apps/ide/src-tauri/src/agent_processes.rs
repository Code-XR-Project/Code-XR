//! O22 (#524): the commands coding agents run, as the sidecar reports them
//! (`host.agentProcess.track` / `untrack`, src/main/agentSessions/agentTerminals.ts).
//!
//! The sidecar stops them itself when a chat or the app ends, but if the Node
//! process dies nothing would: on Unix every command is its own process group
//! (spawned detached), so a dev server an agent started would outlive the IDE.
//! The core keeps their ids and, when the sidecar exits unexpectedly or the app
//! exits, sends each group SIGTERM, then SIGKILL to what is left after a grace
//! period. On Windows each command is assigned to a Job Object created with
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: the system kills its processes when the
//! core's handle closes, even if the core itself crashes.

use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Default)]
pub struct AgentProcesses {
    /// The shells' pids, which on Unix are also their process groups' ids.
    pids: Mutex<BTreeSet<u32>>,
    #[cfg(windows)]
    job: Mutex<Option<windows_job::Job>>,
}

/// Whether `pid` may be tracked at all: never init, never this process (or, on Unix, its group).
fn acceptable(pid: u32) -> bool {
    if pid <= 1 || pid == std::process::id() || pid > i32::MAX as u32 {
        return false;
    }
    #[cfg(unix)]
    {
        // SAFETY: getpgrp has no preconditions and cannot fail.
        let own_group = unsafe { libc::getpgrp() };
        if own_group > 0 && pid == own_group as u32 {
            return false;
        }
    }
    true
}

impl AgentProcesses {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a command the sidecar started (on Windows, puts it in the kill-on-close job).
    pub fn track(&self, pid: u32) -> Result<(), String> {
        if !acceptable(pid) {
            return Err(format!("refused to track pid {pid}"));
        }
        #[cfg(windows)]
        {
            let mut job = self.job.lock().unwrap();
            if job.is_none() {
                *job = Some(windows_job::Job::new()?);
            }
            if let Some(job) = job.as_ref() {
                // A process that already ended cannot be opened: nothing to track then.
                job.assign(pid)?;
            }
        }
        self.pids.lock().unwrap().insert(pid);
        Ok(())
    }

    pub fn untrack(&self, pid: u32) {
        self.pids.lock().unwrap().remove(&pid);
    }

    #[cfg(test)]
    pub fn tracked(&self) -> Vec<u32> {
        self.pids.lock().unwrap().iter().copied().collect()
    }

    /// Kills every tracked command and forgets them; returns how many there were. Blocks for at
    /// most about `grace` on Unix (SIGTERM, then SIGKILL to the groups still running).
    pub fn kill_all(&self, grace: Duration) -> usize {
        let pids: Vec<u32> = std::mem::take(&mut *self.pids.lock().unwrap()).into_iter().collect();
        #[cfg(unix)]
        unix::kill_groups(&pids, grace);
        #[cfg(windows)]
        {
            let _ = grace;
            if let Some(job) = self.job.lock().unwrap().as_ref() {
                job.terminate();
            }
        }
        #[cfg(not(any(unix, windows)))]
        let _ = grace;
        pids.len()
    }
}

#[cfg(unix)]
mod unix {
    use std::time::{Duration, Instant};

    fn signal_group(pgid: u32, signal: libc::c_int) -> bool {
        // SAFETY: kill with a negative pid signals the process group; it only reads its arguments.
        unsafe { libc::kill(-(pgid as libc::pid_t), signal) == 0 }
    }

    /// Whether any process of the group is left (EPERM: alive, but not ours to signal).
    pub fn group_alive(pgid: u32) -> bool {
        signal_group(pgid, 0) || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    pub fn kill_groups(pgids: &[u32], grace: Duration) {
        let mut running: Vec<u32> = pgids.iter().copied().filter(|&pgid| group_alive(pgid)).collect();
        for &pgid in &running {
            signal_group(pgid, libc::SIGTERM);
        }
        let deadline = Instant::now() + grace;
        while !running.is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
            running.retain(|&pgid| group_alive(pgid));
        }
        for &pgid in &running {
            eprintln!("[codexr-ide] An agent's command (process group {pgid}) ignored SIGTERM; killing it.");
            signal_group(pgid, libc::SIGKILL);
        }
    }
}

#[cfg(windows)]
mod windows_job {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// An unnamed job whose processes the system kills when its last handle closes
    /// (this process's, at exit or crash). Kept as an integer: HANDLE is a raw pointer, not Send.
    pub struct Job(isize);

    impl Job {
        pub fn new() -> Result<Self, String> {
            // SAFETY: no security attributes and no name: an unnamed job only this process holds.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(format!("CreateJobObjectW failed: {}", std::io::Error::last_os_error()));
            }
            // SAFETY: a plain C struct, valid when zeroed.
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `info` lives for the call and the length is its size.
            let set = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&info).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if set == 0 {
                let error = std::io::Error::last_os_error();
                // SAFETY: the handle was just created and is closed once.
                unsafe { CloseHandle(handle) };
                return Err(format!("SetInformationJobObject failed: {error}"));
            }
            Ok(Self(handle as isize))
        }

        fn handle(&self) -> HANDLE {
            self.0 as HANDLE
        }

        /// Puts the process in the job; what it starts from then on joins the job too.
        pub fn assign(&self, pid: u32) -> Result<(), String> {
            // SAFETY: OpenProcess only reads its arguments; a null handle is checked below.
            let process = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
            if process.is_null() {
                return Err(format!("OpenProcess({pid}) failed: {}", std::io::Error::last_os_error()));
            }
            // SAFETY: both handles are valid; the process handle is closed once, right after.
            let assigned = unsafe { AssignProcessToJobObject(self.handle(), process) };
            let error = std::io::Error::last_os_error();
            unsafe { CloseHandle(process) };
            if assigned == 0 {
                return Err(format!("AssignProcessToJobObject({pid}) failed: {error}"));
            }
            Ok(())
        }

        pub fn terminate(&self) {
            // SAFETY: the handle is valid for the life of `self`.
            unsafe { TerminateJobObject(self.handle(), 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closed once; closing the last handle kills the job's processes (KILL_ON_JOB_CLOSE).
            unsafe { CloseHandle(self.handle()) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_refuses_init_and_itself_and_forgets_what_it_is_told() {
        let processes = AgentProcesses::new();
        assert!(processes.track(0).is_err());
        assert!(processes.track(1).is_err());
        assert!(processes.track(std::process::id()).is_err());
        assert!(processes.tracked().is_empty());
        processes.untrack(42);
        assert_eq!(processes.kill_all(Duration::from_millis(10)), 0);
    }

    #[cfg(unix)]
    fn spawn_group(script: &str) -> std::process::Child {
        use std::os::unix::process::CommandExt;
        // Its own process group, as agentTerminals.ts spawns (`detached`).
        std::process::Command::new("sh").arg("-c").arg(script).process_group(0).spawn().unwrap()
    }

    #[cfg(unix)]
    fn wait_gone(child: &mut std::process::Child) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[cfg(unix)]
    #[test]
    fn killing_all_stops_every_tracked_group_and_only_those() {
        let processes = AgentProcesses::new();
        let mut tracked = spawn_group("sleep 60");
        let mut untracked = spawn_group("sleep 60");
        let mut forgotten = spawn_group("sleep 60");
        processes.track(tracked.id()).unwrap();
        processes.track(forgotten.id()).unwrap();
        processes.untrack(forgotten.id());
        assert_eq!(processes.tracked(), vec![tracked.id()]);
        assert_eq!(processes.kill_all(Duration::from_secs(2)), 1);
        assert!(wait_gone(&mut tracked), "the tracked group was killed");
        assert!(processes.tracked().is_empty());
        assert!(untracked.try_wait().unwrap().is_none() && forgotten.try_wait().unwrap().is_none(), "the others still run");
        for child in [&mut untracked, &mut forgotten] {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_group_that_ignores_sigterm_gets_sigkill_after_the_grace() {
        let processes = AgentProcesses::new();
        // The shell ignores SIGTERM, and so does the sleep it runs in the background, in its group.
        let mut child = spawn_group("trap '' TERM; sleep 60 & wait");
        std::thread::sleep(Duration::from_millis(200));
        processes.track(child.id()).unwrap();
        let started = std::time::Instant::now();
        processes.kill_all(Duration::from_millis(300));
        assert!(started.elapsed() >= Duration::from_millis(300));
        assert!(wait_gone(&mut child));
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while unix::group_alive(child.id()) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!unix::group_alive(child.id()), "the background sleep went with its group");
    }
}
