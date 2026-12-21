//! The renderer's calls reach their handler in the order the page made them (#497).
//!
//! In the earlier shell, `ipcRenderer.invoke` kept send order: the main process received
//! a page's requests in the order they were made, and each handler could then
//! finish whenever it finished. Here every `window.codexr` call is one
//! `codexr_ipc` command, which Tauri runs as a task of its own on the async
//! runtime's worker threads (after a fetch on the IPC scheme, which the web engine
//! may also reorder): two calls made in a row could reach
//! the sidecar in either order. A late answer then undid a newer change (#489:
//! the keybindings read, the theme, keystrokes in a terminal).
//!
//! So the bridge stamps each call with its page's id (new at every page load)
//! and a sequence number (src/bridge/ipcCalls.ts), and `codexr_ipc` takes a
//! turn here before it hands the call on: call `n` of a page is handed on only
//! after call `n - 1` was. Only the hand-over is ordered (writing the request to
//! the sidecar's stdin, or starting the core's own handler): the answers come
//! back as each handler finishes, so a slow call never holds back a later call's
//! answer. Webviews, and the pages of one webview, never wait for each other.
//!
//! A call that never arrives (the page went away mid-call, an argument Tauri
//! could not read) would hold every later one back; after `GAP_WAIT` the turn
//! moves past it, and that call, if it ever comes, goes at once. So does a
//! late call of a page the webview has since replaced several times over.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::oneshot;

/// How long a call waits for an earlier one that has not arrived.
pub const GAP_WAIT: Duration = Duration::from_secs(2);
/// The pages of one webview whose order is kept (the current one and the few before it).
const PAGES_KEPT: usize = 4;
/// The pages let go that are still recognised, so their late calls go at once.
const PAGES_RETIRED: usize = 32;

/// One page load of a webview.
struct Page {
    id: String,
    /// The next call to hand on.
    next: u64,
    /// Call `next` has its turn and is being handed on.
    handing_on: bool,
    /// Calls that arrived before their turn, by sequence number.
    waiting: BTreeMap<u64, oneshot::Sender<()>>,
}

impl Page {
    fn new(id: &str) -> Self {
        Self { id: id.to_string(), next: 0, handing_on: false, waiting: BTreeMap::new() }
    }

    /// Gives the turn to call `next` if it is waiting; a waiter that went away is skipped.
    fn release_next(&mut self) {
        while let Some(waiter) = self.waiting.remove(&self.next) {
            if waiter.send(()).is_ok() {
                self.handing_on = true;
                return;
            }
            self.next += 1;
        }
        self.handing_on = false;
    }
}

#[derive(Default)]
struct Webview {
    pages: VecDeque<Page>,
    retired: VecDeque<String>,
}

pub struct CallOrder {
    webviews: Mutex<HashMap<String, Webview>>,
    gap_wait: Duration,
}

/// A call's turn: hand the call on, then drop it (the next call goes).
#[must_use = "the next call goes when the turn is dropped"]
pub struct Turn {
    ordered: Option<(Arc<CallOrder>, String, String, u64)>,
}

impl Turn {
    fn unordered() -> Self {
        Self { ordered: None }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some((order, label, page, seq)) = self.ordered.take() {
            order.handed_on(&label, &page, seq);
        }
    }
}

impl CallOrder {
    pub fn new() -> Self {
        Self::with_gap_wait(GAP_WAIT)
    }

    pub fn with_gap_wait(gap_wait: Duration) -> Self {
        Self { webviews: Mutex::new(HashMap::new()), gap_wait }
    }

