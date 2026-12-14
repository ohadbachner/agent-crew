use super::*;
use std::fs;

#[test]
fn nested_editors_resolve_worktrees_and_deleted_files_without_mixing_repositories() {
    let root = std::env::temp_dir().join(format!("agent-crew-{}", rand::random::<u64>()));
    let main = root.join("main");
    let tree = root.join("linked");
    let other = root.join("other");
    fs::create_dir_all(main.join(".git/worktrees/linked")).unwrap();
    fs::create_dir_all(tree.join("src")).unwrap();
    fs::create_dir_all(other.join(".git")).unwrap();
    fs::write(tree.join(".git"), "gitdir: ../main/.git/worktrees/linked\n").unwrap();
    let mut a = Agent {
        cwd: Some(tree.join("src").to_string_lossy().into_owned()),
        children: vec![Agent {
            children: vec![Agent {
                files: vec![
                    "../src/./removed.rs".into(),
                    "../../other/src/file.rs".into(),
                ],
                ..Agent::default()
            }],
            ..Agent::default()
        }],
        ..Agent::default()
    };
    finish(&mut a);
    let editor = &a.children[0].children[0];
    let main_repo = git_roots(main.to_str().unwrap()).unwrap().1;
    assert_eq!(editor.repo.as_deref(), Some(main_repo.as_str()));
    assert_eq!(editor.files[0], "src/removed.rs");
    assert!(editor.files[1].starts_with('/'));
    assert_ne!(git_roots(&editor.files[1]).unwrap().1, main_repo);
    fs::remove_dir_all(root).unwrap();
}
