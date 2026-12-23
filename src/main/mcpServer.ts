/**
 * DogSC Windows — 标准 JSON-RPC 2.0 MCP Server（F8）
 *
 * 功能：
 *   - 监听本地回环 `127.0.0.1` 随机端口，提供标准 MCP JSON-RPC 2.0 HTTP 端点 `/mcp`（同时暴露 `handleJsonRpc` 供 stdio 转发脚本直接调用）。
 *   - 支持工具发现（`tools/list`）：
 *       1. `get_project_summary`：读取当前工程只读摘要
 *       2. `list_tracks`：读取多轨结构与片段计数
 *       3. `propose_edits`：严格白名单参数校验，向渲染进程 F11 事务总线提交结构化编辑建议（支持 preview / apply）
 *       4. `undo_last_edit`：一步撤销最近一次应用
 *   - 严格拒绝未知工具、非法参数与越权操作（返回标准 JSON-RPC error `-32601` / `-32602` / `-32003`），所有调用写入审计日志。
 */
import * as http from 'node:http'

export interface McpAuditEntry {
  timestamp: string
  method: string
  toolName?: string
  allowed: boolean
  summary: string
}

export interface McpRendererBridge {
  getProjectSummary: () => Promise<Record<string, unknown>>
  listTracks: () => Promise<Record<string, unknown>>
  proposeEdits: (args: {
    title: string
    description?: string
    commands: unknown[]
    mode: 'preview' | 'apply'
    projectId?: string
    projectVersion?: number
    ttlMs?: number
  }) => Promise<Record<string, unknown>>
  undoLastEdit: (args?: { proposalId?: string }) => Promise<Record<string, unknown>>
}

const ALLOWED_COMMAND_TYPES = new Set([
  'removeOutputRange',
  'setSegmentRate',
  'addSubtitle',
  'updateSubtitle',
  'setSubtitleStyle',
  'addAnnotation',
  'addTextOverlay',
  'addHtmlMotion',
  'setAudioProcessing',
  'addZoomKeyframe',
])

