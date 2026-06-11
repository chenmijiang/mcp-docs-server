import { readFile, readdir } from "node:fs/promises";
import { join, basename } from "node:path";

// 一条搜索命中：结构化输出用，便于宿主/客户端机器消费，而不是只给一坨字符串
export interface DocHit {
  file: string;
  snippet: string;
}

// 列出 docs 目录下所有 Markdown 文件名（纯函数，无副作用扩散）
export async function listMarkdown(docsDir: string): Promise<string[]> {
  const entries = await readdir(docsDir);
  return entries.filter((name) => name.endsWith(".md")).sort();
}

// 安全读取：basename 去掉任何路径成分，杜绝 ../ 路径穿越；再加 .md 白名单。
// 这是纯函数边界上的安全闸门——永远不信任调用方（尤其是模型）传入的文件名。
export async function readMarkdown(
  docsDir: string,
  filename: string,
): Promise<string> {
  const safeName = basename(filename);
  if (!safeName.endsWith(".md")) {
    throw new Error(`只允许读取 .md 文件：${filename}`);
  }
  return readFile(join(docsDir, safeName), "utf8");
}

// 纯检索逻辑：抽出来既便于复用，也便于单测——只关心「给定目录与关键词，命中什么」。
export async function searchDocs(
  docsDir: string,
  keyword: string,
): Promise<DocHit[]> {
  const files = await listMarkdown(docsDir);
  const hits: DocHit[] = [];
  const needle = keyword.toLowerCase();
  for (const file of files) {
    const text = await readMarkdown(docsDir, file);
    const idx = text.toLowerCase().indexOf(needle);
    if (idx !== -1) {
      // 截取命中位置前后各 40 字作为摘要，换行压成空格便于单行展示
      const snippet = text
        .slice(Math.max(0, idx - 40), idx + 40)
        .replace(/\n/g, " ");
      hits.push({ file, snippet });
    }
  }
  return hits;
}
