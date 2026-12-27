#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|s| s == "--grok-bot") {
        match agent_crew_lib::bot_command(&args[2..]) {
            Ok(result) => println!("{result}"),
            Err(message) => { eprintln!("{message}"); std::process::exit(1); }
        }
        return;
    }
    if args.get(1).is_some_and(|s| s == "--mission-link") {
        if let Some(app) = args.get(2) {
            let _ = agent_crew_lib::mission_link(app);
        }
        return;
    }
    if args.get(1).is_some_and(|s| s == "--mission-mcp") {
        let _ = agent_crew_lib::mission_mcp();
        return;
    }
    #[cfg(debug_assertions)]
    if args.get(1).is_some_and(|s| s == "--mission-test-host") {
        agent_crew_lib::fixture_host().expect("isolated fixture socket");
        return;
    }
    if args.get(1).is_some_and(|s| s == "--permission-hook") {
        agent_crew_lib::permission_hook();
        return;
    }
    if args.get(1).map(|s| s == "--dump").unwrap_or(false) {
        let hours = args.get(2).and_then(|h| h.parse().ok()).unwrap_or(24);
        agent_crew_lib::dump(hours);
        return;
    }
    if args.get(1).map(|s| s == "--linear-test").unwrap_or(false) {
        agent_crew_lib::linear_test();
        return;
    }
    agent_crew_lib::run()
}