const MCP_TOOLS = [
  {
    name: 'get_project_summary',
    description: '读取当前 DogSC 工程的只读摘要（标题、片段数、输出时长、字幕数与音频处理状态）。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_tracks',
    description: '列出当前工程所有时间线轨道（主视频、画中画、标注特效、字幕、音轨、BGM）及锁定/静音状态。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'propose_edits',
    description:
      '向 DogSC F11 事务命令总线提交白名单结构化编辑建议。所有外部 MCP 建议均绑定当前工程 ID、版本号与有效期，必须经用户在应用内确认后才执行（严禁静默改写工程）。',
    inputSchema: {
      type: 'object',
      required: ['title', 'commands'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        mode: { type: 'string', enum: ['preview', 'apply'] },
        projectId: { type: 'string' },
        projectVersion: { type: 'number' },
        ttlMs: { type: 'number' },
        commands: {
          type: 'array',
          minItems: 1,
          items: { type: 'object' },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'undo_last_edit',
    description: '精准撤销指定 proposalId（或最近一次经确认应用的 MCP 建议）；若用户在其后进行了手工编辑则拒绝盲目撤销。',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
]

export class DogscMcpServer {
  private server: http.Server | null = null
  private port = 0
  private readonly auditLog: McpAuditEntry[] = []

  constructor(private readonly bridge: McpRendererBridge) {}

  private recordAudit(method: string, allowed: boolean, summary: string, toolName?: string): void {
    this.auditLog.push({
      timestamp: new Date().toISOString(),
      method,
      toolName,
      allowed,
      summary,
    })
    if (this.auditLog.length > 200) {
      this.auditLog.splice(0, this.auditLog.length - 200)
    }
  }

  getStatus(): { running: boolean; endpoint: string | null; port: number; auditCount: number } {
    return {
      running: Boolean(this.server && this.port > 0),
      endpoint: this.port > 0 ? `http://127.0.0.1:${this.port}/mcp` : null,
      port: this.port,
      auditCount: this.auditLog.length,
    }
  }

  getAuditLog(): McpAuditEntry[] {
    return [...this.auditLog]
  }

  async handleJsonRpc(rawReq: unknown): Promise<Record<string, unknown>> {
    if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: '无效的 JSON-RPC 请求体' } }
    }
    const req = rawReq as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
    const id = req.id ?? null
    const method = typeof req.method === 'string' ? req.method : ''

    if (req.jsonrpc !== '2.0' || !method) {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: '必须符合 JSON-RPC 2.0 规范' } }
    }

    if (method === 'initialize') {
      this.recordAudit('initialize', true, 'MCP 客户端初始化握手成功')
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'dogsc-windows-mcp', version: '0.2.0' },
        },
      }
    }

    if (method === 'tools/list') {
      this.recordAudit('tools/list', true, `返回 ${MCP_TOOLS.length} 个白名单 MCP 工具`)
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      }
    }

    if (method === 'tools/call') {
      const params = req.params && typeof req.params === 'object' ? req.params : {}
      const toolName = typeof params.name === 'string' ? params.name : ''
      const args = (params.arguments && typeof params.arguments === 'object'
        ? params.arguments
        : {}) as Record<string, unknown>

      if (!MCP_TOOLS.some(t => t.name === toolName)) {
        this.recordAudit('tools/call', false, `拒绝越权或未注册工具：${toolName}`, toolName)
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32003,
            message: `拒绝越权或未知 MCP 工具调用：${toolName || '(empty)'}`,
          },
        }
      }

      try {
        if (toolName === 'get_project_summary') {
          const data = await this.bridge.getProjectSummary()
          this.recordAudit('tools/call', true, '读取工程摘要成功', toolName)
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          }
        }

        if (toolName === 'list_tracks') {
          const data = await this.bridge.listTracks()
          this.recordAudit('tools/call', true, '读取轨道列表成功', toolName)
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          }
        }

        if (toolName === 'undo_last_edit') {
          const proposalId = typeof args.proposalId === 'string' && args.proposalId.trim() ? args.proposalId.trim() : undefined
          const data = await this.bridge.undoLastEdit(proposalId ? { proposalId } : undefined)
          const okUndone = Boolean(data?.undone)
          this.recordAudit(
            'tools/call',
            okUndone,
            okUndone ? `精准撤销 MCP 建议成功${proposalId ? ` (${proposalId})` : ''}` : `拒绝错位撤销：${String(data?.error ?? '未匹配目标建议')}`,
            toolName
          )
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          }
        }

        if (toolName === 'propose_edits') {
          const title = typeof args.title === 'string' ? args.title.trim() : ''
          const commands = Array.isArray(args.commands) ? args.commands : []
          const mode = args.mode === 'apply' ? 'apply' : 'preview'
          if (!title || commands.length === 0) {
            this.recordAudit('tools/call', false, 'propose_edits 缺少 title 或非空 commands', toolName)
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: '参数无效：需要非空 title 与 commands 数组' },
            }
          }
          for (let i = 0; i < commands.length; i += 1) {
            const c = commands[i] as Record<string, unknown> | null
            const cType = c && typeof c === 'object' ? String(c.type ?? '') : ''
            if (!ALLOWED_COMMAND_TYPES.has(cType)) {
              this.recordAudit('tools/call', false, `拒绝越权子命令：${cType}`, toolName)
              return {
                jsonrpc: '2.0',
                id,
                error: {
                  code: -32003,
                  message: `越权操作已拒绝：不支持的编辑命令类型 "${cType}"`,
                },
              }
            }
          }

          const data = await this.bridge.proposeEdits({
            title,
            description: typeof args.description === 'string' ? args.description : undefined,
            commands,
            mode,
            ...(typeof args.projectId === 'string' && args.projectId.trim() ? { projectId: args.projectId.trim() } : {}),
            ...(typeof args.projectVersion === 'number' && Number.isFinite(args.projectVersion) ? { projectVersion: args.projectVersion } : {}),
            ...(typeof args.ttlMs === 'number' && Number.isFinite(args.ttlMs) ? { ttlMs: args.ttlMs } : {}),
          })
          this.recordAudit('tools/call', true, `propose_edits 已提交待确认队列：${title}`, toolName)
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.recordAudit('tools/call', false, `工具执行失败：${msg}`, toolName)
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: msg },
        }
      }
    }

    this.recordAudit(method, false, `不支持的 MCP 方法：${method}`)
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `未实现的 MCP 方法：${method}` },
    }
  }

  async start(preferredPort = 0): Promise<{ running: boolean; endpoint: string; port: number }> {
    if (this.server && this.port > 0) {
      return { running: true, endpoint: `http://127.0.0.1:${this.port}/mcp`, port: this.port }
    }
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: true, name: 'dogsc-windows-mcp', port: this.port }))
        return
      }
      if (req.method !== 'POST' || req.url !== '/mcp') {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'Not Found' }))
        return
      }
      let body = ''
      req.on('data', chunk => {
        body += chunk.toString('utf8')
        if (body.length > 2 * 1024 * 1024) {
          res.writeHead(413)
          res.end()
          req.destroy()
        }
      })
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(body || '{}')
          const reply = await this.handleJsonRpc(parsed)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(reply))
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析错误' } }))
        }
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(preferredPort, '127.0.0.1', () => {
        const addr = server.address()
        if (addr && typeof addr === 'object') {
          this.port = addr.port
        }
        this.server = server
        resolve()
      })
    })

    return { running: true, endpoint: `http://127.0.0.1:${this.port}/mcp`, port: this.port }
  }

  async stop(): Promise<void> {
    if (!this.server) return
    const s = this.server
    this.server = null
    this.port = 0
    await new Promise<void>(resolve => s.close(() => resolve()))
  }
}
