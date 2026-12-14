import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";
import Mini from "./Mini";

const isMini = new URLSearchParams(location.search).has("mini");
if (isMini) document.documentElement.classList.add("is-mini");

// Follow the Mac's light/dark setting; AffectUI components read the .dark class.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
applyTheme();
dark.addEventListener("change", applyTheme);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isMini ? <Mini /> : <App />}
  </StrictMode>,
);
