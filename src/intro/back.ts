// A viewer who picked a channel before goes straight back to it: the "Pick your fighter" links become "Back to <channel>"
// (the fighter page remembers the channel in this browser). Kept apart from main.ts so the links change before the 3D scene loads.
let channel = "";
try {
  channel = localStorage.getItem("pixfray:channel") || "";
} catch {}
if (/^[a-z0-9_]{1,25}$/.test(channel)) {
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-pick]")) {
    a.href = "/?channel=" + channel;
    a.textContent = "Back to " + channel;
  }
}

// The video poster sits below the fold: load it only once the video is within about a screen, so it never competes with the first frame.
const video = document.querySelector<HTMLVideoElement>("video.home-video[data-poster]"),
  poster = video?.dataset.poster;
if (video && poster) {
  const watch = new IntersectionObserver(
    (all) => {
      if (!all.some((e) => e.isIntersecting)) return;
      video.poster = poster;
      watch.disconnect();
    },
    { rootMargin: "100% 0px" },
  );
  watch.observe(video);
}
