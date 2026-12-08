interface Range {
  start: number;
  end: number;
}

// Read boundaries only: quoted strings and balanced braces can contain ">"
// or markup-looking text. No DSL expression is evaluated.
function delimiterEnd(
  source: string,
  start: number,
  delimiter: "}" | ">",
): number {
  let braces = 0;
  let quote = "";
  for (let index = start; index < source.length; index++) {
    const character = source[index]!;
    if (quote) {
      if (character === "\\") index++;
      else if (character === quote) quote = "";
      continue;
    }
    if (["'", '"', "`"].includes(character)) quote = character;
    else if (character === "{") braces++;
    else if (character === "}") {
      braces--;
      if (delimiter === "}" && braces === 0) return index + 1;
    } else if (character === delimiter && braces === 0) return index + 1;
  }
  return source.length;
}

function codeEnd(
  source: string,
  start: number,
  insideComponent: boolean,
): number | undefined {
  const run = source.slice(start).match(/^(?:`+|~{3,})/u)?.[0];
  if (!run) return undefined;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  if (run.length >= 3 && /^ {0,3}$/u.test(source.slice(lineStart, start))) {
    const closing = new RegExp(
      `^ {0,3}${run[0]}{${run.length},}[ \\t]*(?:\\n|$)`,
      "gm",
    );
    const newline = source.indexOf("\n", start);
    if (newline < 0) return source.length;
    closing.lastIndex = newline + 1;
    return closing.exec(source) ? closing.lastIndex : source.length;
  }
  if (insideComponent || run[0] !== "`") return undefined;
  const escapes = source.slice(0, start).match(/\\+$/u)?.[0].length ?? 0;
  if (escapes % 2 !== 0) return start + run.length;
  const rest = source.slice(start + run.length).split(/\n[ \t]*\n/u)[0]!;
  const closing = [...rest.matchAll(/`+/gu)].find(
    (match) => match[0].length === run.length,
  );
  return closing
    ? start + run.length + closing.index + run.length
    : start + run.length;
}

function dynamicBlocks(source: string): Range[] {
  const tags: Array<{ name: string; start: number; dynamic: boolean }> = [];
  const templates: Array<{ name: string; start: number }> = [];
  const ranges: Range[] = [];
  for (let index = 0; index < source.length; ) {
    if (source[index] === "`" || source[index] === "~") {
      const end = codeEnd(
        source,
        index,
        tags.length > 0 || templates.length > 0,
      );
      if (end !== undefined) {
        index = end;
        continue;
      }
    }
    if (source[index] === "<") {
      const head = source
        .slice(index)
        .match(/^<\/?([A-Za-z][\w.-]*)(?=[\s/>])/u);
      if (head) {
        const end = delimiterEnd(source, index, ">");
        const tag = source.slice(index, end);
        if (tag.startsWith("</")) {
          const opened = tags.at(-1);
          if (opened && opened.name === head[1]) {
            tags.pop();
            if (!tags.length && opened.dynamic)
              ranges.push({ start: opened.start, end });
          }
        } else if (!tag.endsWith("/>")) {
          tags.push({ name: head[1]!, start: index, dynamic: false });
        }
        index = end;
        continue;
      }
    }
    if (
      source[index] === "{" &&
      (tags.length || templates.length || source[index + 1] === "#")
    ) {
      const end = delimiterEnd(source, index, "}");
      const expression = source.slice(index + 1, end - 1);
      if (tags.length) tags[0]!.dynamic = true;
      const opening = expression.match(/^#([\w-]+)\b/u);
      const closing = expression.match(/^\/([\w-]+)\s*$/u);
      if (opening) templates.push({ name: opening[1]!, start: index });
      else if (closing && templates.at(-1)?.name === closing[1]) {
        const opened = templates.pop()!;
        ranges.push({ start: opened.start, end });
      }
      index = end;
      continue;
    }
    index++;
  }
  const blocks: Range[] = [];
  for (const range of ranges.sort(
    (a, b) => a.start - b.start || b.end - a.end,
  )) {
    if (!blocks.length || range.start >= blocks.at(-1)!.end) blocks.push(range);
  }
  return blocks;
}

interface Anchor {
  source: Range;
  markdown: Range;
}

// Compare known API serialization differences without changing the exported
// Markdown: escaped punctuation, inline sources and explicit URL markers.
function anchorText(value: string): string {
  return value
    .replace(
      /<Cite\s+ref\s*=\s*(["'])([^"']+)\1\s*\/>/gu,
      (_match, _quote: string, ref: string) => `\uE200cite\uE202${ref}\uE201`,
    )
    .replace(
      /<Cite\s+refs\s*=\s*\{(\[[^\]]*\])\}\s*\/>/gu,
      (_match, refs: string) =>
        `\uE200cite\uE202${(JSON.parse(refs) as string[]).join("\uE202")}\uE201`,
    )
    .replace(
      /\uE200url\uE202([^\uE202]*)\uE202([^\uE201]*)\uE201/gu,
      (_match, title: string, url: string) => `[${title}](${url})`,
    )
    .replace(/\\([\p{P}\p{S}])/gu, "$1")
    .trim();
}

function sharedAnchors(
  source: string,
  markdown: string,
  blocks: Range[],
): Anchor[] {
  const anchors: Anchor[] = [
    { source: { start: 0, end: 0 }, markdown: { start: 0, end: 0 } },
  ];
  const markdownLines = [...markdown.matchAll(/[^\n]+/gu)].map((line) => ({
    range: { start: line.index, end: line.index + line[0].length },
    text: anchorText(line[0]),
  }));
  let cursor = 0;
  for (const line of source.matchAll(/[^\n]+/gu)) {
    const start = line.index;
    const end = start + line[0].length;
    if (blocks.some((block) => start < block.end && end > block.start))
      continue;
    const text = anchorText(line[0]);
    if (!text) continue;
    const position = markdownLines.findIndex(
      (line, index) => index >= cursor && line.text === text,
    );
    if (position < 0) continue;
    cursor = position + 1;
    anchors.push({
      source: { start, end },
      markdown: markdownLines[position]!.range,
    });
  }
  anchors.push({
    source: { start: source.length, end: source.length },
    markdown: { start: markdown.length, end: markdown.length },
  });
  return anchors;
}

export function preserveRawDslBlocks(markdown: string, source: string): string {
  const blocks = dynamicBlocks(source);
  if (!blocks.length) return markdown;
  const anchors = sharedAnchors(source, markdown, blocks);
  const replacements = new Map<number, { end: number; blocks: Range[] }>();
  for (const block of blocks) {
    const next = anchors.findIndex(
      (anchor) => anchor.source.start >= block.end,
    );
    const before = anchors[next - 1]!;
    const after = anchors[next]!;
    const replacement = replacements.get(before.markdown.end);
    if (replacement) replacement.blocks.push(block);
    else
      replacements.set(before.markdown.end, {
        end: after.markdown.start,
        blocks: [block],
      });
  }
  for (const [start, replacement] of [...replacements].sort(
    ([a], [b]) => b - a,
  )) {
    // Anchors locate the old fallback section, but never define the DSL
    // source range. Each fence contains only the actual component block.
    const rawBlocks = replacement.blocks.map((block) => {
      const raw = source.slice(block.start, block.end);
      const fence = "`".repeat(
        Math.max(
          3,
          ...[...raw.matchAll(/`+/gu)].map((run) => run[0].length + 1),
        ),
      );
      return `${fence}text\n${raw}\n${fence}`;
    });
    const removed = markdown.slice(start, replacement.end);
    const sources =
      removed.match(/\uE200(?:cite|filecite)\uE202[^\uE201]*\uE201/gu) ?? [];
    const text = [...rawBlocks, ...sources].join("\n\n");
    markdown =
      markdown.slice(0, start) +
      `\n\n${text}\n\n` +
      markdown.slice(replacement.end);
  }
  return markdown;
}