    fn page<'a>(pages: &'a mut VecDeque<Page>, id: &str) -> Option<&'a mut Page> {
        pages.iter_mut().find(|page| page.id == id)
    }

    /// Waits for the turn of call `seq` of page `page` in webview `label`. A call
    /// without a stamp, a repeated one, or one of a page no longer kept goes at once.
    pub async fn turn(self: &Arc<Self>, label: &str, page: Option<&str>, seq: Option<u64>) -> Turn {
        let (Some(page), Some(seq)) = (page, seq) else { return Turn::unordered() };
        let mut receiver = {
            let mut webviews = self.webviews.lock().unwrap();
            let webview = webviews.entry(label.to_string()).or_default();
            if webview.retired.iter().any(|id| id == page) {
                return Turn::unordered();
            }
            if Self::page(&mut webview.pages, page).is_none() {
                // A new page load. The oldest page kept is let go: its waiters go at once (their senders drop).
                if webview.pages.len() >= PAGES_KEPT {
                    if let Some(old) = webview.pages.pop_front() {
                        if webview.retired.len() >= PAGES_RETIRED {
                            webview.retired.pop_front();
                        }
                        webview.retired.push_back(old.id);
                    }
                }
                webview.pages.push_back(Page::new(page));
            }
            let state = Self::page(&mut webview.pages, page).expect("just added");
            if seq < state.next || (seq == state.next && state.handing_on) || state.waiting.contains_key(&seq) {
                return Turn::unordered();
            }
            if seq == state.next {
                state.handing_on = true;
                return self.ordered(label, page, seq);
            }
            let (sender, receiver) = oneshot::channel();
            state.waiting.insert(seq, sender);
            receiver
        };
        loop {
            match tokio::time::timeout(self.gap_wait, &mut receiver).await {
                Ok(Ok(())) => return self.ordered(label, page, seq),
                // The webview or its page was let go.
                Ok(Err(_)) => return Turn::unordered(),
                Err(_) => self.skip_gap(label, page),
            }
        }
    }

    fn ordered(self: &Arc<Self>, label: &str, page: &str, seq: u64) -> Turn {
        Turn { ordered: Some((self.clone(), label.to_string(), page.to_string(), seq)) }
    }

    /// A call waited `gap_wait`: if the call whose turn it is has not even arrived, move past it.
    fn skip_gap(&self, label: &str, page: &str) {
        let mut webviews = self.webviews.lock().unwrap();
        let Some(state) = webviews.get_mut(label).and_then(|webview| Self::page(&mut webview.pages, page)) else { return };
        if state.handing_on || state.waiting.contains_key(&state.next) {
            // Being handed on (a write to a busy sidecar): its turn, however long it takes.
            return;
        }
        let Some(&first) = state.waiting.keys().next() else { return };
        eprintln!("[codexr-ide] IPC calls {}..{first} of {label} never arrived; the calls after them go on (#497).", state.next);
        state.next = first;
        state.release_next();
    }

    fn handed_on(&self, label: &str, page: &str, seq: u64) {
        let mut webviews = self.webviews.lock().unwrap();
        let Some(state) = webviews.get_mut(label).and_then(|webview| Self::page(&mut webview.pages, page)) else { return };
        if state.next == seq && state.handing_on {
            state.next += 1;
            state.release_next();
        }
    }

    /// The webview is gone: its waiting calls go at once (their answers go nowhere).
    pub fn forget(&self, label: &str) {
        self.webviews.lock().unwrap().remove(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    /// Starts `seqs` (arrival order) as tasks of their own; each records its sequence number when it is handed on.
    fn deliver(order: &Arc<CallOrder>, label: &'static str, page: &'static str, seqs: &[u64]) -> Vec<u64> {
        let delivered = Arc::new(Mutex::new(Vec::new()));
        let tasks: Vec<_> = seqs
            .iter()
            .map(|&seq| {
                let order = order.clone();
                let delivered = delivered.clone();
                tauri::async_runtime::spawn(async move {
                    let turn = order.turn(label, Some(page), Some(seq)).await;
                    delivered.lock().unwrap().push(seq);
                    drop(turn);
                })
            })
            .collect();
        run(async {
            for task in tasks {
                task.await.unwrap();
            }
        });
        let delivered = delivered.lock().unwrap().clone();
        delivered
    }

    #[test]
    fn calls_arriving_out_of_order_are_handed_on_in_send_order() {
        let order = Arc::new(CallOrder::new());
        assert_eq!(deliver(&order, "main", "p1", &[3, 1, 0, 2, 5, 4]), vec![0, 1, 2, 3, 4, 5]);
        // The same page goes on from where it was.
        assert_eq!(deliver(&order, "main", "p1", &[7, 6]), vec![6, 7]);
    }

    #[test]
    fn many_back_to_back_calls_on_the_runtime_keep_their_order() {
        // Spawned in send order, as Tauri spawns each command: the runtime's threads may start them in any order.
        for _ in 0..20 {
            let order = Arc::new(CallOrder::new());
            let seqs: Vec<u64> = (0..64).collect();
            assert_eq!(deliver(&order, "main", "p", &seqs), seqs);
        }
    }

    #[test]
    fn a_slow_call_holds_back_only_the_hand_over_not_the_later_answers() {
        let order = Arc::new(CallOrder::new());
        let answered = Arc::new(AtomicUsize::new(0));
        run(async {
            let first = order.turn("main", Some("p"), Some(0)).await;
            drop(first); // handed on; its answer is still out
            let second = order.turn("main", Some("p"), Some(1)).await;
            drop(second);
            answered.fetch_add(1, Ordering::SeqCst); // the second call's answer, while the first's is still out
        });
        assert_eq!(answered.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn webviews_and_pages_do_not_wait_for_each_other() {
        let order = Arc::new(CallOrder::new());
        run(async {
            // Call 1 of "main" waits for call 0, which never comes (within this test).
            let waiting = {
                let order = order.clone();
                tauri::async_runtime::spawn(async move { drop(order.turn("main", Some("p"), Some(1)).await) })
            };
            // Another webview, and a new page of the same webview, go at once.
            drop(order.turn("window-2", Some("q"), Some(0)).await);
            drop(order.turn("main", Some("p2"), Some(0)).await);
            // Unstamped calls go at once.
            drop(order.turn("main", None, None).await);
            // Call 0 arrives: call 1 goes.
            drop(order.turn("main", Some("p"), Some(0)).await);
            waiting.await.unwrap();
        });
    }

    #[test]
    fn a_call_that_never_arrives_holds_the_others_back_only_for_a_while() {
        let order = Arc::new(CallOrder::with_gap_wait(Duration::from_millis(50)));
        // Call 0 never arrives: 1 and 2 still go, in order.
        assert_eq!(deliver(&order, "main", "p", &[2, 1]), vec![1, 2]);
        // Call 0, late, goes at once.
        assert_eq!(deliver(&order, "main", "p", &[0]), vec![0]);
    }

    #[test]
    fn a_call_being_handed_on_keeps_its_turn_however_long() {
        let order = Arc::new(CallOrder::with_gap_wait(Duration::from_millis(20)));
        let delivered = Arc::new(Mutex::new(Vec::new()));
        run(async {
            let first = order.turn("main", Some("p"), Some(0)).await;
            let second = {
                let order = order.clone();
                let delivered = delivered.clone();
                tauri::async_runtime::spawn(async move {
                    let turn = order.turn("main", Some("p"), Some(1)).await;
                    delivered.lock().unwrap().push(1);
                    drop(turn);
                })
            };
            std::thread::sleep(Duration::from_millis(100)); // several gap waits
            delivered.lock().unwrap().push(0);
            drop(first);
            second.await.unwrap();
        });
        assert_eq!(*delivered.lock().unwrap(), vec![0, 1]);
    }

    #[test]
    fn a_forgotten_webview_lets_its_waiting_calls_go() {
        let order = Arc::new(CallOrder::new());
        run(async {
            let waiting = {
                let order = order.clone();
                tauri::async_runtime::spawn(async move { drop(order.turn("main", Some("p"), Some(5)).await) })
            };
            while order.webviews.lock().unwrap().get("main").is_none_or(|webview| webview.pages[0].waiting.is_empty()) {
                std::thread::sleep(Duration::from_millis(1));
            }
            order.forget("main");
            waiting.await.unwrap();
        });
    }

    #[test]
    fn repeated_or_old_stamps_go_at_once() {
        let order = Arc::new(CallOrder::new());
        run(async {
            drop(order.turn("main", Some("p"), Some(0)).await);
            // A repeat of a call already handed on.
            drop(order.turn("main", Some("p"), Some(0)).await);
            // Pages beyond the ones kept: the oldest is let go, and its late calls go at once.
            for page in ["a", "b", "c", "d"] {
                drop(order.turn("main", Some(page), Some(0)).await);
            }
            drop(order.turn("main", Some("p"), Some(9)).await);
        });
    }
}
