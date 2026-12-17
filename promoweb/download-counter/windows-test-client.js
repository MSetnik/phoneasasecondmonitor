(async function () {
  const key = location.hash.slice(1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return;
  history.replaceState(null, "", location.pathname);
  const heading = document.querySelector("h1");
  const status = document.querySelector('[role="status"]');
  try {
    const access = await fetch(location.pathname, {
      method: "POST", headers: { Authorization: "Bearer " + key }, cache: "no-store"
    });
    if (access.status === 404) return;
    if (!access.ok) throw new Error();
    document.title = heading.textContent = "Windows test build";
    status.textContent = "Downloading the installer…";
    const { url, token } = await access.json();
    const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error();
    const link = document.querySelector("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "Phone-as-a-Second-Monitor-Windows-x64-Setup.exe";
    link.hidden = false;
    link.click();
    status.textContent = "If the download did not start, use the link below.";
  } catch {
    status.textContent = "Download unavailable. Open your original private link to try again.";
  }
}());
