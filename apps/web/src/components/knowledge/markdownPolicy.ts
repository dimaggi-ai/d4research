/** Knowledge content must not trigger image requests while a reader reviews it. */
export function disableKnowledgeImages() {
  return (tree: unknown) => {
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const value = node as Record<string, unknown>;
      if (!Array.isArray(value.children)) return;
      value.children = value.children.map((child: unknown) => {
        if (child && typeof child === "object") {
          const item = child as Record<string, unknown>;
          if (item.type === "image" || item.type === "imageReference") {
            return { type: "text", value: typeof item.alt === "string" ? item.alt : "" };
          }
        }
        visit(child);
        return child;
      });
    };
    visit(tree);
  };
}

export const KNOWLEDGE_REMARK_PLUGINS = [disableKnowledgeImages];
