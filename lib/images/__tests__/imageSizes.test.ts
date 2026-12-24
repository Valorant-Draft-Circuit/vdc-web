import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The server resizes images on demand, and resizing shares a small worker pool
// with session checks. An image that claims to be thousands of pixels wide, or
// never says how big it is, gets resized at up to 3840px and holds everyone up.
const IMAGE_COMPONENTS = ["Image", "ImageWithFallback"];
const MAX_WIDTH_WITHOUT_SIZES = 250;
// Next serves SVGs as they are, so their declared size costs nothing.
const SVG_SRC = /^\{?["'][^"']*\.svg["']\}?$/;

const ROOT = process.cwd();

function tsxFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => join(ROOT, dir, file));
}

function resizedImages(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const images: { where: string; problem: string | null }[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isJsxSelfClosingElement(node) &&
      IMAGE_COMPONENTS.includes(node.tagName.getText(source))
    ) {
      const attributes = new Map(
        node.attributes.properties
          .filter(ts.isJsxAttribute)
          .map((attribute) => [
            attribute.name.getText(source),
            attribute.initializer?.getText(source) ?? "",
          ]),
      );
      if (!SVG_SRC.test(attributes.get("src") ?? "")) {
        const line =
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const width = Number(attributes.get("width")?.replace(/[{}]/g, ""));
        let problem: string | null = null;
        if (!attributes.has("sizes")) {
          if (attributes.has("fill")) problem = "fill without sizes";
          else if (width > MAX_WIDTH_WITHOUT_SIZES)
            problem = `width ${width} without sizes`;
        }
        images.push({ where: `${relative(ROOT, file)}:${line}`, problem });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return images;
}

describe("images the server resizes", () => {
  const images = [...tsxFiles("app"), ...tsxFiles("components")].flatMap(
    resizedImages,
  );

  it("are found in the code", () => {
    expect(images.length).toBeGreaterThan(50);
  });

  it("say how big they are shown", () => {
    expect(
      images
        .filter(({ problem }) => problem)
        .map(({ where, problem }) => `${where} ${problem}`),
    ).toEqual([]);
  });
});
