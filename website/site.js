const toggle = document.querySelector(".toggle");
const header = document.querySelector("header");

function measure(event, properties = {}) {
  window.dispatchEvent(new CustomEvent("crew:website", { detail: { event, ...properties } }));
}

const privacy = document.querySelector("#privacy");
function revealPrivacy() {
  if (location.hash === "#privacy") privacy.open = true;
}
window.addEventListener("hashchange", revealPrivacy);
document.querySelector('footer a[href="#privacy"]').addEventListener("click", () => { privacy.open = true; });
revealPrivacy();

function setMenu(open) {
  toggle.setAttribute("aria-expanded", String(open));
}

const menuLinks = [...header.querySelectorAll("nav a")];
toggle.addEventListener("click", event => {
  const opening = toggle.getAttribute("aria-expanded") === "false";
  setMenu(opening);
  if (opening && event.detail === 0) menuLinks[0].focus();
});
header.addEventListener("keydown", event => {
  if (toggle.getAttribute("aria-expanded") !== "true") return;
  const index = menuLinks.indexOf(event.target);
  if (index < 0 || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  menuLinks[(index + step + menuLinks.length) % menuLinks.length].focus();
});
document.addEventListener("click", event => {
  if (!toggle.contains(event.target)) setMenu(false);
});
header.addEventListener("focusout", event => {
  if (event.relatedTarget && !header.contains(event.relatedTarget)) setMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    toggle.focus();
  }
});

const download = document.querySelector("#download");
for (const link of document.querySelectorAll("[data-download]")) {
  link.setAttribute("aria-haspopup", "dialog");
  link.addEventListener("click", event => {
    event.preventDefault();
    download.showModal();
    measure("download_options_opened");
  });
}
for (const link of download.querySelectorAll("[data-architecture]")) {
  link.addEventListener("click", () => measure("download_clicked", { architecture: link.dataset.architecture }));
}
for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".dismiss").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
}

const screenButton = document.querySelector(".screen");
const screenshot = screenButton.querySelector("img");
const viewer = document.querySelector("#viewer");
const viewport = viewer.querySelector(".viewport");
const views = document.querySelectorAll("[data-view]");
const caption = document.querySelector("#caption");

function selectView(view) {
  for (const button of views) button.setAttribute("aria-pressed", String(button === view));
  screenshot.src = "./assets/" + view.dataset.view + ".webp";
  screenshot.alt = "Agent Crew " + view.textContent + " with sample sessions";
  screenButton.setAttribute("aria-label", "Enlarge the " + view.textContent + " screenshot");
  caption.textContent = view.dataset.caption;
  measure("tour_view_selected", { view: view.dataset.view });
}

for (const view of views) view.addEventListener("click", () => selectView(view));

screenButton.addEventListener("click", () => {
  viewport.replaceChildren(screenshot.cloneNode());
  viewer.showModal();
  viewport.scrollTo(0, 0);
});

const methods = document.querySelectorAll("[data-method]");
const commands = document.querySelectorAll(".shell pre");
const copy = document.querySelector("#copy");
const hint = document.querySelector(".hint");
const defaultHint = hint.textContent;
let activeMethod = 0;
let resetTimer;

function selectMethod(index) {
  clearTimeout(resetTimer);
  activeMethod = index;
  methods.forEach((method, i) => method.setAttribute("aria-pressed", String(i === index)));
  commands.forEach((command, i) => { command.hidden = i !== index; });
  const name = methods[index].dataset.method;
  copy.classList.remove("copied");
  copy.setAttribute("aria-label", "Copy " + name + " install command");
  hint.textContent = index === 0 ? defaultHint :
    "Use Node.js 20+ with " + (name === "Yarn" ? "Yarn 4" : name) + ". Append --user to install in ~/Applications.";
}

methods.forEach((method, index) => method.addEventListener("click", () => {
  selectMethod(index);
  measure("install_method_selected", { method: method.dataset.method });
}));
selectMethod(0);

copy.addEventListener("click", async () => {
  clearTimeout(resetTimer);
  const index = activeMethod;
  const command = commands[index];
  try {
    await navigator.clipboard.writeText(command.textContent);
    measure("install_command_copied", { method: methods[index].dataset.method });
    if (index !== activeMethod) return;
    copy.classList.add("copied");
    hint.textContent = "Copied. Paste into Terminal to install Agent Crew.";
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => selectMethod(index), 3500);
  } catch {
    if (index !== activeMethod) return;
    copy.classList.remove("copied");
    window.getSelection()?.selectAllChildren(command);
    hint.textContent = "Text selected. Press ⌘C or choose Copy to copy the command.";
  }
});
