import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { join } from "node:path";
import { createServer } from "./server.js";

// 文档根目录：通过环境变量传入，方便挂载到任意仓库；默认当前目录下的 docs/
const DOCS_DIR = process.env.DOCS_DIR ?? join(process.cwd(), "docs");

async function main() {
  const server = createServer(DOCS_DIR);
  const transport = new StdioServerTransport();
  await server.connect(transport); // 握手 + 开始监听 stdin（唯一的副作用集中在入口）

  // ✅ 日志必须走 stderr —— stdout 被 JSON-RPC 占用，写 stdout 会破坏协议
  console.error(`docs-search MCP server 已启动（stdio），DOCS_DIR=${DOCS_DIR}`);
}

main().catch((err) => {
  console.error("启动失败：", err); // ❌ 这里若用 console.log 会污染协议流
  process.exit(1);
});
