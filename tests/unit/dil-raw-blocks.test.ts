import { describe, expect, it } from "vitest";
import { apiMessageFromNode } from "../../src/api-message";
import { completeConversationFromPayload } from "../../src/conversation";
import { renderMarkdown } from "../../src/markdown";
import { cite, dilNode } from "../fixtures/dil/message";

const comparison = `<box border padding={3}>
  <title size="sm">Encoder comparison</title>
  {#each [{name:"Fast",v:1200},{name:"Small",v:600}] as item}
    <row><text>{item.name}</text><text>{item.v.toLocaleString()} Kbps</text></row>
    <box width={\`\${item.v/1200*100}%\`}/>
  {/each}
  <caption>Vendor example, not an independent test.</caption>
</box>`;

function message(raw: string, fallback: string) {
  const node = dilNode(fallback);
  node.message!.content!.parts = [raw];
  return apiMessageFromNode(node)!;
}

describe("raw DIL blocks", () => {
  it("leaves an escaped numbered heading outside the DSL fence", () => {
    const result = message(
      `## 2. Processing pipeline\n\n${comparison}\n\nAfter`,
      "## 2\\. Processing pipeline\n\nIncomplete\n\nAfter",
    );
    expect(result.markdown).toBe(
      `## 2\\. Processing pipeline\n\n\`\`\`text\n${comparison}\n\`\`\`\n\nAfter`,
    );
  });

  it("keeps the following inline citation and ordinary paragraph outside the DSL fence", () => {
    const result = message(
      `Before\n\n${comparison}\n\nThe \`Engine\` provides the core interface.<Cite ref="turn0search0"/>`,
      `Before\n\nIncomplete\n\nThe \`Engine\` provides the core interface.${cite("turn0search0")}`,
    );
    const output = renderMarkdown("Example", [result], new Set([result.id]));
    expect(output).toContain(
      `\`\`\`text\n${comparison}\n\`\`\`\n\nThe \`Engine\` provides the core interface.[^1]`,
    );
    expect(result.citations).toHaveLength(1);
  });

  it("keeps the preceding linked paragraph and its citation unchanged", () => {
    const url =
      "\uE200url\uE202Vendor docs\uE202https://example.com/docs\uE201";
    const result = message(
      `Before\n\nSource: [Vendor docs](https://example.com/docs).<Cite ref="turn0search0"/>\n\n${comparison}\n\nAfter`,
      `Before\n\nSource: ${url}.${cite("turn0search0")}\n\nIncomplete\n\nAfter`,
    );
    const output = renderMarkdown("Example", [result], new Set([result.id]));
    expect(output).toContain(
      `Source: [Vendor docs](https://example.com/docs).[^1]\n\n\`\`\`text\n${comparison}\n\`\`\`\n\nAfter`,
    );
    expect(output.match(/Source:/gu)).toHaveLength(1);
  });

  it("keeps a grouped inline citation in its paragraph between two DSL blocks", () => {
    const second = "<panel>{total}</panel>";
    const raw = `Start\n\n${comparison}\n\nBoth sources.<Cite refs={["turn0search0","turn0search1"]}/>\n\n${second}\n\nEnd`;
    const fallback = `Start\n\nIncomplete\n\nBoth sources.${cite("turn0search0\uE202turn0search1")}\n\nIncomplete\n\nEnd`;
    const result = message(raw, fallback);
    const output = renderMarkdown("Example", [result], new Set([result.id]));
    expect(output).toContain(
      `\`\`\`text\n${comparison}\n\`\`\`\n\nBoth sources.[^1] [^2]\n\n\`\`\`text\n${second}\n\`\`\``,
    );
    expect(output.match(/Both sources\./gu)).toHaveLength(1);
  });

  it("keeps the complete nested DSL block in place, instead of its incomplete fallback", () => {
    const raw = `Introduction\n\n${comparison}\n\n<Cite ref="turn0search0"/>\n\n## Next\n\nConclusion`;
    const fallback = `Introduction\n\n#### Encoder comparison\n\nVendor example, not an independent test.\n\n${cite("turn0search0")}\n\n## Next\n\nConclusion`;
    const result = message(raw, fallback);
    expect(result.markdown).toContain(
      `Introduction\n\n\`\`\`text\n${comparison}\n\`\`\``,
    );
    expect(result.markdown).not.toContain("#### Encoder comparison");
    expect(
      result.markdown.match(/Vendor example, not an independent test\./gu),
    ).toHaveLength(1);
    expect(result.markdown.indexOf("{/each}")).toBeLessThan(
      result.markdown.indexOf("## Next"),
    );
    const output = renderMarkdown("Example", [result], new Set([result.id]));
    expect(output).toContain("[^1]: [Source A](https://example.com/a)");
    expect(output.indexOf("```\n\n[^1]")).toBeGreaterThan(-1);
  });

  it("keeps multiple raw blocks in source order despite repeated headings", () => {
    const first = `<box>{#each [11,12] as value}<text>{value}</text>{/each}</box>`;
    const second = `<box>{#each [21,22] as value}<text>{value}</text>{/each}</box>`;
    const result = message(
      `## Comparison\n\n${first}\n\nMiddle\n\n## Comparison\n\n${second}\n\nEnd`,
      "## Comparison\n\nMissing first\n\nMiddle\n\n## Comparison\n\nMissing second\n\nEnd",
    );
    expect(result.markdown).toBe(
      `## Comparison\n\n\`\`\`text\n${first}\n\`\`\`\n\nMiddle\n\n## Comparison\n\n\`\`\`text\n${second}\n\`\`\`\n\nEnd`,
    );
  });

  it("supports conditional and interpolated blocks without evaluating their expressions", () => {
    const conditional = `<FuturePanel>{#if enabled}<text>{unsafeCall()}</text>{/if}</FuturePanel>`;
    const interpolation = `<row><text>Value: {total}</text></row>`;
    const result = message(
      `Start\n\n${conditional}\n\nBetween\n\n${interpolation}\n\nEnd`,
      "Start\n\nBetween\n\nEnd",
    );
    expect(result.markdown).toContain(`\`\`\`text\n${conditional}\n\`\`\``);
    expect(result.markdown).toContain(`\`\`\`text\n${interpolation}\n\`\`\``);
    expect(result.markdown).toContain("Between");
  });

  it("handles nested templates and quoted tag characters as one source block", () => {
    const source = `<panel label="a > b">
  {#each [{label:"<not-a-tag>",value:2}] as item}
    {#if item.value > 0}<row>{item.label}</row>{/if}
  {/each}
</panel>`;
    expect(message(source, "Incomplete").markdown).toBe(
      `\`\`\`text\n${source}\n\`\`\``,
    );
  });

  it("keeps adjacent blocks with no shared prose anchor, including standalone templates", () => {
    const first = `{#each [1,2] as item}\n  <row>{item}</row>\n{/each}`;
    const second = "<panel>{count}</panel>";
    const source = `${first}\n\n${second}`;
    expect(message(source, "Incomplete").markdown).toBe(
      `\`\`\`text\n${first}\n\`\`\`\n\n\`\`\`text\n${second}\n\`\`\``,
    );
  });

  it("uses a long enough fence when the DSL contains literal backticks", () => {
    const source =
      '<panel>{#each ["````"] as item}<text>{item}</text>{/each}</panel>';
    expect(message(source, "Incomplete").markdown).toBe(
      `\`\`\`\`\`text\n${source}\n\`\`\`\`\``,
    );
  });

  it("does not mistake fenced or inline code examples for rendered components", () => {
    const source = `Before\n\n~~~text\n${comparison}\n~~~\n\n\`<panel>{value}</panel>\`\n\nAfter`;
    expect(message(source, source).markdown).toBe(source);
  });

  it("retains sources inside a replaced component as footnotes outside the raw code", () => {
    const source = `<panel>{#each [1] as item}<text>{item}</text>{/each}<Cite ref="turn0search0"/></panel>`;
    const result = message(source, `Heading\n\n${cite("turn0search0")}`);
    expect(result.markdown).toContain(source);
    expect(result.citations).toEqual([
      { title: "Source A", url: "https://example.com/a" },
    ]);
  });

  it("does not modify ordinary fallback content when the source has no dynamic component", () => {
    expect(
      message(
        "<box><title>Static title</title>Body</box>",
        "#### Static title\n\nBody",
      ).markdown,
    ).toBe("#### Static title\n\nBody");
  });

  it("exports the same raw block without requiring the message DOM", () => {
    const node = dilNode("Before\n\nMissing values\n\nAfter");
    node.message!.content!.parts = [`Before\n\n${comparison}\n\nAfter`];
    const payload = {
      current_node: "dil-answer",
      mapping: { "dil-answer": { ...node, parent: null } },
    };
    const hints = { visibleMessageIds: ["dil-answer"], visibleTurnIds: [] };
    const mounted = completeConversationFromPayload(
      payload,
      {
        title: "Example",
        messages: [
          {
            id: "dil-answer",
            role: "assistant",
            markdown: "DOM text",
            citations: [],
          },
        ],
      },
      hints,
    );
    const unmounted = completeConversationFromPayload(
      payload,
      { title: "Example", messages: [] },
      hints,
    );
    expect(mounted.messages).toEqual(unmounted.messages);
    expect(unmounted.messages[0]!.markdown).toContain(comparison);
  });
});
