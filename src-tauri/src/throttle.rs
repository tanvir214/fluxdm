use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Bucket {
    tokens: f64,
    last_refill: Instant,
    rate_bytes_per_sec: u64,
}

/// Shared async token-bucket rate limiter.
/// When `rate_bytes_per_sec == 0`, traffic is unlimited.
#[derive(Clone)]
pub struct RateLimiter {
    inner: Arc<Mutex<Bucket>>,
}

impl RateLimiter {
    pub fn new(rate_bytes_per_sec: u64) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Bucket {
                tokens: rate_bytes_per_sec as f64,
                last_refill: Instant::now(),
                rate_bytes_per_sec,
            })),
        }
    }

    pub fn set_limit(&self, rate_bytes_per_sec: u64) {
        let mut b = self.inner.lock().unwrap();
        b.rate_bytes_per_sec = rate_bytes_per_sec;
        b.last_refill = Instant::now();
        b.tokens = if rate_bytes_per_sec == 0 {
            0.0
        } else {
            (rate_bytes_per_sec as f64 * 0.25).max(16_384.0)
        };
    }

    #[allow(dead_code)]
    pub fn limit(&self) -> u64 {
        self.inner.lock().unwrap().rate_bytes_per_sec
    }

    /// Acquires permission to consume `bytes` bytes.
    /// Returns quickly if cancelled via `is_cancelled`.
    pub async fn acquire<F>(&self, bytes: usize, mut is_cancelled: F)
    where
        F: FnMut() -> bool,
    {
        if bytes == 0 {
            return;
        }
        let mut remaining = bytes as f64;
        loop {
            if is_cancelled() {
                return;
            }
            let wait_duration = {
                let mut b = self.inner.lock().unwrap();
                if b.rate_bytes_per_sec == 0 {
                    return;
                }
                let now = Instant::now();
                let elapsed = now.duration_since(b.last_refill).as_secs_f64();
                let rate = b.rate_bytes_per_sec as f64;
                let max_burst = (rate * 0.25).max(32_768.0);
                b.tokens = (b.tokens + elapsed * rate).min(max_burst);
                b.last_refill = now;

                if b.tokens >= remaining {
                    b.tokens -= remaining;
                    return;
                } else if b.tokens >= 1.0 {
                    remaining -= b.tokens;
                    b.tokens = 0.0;
                    let needed_secs = (remaining / rate).min(0.08);
                    Duration::from_secs_f64(needed_secs.max(0.005))
                } else {
                    let needed_secs = ((remaining - b.tokens) / rate).min(0.08);
                    Duration::from_secs_f64(needed_secs.max(0.005))
                }
            };
            tokio::time::sleep(wait_duration).await;
        }
    }
}
