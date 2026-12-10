import { setTrustedTypesPolicy } from "@solidjs/web";

// Solid clones its compiled JSX templates from HTML strings (innerHTML). The server's CSP for /app allows exactly one
// Trusted Types policy, "solid", and only this file creates it, before the first render. The strings are the
// templates compiled from this app's own JSX; ad text and worker data never become markup (they are inserted as text
// nodes). As a second line, the policy refuses anything that could run script.
const scriptable = /<\s*(script|iframe|object|embed|link|meta|base|form)\b|\son[a-z]+\s*=|javascript:/i;

interface PolicyFactory {
  createPolicy(name: string, rules: { createHTML(html: string): string }): { createHTML(html: string): unknown };
}

export function installTrustedTypes(): void {
  const factory = (globalThis as { trustedTypes?: PolicyFactory }).trustedTypes;
  if (!factory) {
    return; // A browser without Trusted Types assigns plain strings; CSP still limits scripts to this origin.
  }

  setTrustedTypesPolicy(
    factory.createPolicy("solid", {
      createHTML(html) {
        if (scriptable.test(html)) {
          throw new TypeError("Refused markup that could run script.");
        }
        return html;
      },
    }),
  );
}
