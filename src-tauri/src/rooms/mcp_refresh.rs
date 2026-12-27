//! A client keeps its stdio server alive across app updates. macOS reports
//! the renamed or deleted executable to the socket host. Refresh the helper,
//! never the host's peer checks, before consuming the next MCP request.
use std::{
    fs::{self, Metadata},
    io,
    os::unix::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::Command,
};

#[derive(PartialEq, Eq)]
enum Publisher {
    Local,
    Developer(String),
}

impl Publisher {
    fn read(path: &Path) -> Option<Self> {
        let out = Command::new("/usr/bin/codesign")
            .args(["-d", "--verbose=2"])
            .arg(path)
            .output()
            .ok()?;
        let info = std::str::from_utf8(&out.stderr).ok()?;
        if !out.status.success() || !info.lines().any(|l| l == "Identifier=com.sizo.agentcrew") {
            return None;
        }
        if info.lines().any(|l| l == "Signature=adhoc") {
            return Some(Self::Local);
        }
        let team = info
            .lines()
            .find_map(|l| l.strip_prefix("TeamIdentifier="))?;
        (team.len() == 10 && team.bytes().all(|c| c.is_ascii_alphanumeric()))
            .then(|| Self::Developer(team.into()))
    }

    fn accepts(&self, path: &Path) -> bool {
        let mut requirement = r#"identifier "com.sizo.agentcrew""#.to_owned();
        if let Self::Developer(team) = self {
            requirement.push_str(&format!(
                r#" and anchor apple generic and certificate leaf[subject.OU] = "{team}""#
            ));
        }
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict"])
            .arg(format!("-R={requirement}"))
            .arg(path)
            .output()
            .is_ok_and(|o| o.status.success())
    }
}

pub(super) struct Installation {
    path: PathBuf,
    original: Metadata,
    publisher: Publisher,
}

impl Installation {
    pub fn capture() -> Option<Self> {
        // Remember the original destination while it is still installed.
        // Never take a path, argument or environment override from a request.
        let path = std::env::current_exe().ok()?.canonicalize().ok()?;
        let original = fs::metadata(&path).ok()?;
        let publisher = Publisher::read(&path)?;
        Some(Self {
            path,
            original,
            publisher,
        })
    }

    pub fn refresh(&self, listed: Option<&str>) -> io::Result<()> {
        let current = fs::symlink_metadata(&self.path)?;
        if same_file(&self.original, &current) {
            return Ok(());
        }
        // A local ad hoc signature is an integrity check, not proof of
        // authorship. Also pin the install location, owner and signing mode.
        if !current.is_file()
            || current.uid() != self.original.uid()
            || current.mode() & 0o6022 != 0
            || self.path.canonicalize()? != self.path
            || Publisher::read(&self.path).as_ref() != Some(&self.publisher)
            || !self.publisher.accepts(&self.path)
            || !same_file(&current, &fs::symlink_metadata(&self.path)?)
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        // exec preserves the client's pipes, PID, parent and session. No
        // pending request is passed in arguments or replayed after a write.
        let mut next = Command::new(&self.path);
        next.arg("--mission-mcp");
        if let Some(revision) = listed {
            next.args(["--listed-revision", revision]);
        }
        Err(next.exec())
    }
}

fn same_file(a: &Metadata, b: &Metadata) -> bool {
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

pub(super) fn wait_for_input(fd: i32) -> io::Result<bool> {
    let mut event = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        // SAFETY: one initialized pollfd, borrowed for the duration of poll.
        if unsafe { libc::poll(&mut event, 1, -1) } >= 0 {
            return Ok(event.revents & libc::POLLIN != 0);
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err);
        }
    }
}
