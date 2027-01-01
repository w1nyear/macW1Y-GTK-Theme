//! Same verified arbitration engine, with a narrow read-only daemon wrapper.
#[path="lib.rs"]
mod engine;
pub use engine::*;
mod observer;
pub use observer::{ObservedPolicy,ReadOnlyPolicy};
