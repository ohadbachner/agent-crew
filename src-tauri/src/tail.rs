use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// On first read of a big log, only the last part is parsed.
pub const MAX_INITIAL_BYTES: u64 = 16 * 1024 * 1024;
/// Lines larger than this (request blobs, big tool output) are skipped.
const MAX_LINE_BYTES: usize = 2 * 1024 * 1024;

/// Reads complete new lines from `offset`; returns parsed JSON lines and the new offset.
pub fn read_new(path: &Path, offset: u64) -> std::io::Result<(Vec<serde_json::Value>, u64)> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    if size < offset {
        // File was rewritten; start over.
        return read_new(path, 0).map(|(v, o)| (v, o));
    }
    let mut start = offset;
    let mut skip_partial = false;
    if offset == 0 && size > MAX_INITIAL_BYTES {
        start = size - MAX_INITIAL_BYTES;
        skip_partial = true;
    }
    if start >= size {
        return Ok((vec![], start));
    }
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity((size - start) as usize);
    f.take(size - start).read_to_end(&mut buf)?;

    // Only consume up to the last newline; a half-written line waits for next time.
    let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
        return Ok((vec![], start));
    };
    let consumed = &buf[..=last_nl];
    let mut out = Vec::new();
    let mut first = true;
    for line in consumed.split(|&b| b == b'\n') {
        if first && skip_partial {
            first = false;
            continue;
        }
        first = false;
        if line.is_empty() || line.len() > MAX_LINE_BYTES {
            continue;
        }
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(line) {
            out.push(v);
        }
    }
    Ok((out, start + last_nl as u64 + 1))
}

pub fn mtime_ms(path: &Path) -> Option<i64> {
    let m = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(m.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}
