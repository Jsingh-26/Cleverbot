// From nora-news. Tool results go to the persona, and Nuance ends a conversation when a tool
// result holds a phone number. Web text is untrusted, so every snippet passes
// through here: phone-like digit runs out, length capped. Pattern from
// docs.nuancelabs.ai/use-cases/web-search.
const DASHES = /[\p{Pd}\u2212]/gu;
const DIGIT_RUN = /\+?\(?\d[\d\s().-]{5,}\d/g;
const SPELLED_RUN =
  /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,.-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){6,}\b/gi;
const DATE = /^\(?\d{4}-\d{2}-\d{2}(?!\d)/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

export function withoutPhoneNumbers(text) {
  return String(text ?? "")
    .replace(DASHES, "-")
    .replace(DIGIT_RUN, (run) => {
      const date = run.match(DATE)?.[0] ?? "";
      if (run.slice(date.length).replace(/\D/g, "").length < 7) return run;
      return date ? `${date} [number removed]` : "[number removed]";
    })
    .replace(SPELLED_RUN, "[number removed]")
    .replace(EMAIL, "[email removed]");
}

export function cut(text, max) {
  const kept = Array.from(withoutPhoneNumbers(text)).slice(0, max).join("");
  return withoutPhoneNumbers(kept);
}

export function site(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
