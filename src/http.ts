import express from "express";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "./server.js";

// 远程部署示例：Streamable HTTP 单端点（/mcp），按 Mcp-Session-Id 维护会话。
// 这是「可跑的最小例」，鉴权（OAuth）见文档对应章节，此处仅做本地安全加固。
const DOCS_DIR = process.env.DOCS_DIR ?? join(process.cwd(), "docs");
const PORT = Number(process.env.PORT ?? 3000);

// sessionId -> transport，跨请求保持同一会话
const transports: Record<string, StreamableHTTPServerTransport> = {};

const app = express();
app.use(express.json());

// POST /mcp：客户端发请求（初始化或后续调用）
app.post("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  let transport: StreamableHTTPServerTransport;

  if (sessionId && transports[sessionId]) {
    // 已有会话，复用其 transport
    transport = transports[sessionId];
  } else if (!sessionId && isInitializeRequest(req.body)) {
    // 新会话：仅在 initialize 请求上创建
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        transports[sid] = transport;
      },
      // 本地安全加固：开启 DNS rebinding 防护并限定 Host，
      // 否则恶意网页可借浏览器打你本机的 MCP 端点。
      // 注意：匹配的是含端口的 Host 头，故须带上端口。
      enableDnsRebindingProtection: true,
      allowedHosts: [`127.0.0.1:${PORT}`, `localhost:${PORT}`],
    });
    transport.onclose = () => {
      if (transport.sessionId) delete transports[transport.sessionId];
    };
    // 每个会话一个独立 Server 实例
    const server = createServer(DOCS_DIR);
    await server.connect(transport);
  } else {
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Bad Request: 缺少有效的会话 ID" },
      id: null,
    });
    return;
  }

  await transport.handleRequest(req, res, req.body);
});

// GET /mcp：服务端 → 客户端的 SSE 推送通道；DELETE /mcp：显式结束会话
const handleSessionRequest: express.RequestHandler = async (req, res) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !transports[sessionId]) {
    res.status(400).send("无效或缺失的会话 ID");
    return;
  }
  await transports[sessionId].handleRequest(req, res);
};
app.get("/mcp", handleSessionRequest);
app.delete("/mcp", handleSessionRequest);

app.listen(PORT, "127.0.0.1", () => {
  console.error(`docs-search MCP server（Streamable HTTP）已启动`);
  console.error(`  endpoint: http://127.0.0.1:${PORT}/mcp，DOCS_DIR=${DOCS_DIR}`);
});
