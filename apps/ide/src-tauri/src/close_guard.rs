//! O31 (#534): a window's close button never stops working. Closing a window asks the sidecar
//! first (unsaved editors, #14); a sidecar whose loop hangs never answers, and the close button
//! did nothing at all. Now a second close request while the first is unanswered, between
//! `MIN_WAIT` and `MAX_WAIT` after it, closes the window without the sidecar (the last window
//! closing ends the app, main.rs `ExitRequested`).
//!
//! "Answered" means the sidecar sent anything since the request (`Sidecar::heard`): a Node loop
//! that runs writes (its close prompt, `window.close`, events), and one that hangs writes nothing.
//! `MIN_WAIT` keeps a double click from closing a window whose sidecar was merely about to ask.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A second request sooner than this is the same click (a double click), not a retry.
pub const MIN_WAIT: Duration = Duration::from_secs(1);
/// A request older than this is forgotten: the next one asks the sidecar again.
pub const MAX_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseDecision {
    /// Ask the sidecar (prevent the close and tell it).
    Ask,
    /// Ask again, but the earlier request is still out: do not tell the sidecar twice.
    Wait,
    /// The sidecar did not answer the earlier request: close the window anyway.
    Force,
}

#[derive(Default)]
pub struct CloseGuard {
    /// Per window: when its unanswered request was made, and what the sidecar had sent by then.
    asked: Mutex<HashMap<String, (Instant, u64)>>,
}

impl CloseGuard {
    /// A close request of `label` at `now`, the sidecar having sent `heard` lines so far.
    pub fn request(&self, label: &str, now: Instant, heard: u64) -> CloseDecision {
        let mut asked = self.asked.lock().unwrap();
        if let Some(&(at, heard_then)) = asked.get(label) {
            let waited = now.saturating_duration_since(at);
            if heard == heard_then && waited <= MAX_WAIT {
                if waited < MIN_WAIT {
                    return CloseDecision::Wait;
                }
                asked.remove(label);
                return CloseDecision::Force;
            }
        }
        asked.insert(label.to_string(), (now, heard));
        CloseDecision::Ask
    }

    /// The window is gone.
    pub fn forget(&self, label: &str) {
        self.asked.lock().unwrap().remove(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_close_while_the_sidecar_is_silent_forces_the_close() {
        let guard = CloseGuard::default();
        let start = Instant::now();
        assert_eq!(guard.request("main", start, 7), CloseDecision::Ask);
        assert_eq!(guard.request("main", start + Duration::from_secs(2), 7), CloseDecision::Force);
        // Forced once: a window that somehow stays open starts over.
        assert_eq!(guard.request("main", start + Duration::from_secs(3), 7), CloseDecision::Ask);
    }

    #[test]
    fn a_double_click_is_one_request() {
        let guard = CloseGuard::default();
        let start = Instant::now();
        assert_eq!(guard.request("main", start, 0), CloseDecision::Ask);
        assert_eq!(guard.request("main", start + Duration::from_millis(300), 0), CloseDecision::Wait);
        assert_eq!(guard.request("main", start + Duration::from_millis(1500), 0), CloseDecision::Force);
    }

    #[test]
    fn a_sidecar_that_answers_is_asked_again() {
        let guard = CloseGuard::default();
        let start = Instant::now();
        assert_eq!(guard.request("main", start, 3), CloseDecision::Ask);
        // It showed its prompt (or anything else): the person cancelled, and closes again.
        assert_eq!(guard.request("main", start + Duration::from_secs(2), 4), CloseDecision::Ask);
        assert_eq!(guard.request("main", start + Duration::from_secs(4), 4), CloseDecision::Force);
    }

    #[test]
    fn an_old_request_is_forgotten_and_windows_are_apart() {
        let guard = CloseGuard::default();
        let start = Instant::now();
        assert_eq!(guard.request("main", start, 0), CloseDecision::Ask);
        assert_eq!(guard.request("other", start + Duration::from_secs(2), 0), CloseDecision::Ask);
        assert_eq!(guard.request("main", start + Duration::from_secs(6), 0), CloseDecision::Ask);
        guard.forget("other");
        assert_eq!(guard.request("other", start + Duration::from_secs(7), 0), CloseDecision::Ask);
    }
}
