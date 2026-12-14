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
fn executable(pid: i32) -> Option<PathBuf> {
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
fn app_pid(socket: &UnixStream) -> Option<i32> {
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
    let here = std::env::current_exe().ok()?.canonicalize().ok()?;
    (pid > 1 && executable(pid)? == here).then_some(pid)
}

#[cfg(target_os = "macos")]
pub fn same_app(socket: &UnixStream) -> bool {
    app_pid(socket).is_some()
}

#[cfg(target_os = "macos")]
pub fn provider(socket: &UnixStream) -> Option<&'static str> {
    let pid = app_pid(socket)?;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of_val(&info) as i32;
    // Only inspect a complete record for the OS-identified helper process.
    let parent = unsafe {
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
        info.assume_init().pbi_ppid as i32
    };
    let path = executable(parent)?;
    let roots = [
        dirs::home_dir()?.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    ["claude", "codex"].into_iter().find(|name| {
        roots.iter().any(|dir| {
            dir.join(name)
                .canonicalize()
                .is_ok_and(|target| target == path)
        })
    })
}

#[cfg(not(target_os = "macos"))]
pub fn same_app(_: &UnixStream) -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
pub fn provider(_: &UnixStream) -> Option<&'static str> {
    None
}
