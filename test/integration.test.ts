import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

// 用内存配对传输把 Client↔Server 串起来，不起子进程就能跑真实的 MCP 协议往返。
const DOCS = fileURLToPath(new URL("./fixtures/docs", import.meta.url));

describe("MCP 协议层集成测试", () => {
  let client: Client;

  beforeAll(async () => {
    const server = createServer(DOCS);
    const client_ = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client_.connect(clientTransport),
    ]);
    client = client_;
  });

  afterAll(async () => {
    await client.close();
  });

  it("列出全部工具", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["search_docs", "read_doc", "smart_search"]),
    );
  });

  it("search_docs 返回结构化命中", async () => {
    const result = await client.callTool({
      name: "search_docs",
      arguments: { keyword: "rebase" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      hits: [
        expect.objectContaining({ file: "git-rebase-guide.md" }),
      ],
    });
  });

  it("read_doc 读不存在文件时返回工具级错误（isError），而非抛协议错误", async () => {
    const result = await client.callTool({
      name: "read_doc",
      arguments: { filename: "no-such-file.md" },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0].text).toMatch(/读取失败/);
  });

  it("docs://list 资源暴露笔记清单", async () => {
    const result = await client.readResource({ uri: "docs://list" });
    expect(result.contents[0].text).toContain("git-rebase-guide.md");
  });
});
