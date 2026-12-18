// Runs only on the synthetic reader's origin. The ordinary link works without this enhancement.
const start = document.querySelector<HTMLAnchorElement>("main a");
const overlay = document.querySelector("dialog");
if (start && overlay && "BroadcastChannel" in window) {
  start.addEventListener("click", event => {
    const left = Math.round(window.screenX + (window.outerWidth - 480) / 2);
    const top = Math.round(window.screenY + (window.outerHeight - 760) / 2);
    const login = window.open("", "_blank", `popup,width=480,height=760,left=${left},top=${top}`);
    if (!login) return;
    login.opener = null;
    const channel = new BroadcastChannel(crypto.randomUUID());
    const url = new URL(start.href);
    url.searchParams.set("window", channel.name);
    // A notification carries no authority. Render the partner's current session and action again.
    channel.onmessage = () => window.location.reload();
    overlay.onclose = () => channel.close();
    overlay.showModal();
    login.location.replace(url);
    event.preventDefault();
  });
}
