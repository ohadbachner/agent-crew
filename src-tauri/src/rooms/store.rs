//! Paired rooms survive a restart, but access does not. Every restored room is
//! paused and each original session must be verified again before it can resume.
//! Private messages, codes, open requests, Architect access and the manager's
//! permission to assign work are never written. A started task is saved, and
//! continues only once every original chat is back and the user has not paused
//! the room.
use super::state::{Entry, Room, Rooms};
use super::*;
use rustix::fs::{fgetxattr, fremovexattr, fsetxattr, renameat_with, RenameFlags, XattrFlags, CWD};
use std::{
    fs,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

impl Store {
    pub(super) fn root(&self) -> Option<&Path> {
        self.path.as_deref()?.parent()
    }
}

const VERSION: u32 = 1;
const MAX_FILE: u64 = 8 * 1024 * 1024;
const TEMP_MARK: &str = "user.com.sizo.agentcrew.room-save-v1";
const LOAD_FAILED: &str = "Agent Crew couldn’t read saved crews. New crews are temporary. The original file is unchanged. To start fresh, quit Agent Crew and move rooms.json out of ~/Library/Application Support/com.sizo.agentcrew/rooms/ in Finder.";
const NEWER_ARCHIVE: &str = "These crews use a newer message archive. Reopen the build that created it to access your crews. This version won’t save changes.";
const SAVE_FAILED: &str = "Agent Crew couldn’t save crew changes. Keep the app open and check rooms.json and available disk space. Agent Crew will retry.";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SavedMember {
    // Empty in rooms saved before a room could hold more than two chats.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub since: u64,
    #[serde(default)]
    pub next: String,
    #[serde(default)]
    pub tests: String,
    pub session: Session,
    pub task: String,
    pub progress: String,
    pub files: Vec<String>,
    pub excluded: Vec<String>,
}

impl SavedMember {
    pub(super) fn name(&self) -> &str {
        if self.name.is_empty() {
            &self.session.provider
        } else {
            &self.name
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SavedRoom {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mission: Option<super::coordination::Mission>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lead: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub aliases: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat_only: bool,
    /// The user had not paused the crew, so sharing may continue once every
    /// original chat is verified. Missing in older files, which stay paused.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_resume: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subcrews: Vec<super::subcrews::Group>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracking: Option<super::tracking::Tracker>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub seats: Vec<super::links::Seat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<super::plan::Plan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<super::team::Team>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<super::pipeline::Pipeline>,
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
#[serde(deny_unknown_fields)]
struct File {
    version: u32,
    rooms: Vec<SavedRoom>,
}

/// Without a path nothing is read or written.
#[derive(Default)]
pub struct Store {
    pub(super) briefs: brief::Briefs,
    path: Option<PathBuf>,
    written: Option<String>,
    warning: Option<&'static str>,
}

// Only a genuinely absent file represents a new store. The listener owns the
// directory lock, but the user or another program may still change the file.
fn read(path: &Path) -> io::Result<Option<String>> {
    read_bytes(path, MAX_FILE)?
        .map(|b| String::from_utf8(b).map_err(|_| io::ErrorKind::InvalidData.into()))
        .transpose()
}

pub(super) fn is_private(meta: &fs::Metadata) -> bool {
    meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0
}

pub(super) fn read_bytes(path: &Path, max: u64) -> io::Result<Option<Vec<u8>>> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if !dir.symlink_metadata()?.is_dir() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    let meta = file.metadata()?;
    if !meta.is_file() || !is_private(&meta) || meta.len() > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = Vec::new();
    file.take(max + 1).read_to_end(&mut data)?;
    if data.len() as u64 > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Some(data))
}

// Tie the marker to this file and its temporary name. A copied marker or an
// old, unmarked save is not sufficient evidence that we own a file.
fn marker(path: &Path, meta: &fs::Metadata) -> String {
    format!(
        "{}:{}:{}",
        path.file_name().unwrap().to_string_lossy(),
        // Device numbers can change on reboot. The creation time and inode
        // belong to the file, while same_file checks the current device.
        meta.created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos()),
        meta.ino()
    )
}

pub(super) fn staging_file(path: &Path) -> io::Result<(PathBuf, fs::File)> {
    let temp = path.with_extension(format!("{:032x}.tmp", rand::random::<u128>()));
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    // Mark before writing any shared content. On a volume without extended
    // attributes, normal saves still work and we leave unknown files alone.
    let mark = marker(&temp, &file.metadata()?);
    let _ = fsetxattr(&file, TEMP_MARK, mark.as_bytes(), XattrFlags::CREATE);
    Ok((temp, file))
}

fn same_file(path: &Path, meta: &fs::Metadata) -> bool {
    path.symlink_metadata().is_ok_and(|named| {
        named.is_file()
            && named.nlink() == 1
            && named.dev() == meta.dev()
            && named.ino() == meta.ino()
    })
}

// Called once while the listener owns the private directory lock. Never
// recover room content from a temporary file, even when rooms.json is broken.
fn clean_abandoned_saves(dir: &Path) {
    if !dir
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && is_private(&m))
    {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(token) = name
            .to_str()
            .and_then(|s| s.strip_prefix("rooms."))
            .and_then(|s| s.strip_suffix(".tmp"))
        else {
            continue;
        };
        if token.len() != 32
            || !token.bytes().all(|b| b.is_ascii_hexdigit())
            || !entry.file_type().is_ok_and(|t| t.is_file())
        {
            continue;
        }
        let path = entry.path();
        if is_abandoned_save(&path) {
            let _ = fs::remove_file(path);
        }
    }
}

/// True only for a private temporary file that carries the mark this app gave
/// it. The name alone is not sufficient.
pub(super) fn is_abandoned_save(path: &Path) -> bool {
    let Ok(file) = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if !meta.is_file() || !is_private(&meta) || meta.mode() & 0o7777 != 0o600 || meta.nlink() != 1 {
        return false;
    }
    let mut buf = [0; 128];
    fgetxattr(&file, TEMP_MARK, &mut buf[..])
        .is_ok_and(|len| &buf[..len] == marker(path, &meta).as_bytes())
        && same_file(path, &meta)
}

// Replace the file in one step so a crash cannot leave half a room behind.
pub(super) fn write(path: &Path, data: &[u8], replace: bool) -> io::Result<()> {
    if data.len() as u64 > MAX_FILE {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    let (temp, mut file) = staging_file(path)?;
    let result = file.write_all(data).and_then(|_| file.sync_all());
    // Clean up only the temporary file created by this save.
    let ours = file.metadata()?;
    if !same_file(&temp, &ours) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let result = result.and_then(|_| {
        if replace {
            fs::rename(&temp, path)
        } else {
            // If a file appeared since read(), leave it alone.
            renameat_with(CWD, &temp, CWD, path, RenameFlags::NOREPLACE).map_err(Into::into)
        }
    });
    if result.is_ok() {
        let _ = fremovexattr(&file, TEMP_MARK);
    } else if same_file(&temp, &ours) {
        let _ = fs::remove_file(temp);
    }
    result
}

fn images_dir(path: &Path) -> PathBuf {
    path.with_file_name("images")
}

// Development builds commit the snapshot and message archive together.
// Rewriting just rooms.json would invalidate their recovery checks.
fn needs_archive_reader(dir: &Path) -> bool {
    !matches!(dir.join("messages.redb").symlink_metadata(), Err(e) if e.kind() == io::ErrorKind::NotFound)
}

impl Rooms {
    pub(super) fn open(path: PathBuf) -> Self {
        if let Some(dir) = path.parent() {
            if needs_archive_reader(dir) {
                let mut rooms = Self::default();
                rooms.1.warning = Some(NEWER_ARCHIVE);
                return rooms;
            }
            clean_abandoned_saves(dir);
        }
        Self::load(path).unwrap_or_else(|_| {
            // A failed read must never turn into a subsequent overwrite.
            let mut rooms = Self::default();
            rooms.1.warning = Some(LOAD_FAILED);
            rooms
        })
    }

    fn load(path: PathBuf) -> io::Result<Self> {
        let mut rooms = Self::default();
        let original = read(&path)?;
        if let Some(text) = &original {
            let saved: File = serde_json::from_str(text)?;
            if saved.version != VERSION {
                return Err(io::ErrorKind::Unsupported.into());
            }
            for mut saved_room in saved.rooms {
                for entry in &mut saved_room.entries {
                    images::load(&images_dir(&path), &saved_room.id, entry);
                }
                let count = saved_room.entries.len();
                if saved_room.touched < 0
                    || saved_room.next == 0
                    || saved_room.next > i64::MAX as u64
                    || saved_room.entries.iter().any(|e| e.id >= saved_room.next)
                {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let room = Room::restore(saved_room).ok_or(io::ErrorKind::InvalidData)?;
                if room.entries.len() != count {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let before = rooms.0.len();
                rooms.add_restored(room);
                if rooms.0.len() == before {
                    return Err(io::ErrorKind::InvalidData.into());
                }
            }
        }
        rooms.1.path = Some(path);
        rooms.1.written = original;
        rooms.expire();
        // Finish a removal that was interrupted by a crash.
        let dir = rooms.1.path.as_deref().map(images_dir).unwrap();
        let _ = images::discard_unused(&dir, &rooms.0);
        rooms.1.briefs.sync(dir.parent().unwrap(), &rooms.0);
        Ok(rooms)
    }

    pub(super) fn storage_warning(&self) -> Option<&'static str> {
        self.1.warning
    }

    /// Unchanged rooms are not rewritten. A failed write is retried next time.
    pub(super) fn save(&mut self) {
        self.persist(false)
    }

    pub(super) fn save_before_restart(&mut self) {
        self.persist(true)
    }

    fn persist(&mut self, verify: bool) {
        let Some(path) = self.1.path.as_deref() else {
            return;
        };
        if path.parent().is_some_and(needs_archive_reader) {
            self.1.path = None;
            self.1.warning = Some(NEWER_ARCHIVE);
            return;
        }
        for room in &mut self.0 {
            super::tracking::capture(room);
        }
        let rooms: Vec<_> = self.0.iter().filter_map(Room::saved).collect();
        let next = if rooms.is_empty() {
            None
        } else {
            let Ok(text) = serde_json::to_string(&File {
                version: VERSION,
                rooms,
            }) else {
                self.1.warning = Some(SAVE_FAILED);
                return;
            };
            Some(text)
        };
        if !verify
            && self.1.written == next
            && self.1.warning.is_none()
            && (next.is_none() || path.symlink_metadata().is_ok_and(|m| m.is_file()))
        {
            if self.1.briefs.due() {
                self.1.briefs.sync(path.parent().unwrap(), &self.0);
            }
            return;
        }
        let dir = images_dir(path);
        let result = read(path).and_then(|current| {
            if current.is_some() && current != self.1.written {
                return Err(io::ErrorKind::InvalidData.into());
            }
            images::save(&dir, &self.0)?;
            if current == next {
                Ok(())
            } else if let Some(text) = &next {
                write(path, text.as_bytes(), current.is_some())
            } else {
                fs::remove_file(path)
            }
        });
        // Retry with the next save if an image could not be deleted.
        let result = result.and_then(|_| images::discard_unused(&dir, &self.0));
        if result.is_ok() {
            self.1.written = next;
            self.1.warning = None;
            // Derive the document only after the authoritative save succeeds.
            // A blocked Markdown file must never prevent a room from reopening.
            self.1.briefs.sync(path.parent().unwrap(), &self.0);
        } else {
            self.1.warning = Some(SAVE_FAILED);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, DirBuilderExt, PermissionsExt};

    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("crew-store-{:032x}", rand::random::<u128>()));
            fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join("rooms.json")
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn paired() -> Room {
        let chat = |provider: &str| Chat {
            session: Session {
                provider: provider.into(),
                id: format!("{provider}-session"),
                cwd: "/tmp".into(),
            },
            pid: 22,
            helper: 23,
        };
        let mut rooms = Rooms::default();
        let invite = Action {
            action: "invite".into(),
            text: "Test store".into(),
            ..Action::default()
        };
        let (invited, _) = rooms.process(&chat("codex"), "i".into(), invite).unwrap();
        let join = Action {
            action: "join".into(),
            code: invited["code"].as_str().unwrap().into(),
            ..Action::default()
        };
        rooms.process(&chat("claude"), "j".into(), join).unwrap();
        rooms.0.pop().unwrap()
    }

    fn mission_path(dir: &Folder, id: &str) -> PathBuf {
        dir.0.join("missions").join(id).join("MISSION.md")
    }

    #[test]
    fn newer_message_archive_protects_the_pair_at_open_and_before_restart() {
        let dir = Folder::new();
        let mut rooms = Rooms::open(dir.file());
        rooms.0.push(paired());
        rooms.save();
        let snapshot = fs::read(dir.file()).unwrap();
        let archive = dir.0.join("messages.redb");
        fs::write(&archive, b"newer archive").unwrap();
        rooms.0.clear();
        rooms.save_before_restart();
        assert_eq!(rooms.storage_warning(), Some(NEWER_ARCHIVE));

        let mut reopened = Rooms::open(dir.file());
        assert_eq!(reopened.storage_warning(), Some(NEWER_ARCHIVE));
        assert!(reopened.1.root().is_none());
        reopened.0.push(paired());
        reopened.save();
        assert_eq!(fs::read(dir.file()).unwrap(), snapshot);
        assert_eq!(fs::read(archive).unwrap(), b"newer archive");
    }

    #[test]
    fn shared_mission_updates_from_both_chats_and_never_reads_private_replies() {
        let dir = Folder::new();
        let mut rooms = Rooms::open(dir.file());
        let room = paired();
        let first = room.members[0].chat.clone();
        let second = room.members[1].chat.clone();
        let id = room.id.clone();
        let path = mission_path(&dir, &id);
        rooms.0.push(room);
        rooms.save();
        let initial = fs::read_to_string(&path).unwrap();
        assert!(initial.contains("Test store"));
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        let edit = Action {
            action: "roadmap".into(),
            text: "Check totals\nTry checkout".into(),
            ..Default::default()
        };
        assert!(rooms
            .process(&second, "inject".into(), edit.clone())
            .is_err());
        let (_, notices) = rooms.human(&id, edit.clone()).unwrap();
        assert!(notices.is_empty());
        assert!(rooms.human(&id, edit).is_err());
        for (sender, progress, next) in [
            (&first, "Cart totals fixed", "Try the preview"),
            (&second, "Review complete", "Verify empty carts"),
        ] {
            let (reply, _) = rooms
                .process(
                    sender,
                    progress.into(),
                    Action {
                        action: "update".into(),
                        text: progress.into(),
                        next: Some(next.into()),
                        tests: Some("Cart tests passed".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                reply["missionBrief"]["roadmap"],
                json!(["Check totals", "Try checkout"])
            );
            assert!(reply["userTask"].is_null());
            rooms.save();
            assert!(fs::read_to_string(&path).unwrap().contains(progress));
        }
        let before = path.metadata().unwrap().ino();
        rooms
            .human(
                &id,
                Action {
                    action: "message".into(),
                    target: "codex".into(),
                    text: "Private question".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let question = rooms.0[0].entries.last().unwrap().id;
        rooms
            .process(
                &first,
                "direct".into(),
                Action {
                    action: "reply".into(),
                    reply_to: Some(question),
                    text: "Private answer for cart 912".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        rooms.save();
        assert_eq!(path.metadata().unwrap().ino(), before);
        let reply = rooms
            .process(
                &second,
                "after-dm".into(),
                Action {
                    action: "check".into(),
                    ..Default::default()
                },
            )
            .unwrap()
            .0;
        assert!(!reply.to_string().contains("Private answer for cart 912"));
        assert!(!fs::read_to_string(&path).unwrap().contains("Private"));
        for _ in 0..100 {
            rooms.0[0].add("crew", "reconnected", "Noise", "both", false);
        }
        rooms.save();
        let md = fs::read_to_string(&path).unwrap();
        for shared in [
            "Codex",
            "Claude Code",
            "Check totals",
            "Try checkout",
            "Cart totals fixed",
            "Review complete",
            "Try the preview",
            "Verify empty carts",
            "Cart tests passed",
        ] {
            assert!(md.contains(shared), "{shared}");
        }
        for hidden in [
            "Private",
            "Noise",
            "/tmp",
            "codex-session",
            "claude-session",
        ] {
            assert!(!md.contains(hidden), "{hidden}");
        }
        let (checked, _) = rooms
            .process(
                &second,
                "brief".into(),
                Action {
                    action: "check".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(checked["missionBrief"]["next"].as_array().unwrap().len(), 2);
        assert!(!checked.to_string().contains("Private answer for cart 912"));
        drop(rooms);
        fs::remove_file(&path).unwrap();
        let mut restored = Rooms::open(dir.file());
        assert!(restored.0[0].paused);
        assert_eq!(fs::read_to_string(&path).unwrap(), md);
        assert!(restored
            .human(
                &id,
                Action {
                    action: "roadmap".into(),
                    reply_to: restored.0[0].roadmap().map(|e| e.id),
                    text: "Changed while paused".into(),
                    ..Default::default()
                }
            )
            .is_err());
        restored
            .human(
                &id,
                Action {
                    action: "disconnect".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        restored.save();
        assert!(!path.exists());
    }

    #[test]
    fn mission_documents_are_isolated_and_untouched_if_edited_or_linked() {
        let dir = Folder::new();
        let mut rooms = Rooms::open(dir.file());
        let a = paired();
        let mut b = paired();
        b.goal = "Another mission".into();
        let first = mission_path(&dir, &a.id);
        let second = mission_path(&dir, &b.id);
        rooms.0.extend([a, b]);
        rooms.save();
        assert!(fs::read_to_string(&second)
            .unwrap()
            .contains("Another mission"));
        assert!(!fs::read_to_string(&first)
            .unwrap()
            .contains("Another mission"));
        let mut custom = fs::read_to_string(&first).unwrap();
        custom.push_str("My manual notes");
        fs::write(&first, &custom).unwrap();
        fs::remove_file(&second).unwrap();
        symlink(&first, &second).unwrap();
        rooms.0[0].members[1].progress = "Changed".into();
        rooms.save();
        assert!(rooms.storage_warning().is_none());
        assert!(rooms.1.briefs.view(&rooms.0[0], true)["path"].is_null());
        assert!(rooms.1.briefs.view(&rooms.0[1], true)["path"].is_null());
        assert_eq!(fs::read_to_string(&first).unwrap(), custom);
        assert!(second.is_symlink());
        assert!(fs::read_to_string(dir.file()).unwrap().contains("Changed"));
        rooms.0.clear();
        rooms.save();
        assert_eq!(fs::read_to_string(&first).unwrap(), custom);
        assert!(second.is_symlink());
    }

    #[test]
    fn failed_room_save_preserves_the_last_successful_mission_document() {
        let dir = Folder::new();
        let mut rooms = Rooms::open(dir.file());
        let r = paired();
        let path = mission_path(&dir, &r.id);
        rooms.0.push(r);
        rooms.save();
        let original = fs::read(&path).unwrap();
        fs::write(dir.file(), "external").unwrap();
        rooms.0[0].members[0].next = "Unsaved".into();
        rooms.save();
        assert_eq!(rooms.storage_warning(), Some(SAVE_FAILED));
        assert_eq!(fs::read(&path).unwrap(), original);
        drop(rooms);
        assert_eq!(Rooms::open(dir.file()).storage_warning(), Some(LOAD_FAILED));
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn invalid_or_unsupported_files_survive_load_and_later_saves() {
        let dir = Folder::new();
        let path = dir.file();
        let room = json!(paired().saved().unwrap());
        let mut invalid = room.clone();
        invalid["entries"][0]["id"] = json!(u64::MAX);
        for text in [
            "{".to_owned(),
            json!({"version": VERSION + 1, "rooms":[]}).to_string(),
            json!({"version": VERSION, "rooms":[room, room]}).to_string(),
            json!({"version": VERSION, "rooms":[invalid]}).to_string(),
            json!({"version": VERSION, "rooms":[room, {"members":[]}]}).to_string(),
        ] {
            write(&path, text.as_bytes(), true).unwrap();
            let mut rooms = Rooms::open(path.clone());
            assert!(rooms.0.is_empty());
            assert_eq!(rooms.storage_warning(), Some(LOAD_FAILED));
            rooms.0.push(paired());
            rooms.save();
            assert_eq!(rooms.storage_warning(), Some(LOAD_FAILED));
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_FILE + 1)
            .unwrap();
        assert_eq!(
            Rooms::open(path.clone()).storage_warning(),
            Some(LOAD_FAILED)
        );
        assert_eq!(path.metadata().unwrap().len(), MAX_FILE + 1);
    }

    #[test]
    fn links_and_unrelated_temporary_files_are_untouched() {
        let dir = Folder::new();
        let path = dir.file();
        let target = path.with_extension("tmp");
        fs::write(&target, "unrelated").unwrap();
        symlink(&target, &path).unwrap();
        let mut rooms = Rooms::open(path.clone());
        assert_eq!(rooms.storage_warning(), Some(LOAD_FAILED));
        rooms.0.push(paired());
        rooms.save();
        assert!(path.is_symlink());
        fs::remove_file(&path).unwrap();

        let mut rooms = Rooms::open(path.clone());
        rooms.0.push(paired());
        symlink(&target, &path).unwrap();
        rooms.save();
        assert_eq!(rooms.storage_warning(), Some(SAVE_FAILED));
        assert!(path.is_symlink());
        fs::remove_file(&path).unwrap();
        rooms.save();
        assert_eq!(rooms.storage_warning(), None);
        assert_eq!(Rooms::open(path).0.len(), 1);
        assert_eq!(fs::read_to_string(target).unwrap(), "unrelated");
    }

    #[test]
    fn a_failed_save_or_removal_retries_without_overwriting_a_changed_file() {
        let dir = Folder::new();
        let path = dir.file();
        let mut rooms = Rooms::open(path.clone());
        rooms.0.push(paired());
        rooms.save();
        let original = fs::read_to_string(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        rooms.0[0].goal = "Changed goal".into();
        rooms.save();
        assert_eq!(rooms.storage_warning(), Some(SAVE_FAILED));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        rooms.save();
        assert_eq!(rooms.storage_warning(), None);
        let changed = fs::read_to_string(&path).unwrap();
        assert!(changed.contains("Changed goal"));

        fs::write(&path, "different").unwrap();
        rooms.0.clear();
        rooms.save();
        assert_eq!(rooms.storage_warning(), Some(SAVE_FAILED));
        assert_eq!(fs::read_to_string(&path).unwrap(), "different");
        fs::write(&path, changed).unwrap();
        rooms.save();
        assert_eq!(rooms.storage_warning(), None);
        assert!(!path.exists());
    }

    #[test]
    fn startup_discards_only_our_interrupted_saves_even_if_the_store_is_broken() {
        let dir = Folder::new();
        let path = dir.file();
        write(&path, b"{", false).unwrap();
        let (orphan, mut partial) = staging_file(&path).unwrap();
        partial.write_all(b"unfinished room data").unwrap();
        drop(partial);

        // Matching the file name, or even copying the mark, is insufficient.
        let unrelated = path.with_extension(format!("{:032x}.tmp", 123));
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&unrelated)
            .unwrap()
            .write_all(b"unrelated")
            .unwrap();
        let (copied, file) = staging_file(&path).unwrap();
        let old_mark = marker(&copied, &file.metadata().unwrap());
        fs::remove_file(&copied).unwrap();
        let replacement = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&copied)
            .unwrap();
        fsetxattr(
            &replacement,
            TEMP_MARK,
            old_mark.as_bytes(),
            XattrFlags::CREATE,
        )
        .unwrap();
        drop(file);

        let (linked, _) = staging_file(&path).unwrap();
        fs::hard_link(&linked, dir.0.join("keep")).unwrap();
        let (moved, _) = staging_file(&path).unwrap();
        let target = dir.0.join("important");
        fs::rename(&moved, &target).unwrap();
        symlink(&target, &moved).unwrap();
        let (public, _) = staging_file(&path).unwrap();
        fs::set_permissions(&public, fs::Permissions::from_mode(0o644)).unwrap();

        assert_eq!(
            Rooms::open(path.clone()).storage_warning(),
            Some(LOAD_FAILED)
        );
        assert!(!orphan.exists());
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
        assert_eq!(fs::read_to_string(unrelated).unwrap(), "unrelated");
        assert!(copied.exists() && linked.exists() && public.exists());
        assert!(moved.is_symlink() && target.exists());
    }

    #[test]
    fn creating_a_missing_store_cannot_replace_a_file_that_appears_during_save() {
        let dir = Folder::new();
        let path = dir.file();
        write(&path, b"original", false).unwrap();
        assert_eq!(
            write(&path, b"other", false).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
        assert_eq!(fs::read_dir(dir.0.clone()).unwrap().count(), 1);
    }

    #[test]
    fn missing_store_is_recreated_even_without_a_change_before_restart() {
        let dir = Folder::new();
        let path = dir.file();
        let mut rooms = Rooms::open(path.clone());
        rooms.0.push(paired());
        rooms.save();
        let original = fs::read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(rooms.restart_block(), None);
        assert_eq!(fs::read(&path).unwrap(), original);

        fs::remove_file(&path).unwrap();
        rooms.0[0].goal = "Updated after removal".into();
        rooms.save();
        assert_eq!(rooms.storage_warning(), None);
        assert_eq!(Rooms::open(path.clone()).0[0].goal, "Updated after removal");
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);

        fs::remove_file(&path).unwrap();
        rooms.0.clear();
        assert_eq!(rooms.restart_block(), None);
        assert!(!path.exists());
    }

    #[test]
    fn a_changed_file_blocks_restart_until_it_is_restored_or_removed() {
        let dir = Folder::new();
        let path = dir.file();
        let mut rooms = Rooms::open(path.clone());
        rooms.0.push(paired());
        rooms.save();
        fs::write(&path, "external change").unwrap();
        assert_eq!(rooms.restart_block(), Some(SAVE_FAILED));
        assert_eq!(fs::read_to_string(&path).unwrap(), "external change");
        fs::remove_file(&path).unwrap();
        assert_eq!(rooms.restart_block(), None);
        assert_eq!(Rooms::open(path).0.len(), 1);
    }

    #[test]
    fn an_oversized_snapshot_does_not_replace_a_readable_file() {
        let dir = Folder::new();
        let path = dir.file();
        let mut rooms = Rooms::open(path.clone());
        rooms.0.push(paired());
        rooms.save();
        let original = fs::read_to_string(&path).unwrap();
        rooms.0[0].goal = "a".repeat(MAX_FILE as usize);
        rooms.save();
        assert_eq!(rooms.storage_warning(), Some(SAVE_FAILED));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        rooms.0[0].goal = "Smaller".into();
        rooms.save();
        assert_eq!(rooms.storage_warning(), None);
        assert_eq!(Rooms::open(path).0[0].goal, "Smaller");
    }
}
