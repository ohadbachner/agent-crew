//! Paired rooms survive a restart, but access does not. Every restored room is
//! paused and each original session must be verified again before it can resume.
//! Private messages, codes, open requests, Architect access and the manager's
//! permission to assign work are never written.
use super::state::{Entry, Room, Rooms};
use super::*;
use std::{
    fs,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

const VERSION: u32 = 1;
const MAX_FILE: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub(super) struct SavedMember {
    pub session: Session,
    pub task: String,
    pub progress: String,
    pub files: Vec<String>,
    pub excluded: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct SavedRoom {
    pub id: String,
    pub goal: String,
    pub manager: String,
    pub members: Vec<SavedMember>,
    pub entries: Vec<Entry>,
    pub next: u64,
    pub notices: usize,
    pub touched: i64,
}

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    rooms: Vec<SavedRoom>,
}

/// Without a path nothing is read or written.
#[derive(Default)]
pub struct Store {
    path: Option<PathBuf>,
    written: Option<String>,
}

fn read(path: &Path) -> Option<Vec<SavedRoom>> {
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.mode() & 0o077 != 0
        || meta.len() > MAX_FILE
    {
        return None;
    }
    let saved: File = serde_json::from_reader(BufReader::new(file.take(MAX_FILE))).ok()?;
    (saved.version == VERSION).then_some(saved.rooms)
}

// Replace the file in one step so a crash cannot leave half a room behind.
fn write(path: &Path, text: &str) -> io::Result<()> {
    let temp = path.with_extension("tmp");
    match fs::remove_file(&temp) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    fs::rename(temp, path)
}

impl Rooms {
    /// A missing, damaged or unsafe file starts with no rooms.
    pub(super) fn open(path: PathBuf) -> Self {
        let mut rooms = Self::default();
        for room in read(&path).unwrap_or_default() {
            if let Some(room) = Room::restore(room) {
                rooms.add_restored(room);
            }
        }
        rooms.1.path = Some(path);
        rooms.expire();
        rooms.save();
        rooms
    }

    /// Unchanged rooms are not rewritten. A failed write is retried next time.
    pub(super) fn save(&mut self) {
        let Some(path) = self.1.path.clone() else {
            return;
        };
        let rooms: Vec<_> = self.0.iter().filter_map(Room::saved).collect();
        let empty = rooms.is_empty();
        let Ok(text) = serde_json::to_string(&File {
            version: VERSION,
            rooms,
        }) else {
            return;
        };
        if self.1.written.as_ref() == Some(&text) {
            return;
        }
        let result = if empty {
            match fs::remove_file(&path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            }
        } else {
            write(&path, &text)
        };
        self.1.written = result.is_ok().then_some(text);
    }
}
