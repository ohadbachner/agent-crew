//! macOS supplies peer credentials. Never accept an executable name or a
//! provider label claimed in the request itself.
use std::fs::{self, DirBuilder, File};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

pub fn bind(path: &Path) -> io::Result<(UnixListener, File)> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    let meta = dir.symlink_metadata()?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // A second instance must not replace a running app's listener.
    let lock = File::open(dir)?;
    lock.try_lock()?;
    if path
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_socket())
    {
        fs::remove_file(path)?;
    }
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok((listener, lock))
}

pub fn parent() -> i32 {
    unsafe { libc::getppid() }
}

// A provider may dismiss a prompt and close the hook's output pipe while
// keeping the session alive. Drop our request as soon as the reader goes away.
pub fn answer_ready(socket: &UnixStream) -> io::Result<bool> {
    let mut fds = [
        libc::pollfd {
            fd: socket.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
        libc::pollfd {
            fd: libc::STDOUT_FILENO,
            events: 0,
            revents: 0,
        },
    ];
    if unsafe { libc::poll(fds.as_mut_ptr(), 2, 250) } < 0 {
        return Err(io::Error::last_os_error());
    }
    if fds[1].revents != 0 {
        return Err(io::ErrorKind::BrokenPipe.into());
    }
    Ok(fds[0].revents != 0)
}

pub fn connected(socket: &UnixStream) -> bool {
    let mut fd = libc::pollfd {
        fd: socket.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // An idle helper sends no data until the app answers. Readability now
    // means an EOF, an invalid second request, or a transport error.
    unsafe { libc::poll(&mut fd, 1, 0) == 0 }
}

#[cfg(target_os = "macos")]
pub(crate) fn executable(pid: i32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut bytes = [0u8; 4096];
    let len = unsafe { libc::proc_pidpath(pid, bytes.as_mut_ptr().cast(), bytes.len() as u32) };
    if len <= 0 {
        return None;
    }
    Path::new(std::ffi::OsStr::from_bytes(&bytes[..len as usize]))
        .canonicalize()
        .ok()
}

#[cfg(target_os = "macos")]
pub(crate) fn peer_pid(socket: &UnixStream) -> Option<i32> {
    let mut pid: i32 = 0;
    let mut len = size_of_val(&pid) as libc::socklen_t;
    let (mut uid, mut gid) = (0, 0);
    let fd = socket.as_raw_fd();
    // Each output buffer matches its declared OS type and size.
    unsafe {
        if libc::getpeereid(fd, &mut uid, &mut gid) != 0
            || uid != libc::geteuid()
            || libc::getsockopt(
                fd,
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                (&mut pid as *mut i32).cast(),
                &mut len,
            ) != 0
        {
            return None;
        }
    }
    (pid > 1).then_some(pid)
}

#[cfg(target_os = "macos")]
pub(crate) fn app_pid(socket: &UnixStream) -> Option<i32> {
    let pid = peer_pid(socket)?;
    let here = std::env::current_exe().ok()?.canonicalize().ok()?;
    (pid > 1 && executable(pid)? == here).then_some(pid)
}

#[cfg(target_os = "macos")]
pub fn same_app(socket: &UnixStream) -> bool {
    app_pid(socket).is_some()
}

// Desktop apps ship versioned copies outside the CLI installation roots.
// Verify the actual parent process with the vendor's designated requirement.
// A filename, bundle path or a team signature alone is never enough here.
#[cfg(target_os = "macos")]
fn signed_provider(pid: i32, path: &Path) -> Option<&'static str> {
    let (provider, identifier, team) = match path.file_name()?.to_str()? {
        // The vendor-signed standalone CLI resolves to claude/versions/<version>.
        "claude" => ("claude", "com.anthropic.claude-code", "Q6L2SF6YDW"),
        _ if path.parent()?.ends_with("claude/versions") => {
            ("claude", "com.anthropic.claude-code", "Q6L2SF6YDW")
        }
        "codex" => ("codex", "codex", "2DC432GLL2"),
        _ => return None,
    };
    let requirement = format!(
        r#"identifier "{identifier}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "{team}""#
    );
    valid_code(pid, &requirement).then_some(provider)
}

#[cfg(target_os = "macos")]
pub(crate) fn signed_parent(pid: i32) -> Option<&'static str> {
    signed_provider(pid, &executable(pid)?)
}

#[cfg(target_os = "macos")]
pub(crate) fn valid_code(pid: i32, requirement: &str) -> bool {
    use security_framework::os::macos::code_signing::{
        Flags, GuestAttributes, SecCode, SecRequirement,
    };
    let Ok(requirement) = requirement.parse::<SecRequirement>() else {
        return false;
    };
    let mut guest = GuestAttributes::new();
    guest.set_pid(pid);
    SecCode::copy_guest_with_attribues(None, &guest, Flags::NONE)
        .is_ok_and(|code| code.check_validity(Flags::NONE, &requirement).is_ok())
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn a_matching_filename_cannot_authorize_a_different_process() {
    for name in ["codex", "claude"] {
        assert_eq!(
            signed_provider(std::process::id() as i32, Path::new(name)),
            None
        );
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn process_info(pid: i32) -> Option<libc::proc_bsdinfo> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of_val(&info) as i32;
    // Only inspect a complete record for the OS-identified helper process.
    unsafe {
        if libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        ) != size
        {
            return None;
        }
        Some(info.assume_init())
    }
}

#[cfg(target_os = "macos")]
pub fn provider_process(socket: &UnixStream) -> Option<(&'static str, i32, i32)> {
    let pid = app_pid(socket)?;
    let parent = process_info(pid)?.pbi_ppid as i32;
    let path = executable(parent)?;
    let roots = [
        dirs::home_dir()?.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    ["claude", "codex"]
        .into_iter()
        .find(|name| {
            roots.iter().any(|dir| {
                dir.join(name)
                    .canonicalize()
                    .is_ok_and(|target| target == path)
            })
        })
        .or_else(|| signed_provider(parent, &path))
        .map(|provider| (provider, parent, pid))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn app_pid(_: &UnixStream) -> Option<i32> {
    None
}

pub(crate) fn helper_running(pid: i32) -> bool {
    #[cfg(target_os = "macos")]
    {
        pid > 1
            && executable(pid).is_some_and(|path| {
                std::env::current_exe()
                    .and_then(|p| p.canonicalize())
                    .is_ok_and(|p| p == path)
            })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pid;
        false
    }
}

#[cfg(not(target_os = "macos"))]
pub fn same_app(_: &UnixStream) -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
pub fn provider_process(_: &UnixStream) -> Option<(&'static str, i32, i32)> {
    None
}

pub fn provider(socket: &UnixStream) -> Option<&'static str> {
    provider_process(socket).map(|(name, _, _)| name)
}

pub(crate) fn claude_inbox(socket: &UnixStream, pid: u32) -> bool {
    #[cfg(target_os = "macos")]
    {
        let pid = pid as i32;
        peer_pid(socket) == Some(pid)
            && executable(pid).and_then(|path| signed_provider(pid, &path)) == Some("claude")
    }
    #[cfg(not(target_os = "macos"))]
    false
}
