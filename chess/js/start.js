// Starts the app, or says what's in the way. Without this, a browser with WebAssembly switched off shows an empty page.
const show = (title, steps, copy = "") => {
  document.getElementById("stop-title").textContent = title;
  document.getElementById("stop-steps").replaceChildren(...steps.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
  document.getElementById("stop-steps").dataset.count = steps.length;
  const button = document.getElementById("stop-copy");
  button.hidden = !copy;
  button.onclick = async () => {
    try { await navigator.clipboard.writeText(copy); button.textContent = "Copied. Paste it in the address bar"; } catch { button.textContent = copy; }
  };
  document.getElementById("stop-why").hidden = hasWebAssembly();
  document.body.dataset.screen = "stop";
};
document.getElementById("stop-again").addEventListener("click", () => location.reload());

const hasWebAssembly = () => { try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])); } catch { return false; } };

// A page can't switch it on, or even open the browser's settings. It can only say where the switch is.
const explain = () => {
  const { userAgent, maxTouchPoints } = navigator;
  const title = "WebAssembly is switched off";
  if (/iPhone|iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return show(title, ["This is usually Lockdown Mode.", "Open the page menu next to the address, then Website Settings.", "Switch Lockdown Mode off for this site only.", "Come back and tap Try again."]);
  if (/Android/.test(userAgent)) return show(title, ["In Chrome, open Settings, then Site settings.", "Tap JavaScript optimization and security.", "Allow it, or add dariobanfi.com as an exception.", "Come back and tap Try again."]);
  if (/Chrome\//.test(userAgent)) return show(title, ["Open Chrome’s settings at chrome://settings/content/v8", "Next to “Always allowed to use JavaScript optimization”, click Add.", "Enter dariobanfi.com. Other sites stay as they are.", "Come back and click Try again."], "chrome://settings/content/v8");
  return show(title, ["Allow WebAssembly for this site in your browser’s security settings.", "Come back and tap Try again."]);
};

if (!hasWebAssembly()) explain();
else {
  import("./app.js").catch((error) => {
    console.error(error);
    if (document.body.dataset.screen === "loading") show("The page didn’t load completely", ["Check your connection, then tap Try again."]);
  });
}
