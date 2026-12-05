import { expect, it } from "vite-plus/test";
import { disableKnowledgeImages } from "./markdownPolicy";

it("removes direct and reference images from nested knowledge content before rendering", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "image", url: "https://example.test/tracker", alt: "Diagram" },
          { type: "imageReference", identifier: "remote", alt: "Evidence" },
          {
            type: "link",
            url: "https://example.test",
            children: [{ type: "text", value: "Open source" }],
          },
        ],
      },
    ],
  };
  disableKnowledgeImages()(tree);
  expect(tree.children[0]?.children).toEqual([
    { type: "text", value: "Diagram" },
    { type: "text", value: "Evidence" },
    {
      type: "link",
      url: "https://example.test",
      children: [{ type: "text", value: "Open source" }],
    },
  ]);
});
