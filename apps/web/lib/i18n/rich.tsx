import { Fragment, type ReactNode } from "react";
import { format } from "./format";

type Vars = Record<string, string | number>;

/**
 * A translated sentence with marked parts rendered as elements, so each language keeps its
 * own word order: `rich("Read the <terms>Terms</terms>.", { terms: (c) => <Link …>{c}</Link> })`.
 * Tags can't nest. `{placeholders}` are filled first.
 */
export function rich(
  template: string,
  tags: Record<string, (chunk: string) => ReactNode>,
  vars?: Vars,
): ReactNode {
  const text = vars ? format(template, vars) : template;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) {
    const [whole, tag, chunk] = m as unknown as [string, string, string];
    if (m.index! > last) out.push(text.slice(last, m.index));
    const render = tags[tag];
    out.push(<Fragment key={out.length}>{render ? render(chunk) : chunk}</Fragment>);
    last = m.index! + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The `<tags>` a string uses, sorted (tests compare them across languages). */
export function richTags(template: string): string[] {
  return [...new Set([...template.matchAll(/<(\w+)>/g)].map((m) => m[1]!))].sort();
}
