const paths: Record<string, string> = {
  Canvas: "M3 3h7v6H3zM14 15h7v6h-7zM6 9v6a3 3 0 0 0 3 3h5M14 6h7M18 3l3 3-3 3",
  Roadmap: "M4 4v16M8 5h7m-4 7h10M8 19h7",
  Inbox: "M3 14 6 4h12l3 10v6H3zM3 14h5l2 3h4l2-3h5",
  Runs: "M2 12h5l3-9 4 18 3-9h5",
  Insights: "M4 20V9m5 11V4m6 16v-7m5 7V7",
  Apps: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7",
  Panel: "M3 4h18v16H3zM15 4v16M18 8h.2M18 12h.2",
  Settings: "M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z",
  Missions: "M4 5h16v15H4zM8 3v4m8-4v4M4 10h16m-12 5 2 2 5-5",
  Crew: "M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM3 21a8 6 0 0 1 16 0M18 5q5 2 1 7m1 4 2 4",
  Chat: "M4 4h16v13H9l-5 4zM8 9h8m-8 4h5",
  Activity: "M4 5h.3M9 5h11M4 12h.3M9 12h11M4 19h.3M9 19h11",
  Graph: "M12 9v3m-7 4v-4h14v4m-10-13h6v6H9zM2 16h6v5H2zM16 16h6v5h-6z",
  plus: "M5 12h14M12 5v14",
  x: "m6 6 12 12M18 6 6 18",
  next: "m9 6 6 6-6 6",
  back: "M4 12h16M10 6l-6 6 6 6",
  up: "m6 11 6-6 6 6M12 5v15",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  ok: "m4 13 5 5L20 6",
  pause: "M8 5v14M16 5v14",
  play: "M6 4v16l13-8z",
  grid: "M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
  hand: "M12 4v11m-4-3 4 4 4-4M4 16v4h16v-4",
  edit: "m4 15 11-11 5 5-11 11H4zM13 6l5 5",
  tool: "m9 6-6 6 6 6m6-12 6 6-6 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  code: "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16",
  link: "m10 13 4-4m-6 2-3 3a4 4 0 0 0 6 6l3-3M10 7l3-3a4 4 0 0 1 6 6l-3 3",
  warn: "M12 3 2 20h20zM12 9v4m0 3v.3",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-12 14a8 7 0 0 1 16 0",
  grip: "M9 6h.1M15 6h.1M9 12h.1M15 12h.1M9 18h.1M15 18h.1",
  spark: "m12 3 2.8 6.2L21 12l-6.2 2.8L12 21l-2.8-6.2L3 12l6.2-2.8z",
  restart: "M4 11a8 8 0 1 1 1 6M4 5v6h6",
  bell: "M4 17h16l-2-4V9a6 6 0 1 0-12 0v4zM10 20q2 2 4 0",
};
Object.assign(paths, {
  Home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
  Crews: paths.Crew,
  Files: "M6 3h8l5 5v13H6zM14 3v6h5M9 13h7m-7 4h5",
  Decisions: "M12 3 4 6v6c0 4 5 8 8 9 3-1 8-5 8-9V6zM8 12l3 3 5-6",
  down: "m6 9 6 6 6-6",
  left: "M3 4h18v16H3zM9 4v16",
  minus: "M5 12h14",
});

export function CrewIcon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
