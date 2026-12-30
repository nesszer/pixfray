// The broadcaster-only Terms notice above the tabs. It never blocks any control: chat, duels and the overlay keep
// working while it asks the channel's own broadcaster to agree to the current terms version.
import { $, errorText, setStatus, busy } from "../ui.ts";
import { S, post } from "./state.ts";

let agreedVersion = ""; // a stale in-flight load() must not re-open the notice for a version just agreed

export function renderTermsNotice() {
  const notice = $<HTMLElement>("#terms-notice");
  const show = S.admin?.termsNeeded === true && S.admin.termsVersion !== agreedVersion;
  notice.hidden = !show;
  if (!show) setStatus($("#terms-status"), "");
}

export function initTermsNotice() {
  const agree = $<HTMLButtonElement>("#terms-agree");
  agree.addEventListener("click", async () => {
    const version = S.admin?.termsVersion;
    const r = await busy(agree, () => post({ action: "agreeTerms", version: version || "" }));
    if (r.ok) {
      agreedVersion = version || "agreed";
      if (S.admin && S.admin.termsVersion === version) S.admin.termsNeeded = false;
      setStatus($("#terms-status"), "");
      renderTermsNotice();
      return;
    }
    $<HTMLElement>("#terms-notice").hidden = false;
    setStatus($("#terms-status"), errorText(r), "error");
  });
}
