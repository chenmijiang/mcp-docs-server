import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { listMarkdown, readMarkdown, searchDocs } from "../src/docs.js";

// 走真实 fs + 固定 fixture 目录：测「行为与边界」，不 mock、不绑实现细节
const DOCS = fileURLToPath(new URL("./fixtures/docs", import.meta.url));

describe("listMarkdown", () => {
  it("只返回 .md 文件，忽略其它扩展名", async () => {
    const files = await listMarkdown(DOCS);
    expect(files).toEqual(["git-rebase-guide.md", "rpc-vs-http-guide.md"]);
    expect(files).not.toContain("notes.txt");
  });
});

describe("readMarkdown 的安全边界", () => {
  it("拒绝路径穿越输入（../ 被 basename 压平后非法）", async () => {
    await expect(readMarkdown(DOCS, "../../../etc/passwd")).rejects.toThrow();
  });

  it("拒绝非 .md 文件", async () => {
    await expect(readMarkdown(DOCS, "notes.txt")).rejects.toThrow(
      /只允许读取 \.md/,
    );
  });

  it("正常读取存在的笔记", async () => {
    const text = await readMarkdown(DOCS, "git-rebase-guide.md");
    expect(text).toContain("rebase");
  });
});

describe("searchDocs 的检索行为", () => {
  it("命中时返回带文件名与摘要的结构化结果", async () => {
    const hits = await searchDocs(DOCS, "rebase");
    expect(hits).toHaveLength(1);
    expect(hits[0].file).toBe("git-rebase-guide.md");
    expect(hits[0].snippet.toLowerCase()).toContain("rebase");
  });

  it("大小写不敏感", async () => {
    const hits = await searchDocs(DOCS, "REBASE");
    expect(hits.map((h) => h.file)).toContain("git-rebase-guide.md");
  });

  it("未命中时返回空数组", async () => {
    const hits = await searchDocs(DOCS, "不存在的关键词xyz");
    expect(hits).toEqual([]);
  });
});
